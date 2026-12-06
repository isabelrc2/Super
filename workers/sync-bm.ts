import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  getSupabaseAdminClient,
  type TypedSupabaseClient,
} from '../src/lib/supabase';
import { fetchWithRetry } from './lib/http';
import { recordFailedSyncRun } from './lib/ingest';
import {
  buildTolHeaders,
  defaultTolSleep,
  extractTolCategories,
  fetchTolProducts,
  runTolSync,
  toRawTolProduct,
  type FetchLike,
  type SleepLike,
  type TolConnectorConfig,
  type TolMenuNode,
  type TolProductItem,
  type TolSyncOptions,
  type TolSyncSummary,
} from './lib/tol-connector';
import type { RawSupermarketProduct } from './lib/types';

export type BmCliOptions = TolSyncOptions & {
  zone?: string;
};

export type { FetchLike, SleepLike, TolSyncSummary as BmSyncSummary };

export type BmShippingAreaGroup = {
  groupId?: string | null;
  groupName?: string | null;
  shippingAreas?: Array<{
    shippingZoneId?: string | null;
    deliveryTypeId?: string | null;
    enabled?: boolean | null;
    description?: string | null;
    zone?: {
      id?: number | string | null;
      storeCode?: string | null;
      name?: string | null;
      address?: {
        zipCode?: string | null;
        city?: string | null;
        region?: string | null;
      } | null;
    } | null;
  }> | null;
};

const DEFAULT_POSTAL_CODE = '28010';
const DEFAULT_BM_ZONE = '14957'; // BM GALILEO ONLINE (Madrid 28010)
export const BM_BASE_URL = 'https://www.online.bmsupermercados.es/api/rest/V1.0';

/**
 * Categorías excluidas en BM Supermercados:
 * - 1486: Bazar (subcategoría no alimentaria bajo Cuidado del hogar)
 * - 99999: Hoy en oferta (agrupación promocional redundante)
 */
export const EXCLUDED_BM_CATEGORY_IDS = new Set<number>([1486, 99999]);

export function buildBmConfig(zone?: string): TolConnectorConfig {
  return {
    supermarketSlug: 'bm',
    label: 'BM Supermercados',
    baseUrl: BM_BASE_URL,
    zone: zone?.trim() || process.env.BM_TOL_ZONE?.trim() || DEFAULT_BM_ZONE,
    channel: '1',
    locale: 'es',
    excludedRootIds: EXCLUDED_BM_CATEGORY_IDS,
    pageLimit: 100,
    minDelayMs: 300,
    maxDelayMs: 500,
    maxRetryAttempts: 3,
    maxCategoryFailureRate: 0.1,
  };
}

/**
 * Parsea los argumentos CLI para `workers/sync-bm.ts`.
 * Acepta `--cp=28010`, `--postal-code=28010`, `--zone=14957`, `--limit-categories=N`, `--dry-run`, `--force-prices`.
 */
export function parseBmCliArgs(argv: string[]): BmCliOptions {
  let postalCode = DEFAULT_POSTAL_CODE;
  let limitCategories: number | undefined;
  let zone: string | undefined;
  let dryRun = false;
  let forcePrices = false;

  for (const arg of argv) {
    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }

    if (arg === '--force-prices') {
      forcePrices = true;
      continue;
    }

    if (arg.startsWith('--cp=') || arg.startsWith('--postal-code=')) {
      const value = arg.slice(arg.indexOf('=') + 1).trim();
      if (!/^\d{5}$/.test(value)) {
        throw new Error(
          `Código postal inválido: "${value}". Debe tener exactamente 5 dígitos.`,
        );
      }
      postalCode = value;
      continue;
    }

    if (arg.startsWith('--zone=')) {
      const value = arg.slice('--zone='.length).trim();
      if (!/^\d+$/.test(value)) {
        throw new Error(
          `Valor inválido para --zone: "${value}". Debe ser un identificador numérico TOL.`,
        );
      }
      zone = value;
      continue;
    }

    if (arg.startsWith('--limit-categories=')) {
      const raw = arg.slice('--limit-categories='.length).trim();
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        throw new Error(
          `Valor inválido para --limit-categories: "${raw}". Debe ser un entero positivo.`,
        );
      }
      limitCategories = parsed;
      continue;
    }

    if (arg.startsWith('--')) {
      throw new Error(`Flag no reconocido: ${arg}`);
    }
  }

  return {
    postalCode,
    limitCategories,
    ...(zone !== undefined ? { zone } : {}),
    dryRun,
    forcePrices,
  };
}

export function extractBmZoneFromShippingAreas(
  groups: BmShippingAreaGroup[],
  postalCode: string,
): string | null {
  const candidates: Array<{ zoneId: string; zipCode: string }> = [];

  for (const group of groups ?? []) {
    for (const area of group.shippingAreas ?? []) {
      if (area.enabled === false) {
        continue;
      }
      const rawZoneId = area.zone?.id;
      const zoneId =
        rawZoneId !== null && rawZoneId !== undefined
          ? String(rawZoneId).trim()
          : '';
      if (!zoneId) {
        continue;
      }
      candidates.push({
        zoneId,
        zipCode: String(area.zone?.address?.zipCode ?? '').trim(),
      });
    }
  }

  if (candidates.length === 0) {
    return null;
  }

  const provincePrefix = postalCode.slice(0, 2);
  const sameProvince = candidates.find((c) =>
    c.zipCode.startsWith(provincePrefix),
  );
  return (sameProvince ?? candidates[0]!).zoneId;
}

