import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  getSupabaseAdminClient,
  type TypedSupabaseClient,
} from '../src/lib/supabase';
import {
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

export type { FetchLike, SleepLike, TolSyncOptions as ConsumCliOptions, TolSyncSummary as ConsumSyncSummary };

const DEFAULT_POSTAL_CODE = '28010';
const DEFAULT_CONSUM_ZONE = '0';

/**
 * Raíces excluidas de Consum: Bazar (no alimentación) y "Ahora más barato" (agrupación promocional).
 */
export const EXCLUDED_CONSUM_ROOT_IDS = new Set<number>([1486, 99999]);

export function buildConsumConfig(zone?: string): TolConnectorConfig {
  return {
    supermarketSlug: 'consum',
    label: 'Consum',
    baseUrl: 'https://tienda.consum.es/api/rest/V1.0',
    zone: zone?.trim() || process.env.CONSUM_TOL_ZONE?.trim() || DEFAULT_CONSUM_ZONE,
    channel: '1',
    locale: 'es',
    excludedRootIds: EXCLUDED_CONSUM_ROOT_IDS,
    pageLimit: 100,
    minDelayMs: 300,
    maxDelayMs: 500,
    maxRetryAttempts: 3,
    maxCategoryFailureRate: 0.1,
  };
}

/**
 * Parsea los argumentos CLI para `workers/sync-consum.ts`.
 * Acepta `--cp=28010`, `--postal-code=28010`, `--limit-categories=N`, `--dry-run`, `--force-prices`.
 */
export function parseConsumCliArgs(argv: string[]): TolSyncOptions {
  let postalCode = DEFAULT_POSTAL_CODE;
  let limitCategories: number | undefined;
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
    dryRun,
    forcePrices,
  };
}

export function extractConsumCategories(menu: TolMenuNode[], limit?: number) {
  return extractTolCategories(menu, EXCLUDED_CONSUM_ROOT_IDS, limit);
}

export function toRawConsumProduct(
  item: TolProductItem,
  categoryPath: string | null = null,
  postalCode = DEFAULT_POSTAL_CODE,
): RawSupermarketProduct | null {
  return toRawTolProduct(item, 'consum', categoryPath, postalCode);
}

export async function fetchConsumProducts(
  options: Pick<TolSyncOptions, 'postalCode' | 'limitCategories'>,
  deps: {
    fetchFn?: FetchLike;
    sleepFn?: SleepLike;
    logger?: Pick<Console, 'log' | 'warn'>;
    randomFn?: () => number;
    zone?: string;
  } = {},
) {
  return fetchTolProducts(buildConsumConfig(deps.zone), options, deps);
}

export async function runConsumSync(
  options: TolSyncOptions,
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

  return runTolSync(buildConsumConfig(deps.zone), options, {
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
  const options = parseConsumCliArgs(process.argv.slice(2));
  const summary = await runConsumSync(options);

  if (summary.ingest?.status === 'error') {
    console.error(
      `[Consum] Sync finalizado con error: ${summary.ingest.errorMessage ?? 'desconocido'}`,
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
    console.error(`[Consum] Error fatal: ${message}`);
    process.exitCode = 1;
  });
}