/**
 * Resuelve dinámicamente el identificador `X-TOL-ZONE` de BM Supermercados
 * para un código postal consultando `/shipping/area`, salvo que se indique
 * `--zone=` o `BM_TOL_ZONE`.
 */
export async function resolveBmZone(
  postalCode: string,
  deps: {
    zone?: string;
    fetchFn?: FetchLike;
    sleepFn?: SleepLike;
    logger?: Pick<Console, 'log' | 'warn'>;
    randomFn?: () => number;
  } = {},
): Promise<string> {
  const explicitZone = deps.zone?.trim() || process.env.BM_TOL_ZONE?.trim();
  if (explicitZone) {
    return explicitZone;
  }

  const fetchFn = deps.fetchFn ?? fetch;
  const sleepFn = deps.sleepFn ?? defaultTolSleep;
  const logger = deps.logger ?? console;
  const randomFn = deps.randomFn ?? Math.random;

  const url = `${BM_BASE_URL}/shipping/area?shippingMethod=D,X&showDisableStore=false&zipCode=${encodeURIComponent(
    postalCode,
  )}`;
  const headers = buildTolHeaders({
    zone: '0',
    channel: '1',
    locale: 'es',
  });

  const res = await fetchWithRetry(
    url,
    { headers },
    {
      fetchFn,
      sleepFn,
      randomFn,
      logger,
      maxAttempts: 3,
      label: `BM Supermercados shipping/area (${postalCode})`,
    },
  );

  if (!res.ok) {
    throw new Error(
      `Error resolviendo zona TOL de BM Supermercados para CP ${postalCode} (HTTP ${res.status})`,
    );
  }

  const payload = (await res.json()) as BmShippingAreaGroup[];
  const resolved = extractBmZoneFromShippingAreas(payload, postalCode);
  return resolved ?? DEFAULT_BM_ZONE;
}

export function extractBmCategories(menu: TolMenuNode[], limit?: number) {
  return extractTolCategories(menu, EXCLUDED_BM_CATEGORY_IDS, limit);
}

export function toRawBmProduct(
  item: TolProductItem,
  categoryPath: string | null = null,
  postalCode = DEFAULT_POSTAL_CODE,
): RawSupermarketProduct | null {
  return toRawTolProduct(item, 'bm', categoryPath, postalCode);
}

export async function fetchBmProducts(
  options: Pick<BmCliOptions, 'postalCode' | 'limitCategories' | 'zone'>,
  deps: {
    fetchFn?: FetchLike;
    sleepFn?: SleepLike;
    logger?: Pick<Console, 'log' | 'warn'>;
    randomFn?: () => number;
    zone?: string;
  } = {},
) {
  const resolvedZone = await resolveBmZone(options.postalCode, {
    zone: deps.zone ?? options.zone,
    fetchFn: deps.fetchFn,
    sleepFn: deps.sleepFn,
    logger: deps.logger,
    randomFn: deps.randomFn,
  });

  return fetchTolProducts(buildBmConfig(resolvedZone), options, deps);
}

export async function runBmSync(
  options: BmCliOptions,
  deps: {
    fetchFn?: FetchLike;
    sleepFn?: SleepLike;
    supabase?: TypedSupabaseClient;
    logger?: Pick<Console, 'log' | 'warn'>;
    randomFn?: () => number;
    now?: Date;
    zone?: string;
  } = {},
): Promise<TolSyncSummary> {
  const supabase = options.dryRun
    ? undefined
    : deps.supabase ?? getSupabaseAdminClient();

  let resolvedZone: string;
  try {
    resolvedZone = await resolveBmZone(options.postalCode, {
      zone: deps.zone ?? options.zone,
      fetchFn: deps.fetchFn,
      sleepFn: deps.sleepFn,
      logger: deps.logger,
      randomFn: deps.randomFn,
    });
  } catch (error) {
    if (!options.dryRun && supabase) {
      try {
        await recordFailedSyncRun(supabase, {
          supermarketSlug: 'bm',
          postalCode: options.postalCode,
          errorMessage: error instanceof Error ? error.message : String(error),
          now: deps.now,
        });
      } catch {
        // No enmascarar el error original de resolución de zona si falla la auditoría.
      }
    }
    throw error;
  }

  return runTolSync(buildBmConfig(resolvedZone), options, {
    ...deps,
    supabase,
  });
}

function loadLocalEnv(): void {
  if (existsSync('.env.local')) {
    process.loadEnvFile?.('.env.local');
  }
}

async function main(): Promise<void> {
  loadLocalEnv();
  const options = parseBmCliArgs(process.argv.slice(2));
  const summary = await runBmSync(options);

  if (summary.ingest?.status === 'error') {
    console.error(
      `[BM Supermercados] Sync finalizado con error: ${summary.ingest.errorMessage ?? 'desconocido'}`,
    );
    process.exitCode = 1;
  }
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[BM Supermercados] Error fatal: ${message}`);
    process.exitCode = 1;
  });
}
