import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  getSupabaseAdminClient,
  getSupabaseClient,
  isSupabaseAdminConfigured,
  type TypedSupabaseClient,
  type UnitType,
} from '../src/lib/supabase';

const DEFAULT_POSTAL_CODE = '28010';
const PRODUCT_PAGE_SIZE = 1000;
const PRICE_CHUNK_SIZE = 150;
const MAX_ISSUES_DISPLAYED = 30;
const VALID_BASE_UNITS = new Set<UnitType>(['kg', 'l', 'ud']);

export type AuditCliOptions = {
  postalCode: string;
  supermarketSlug?: string;
};

export type AuditProductRow = {
  id: string;
  supermarket_id: string | null;
  external_sku: string;
  raw_name: string;
  category_name: string | null;
  net_quantity: number | null;
  unit_type: UnitType | string | null;
};

export type AuditPriceSnapshot = {
  price: number;
  unit_price: number | null;
  recorded_at: string | null;
};

export type AuditIssueItem = {
  supermarketSlug: string;
  externalSku: string;
  rawName: string;
  categoryName: string | null;
  price: number | null;
  netQuantity: number | null;
  unitType: string | null;
  unitPrice: number | null;
  reason: string;
};

export type NormalizerAuditReport = {
  postalCode: string;
  totalProducts: number;
  validCount: number;
  validPercentage: number;
  missingUnitTypeCount: number;
  missingUnitPriceCount: number;
  byUnitType: Record<string, number>;
  bySupermarket: Array<{
    slug: string;
    total: number;
    valid: number;
    validPercentage: number;
  }>;
  topMissingCategories: Array<{ category: string; count: number }>;
  sampleIssues: AuditIssueItem[];
};

export function parseAuditCliArgs(argv: string[]): AuditCliOptions {
  let postalCode = DEFAULT_POSTAL_CODE;
  let supermarketSlug: string | undefined;

  for (const arg of argv) {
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

    if (arg.startsWith('--supermarket=')) {
      const value = arg.slice('--supermarket='.length).trim().toLowerCase();
      if (!value) {
        throw new Error('Valor vacío para --supermarket.');
      }
      supermarketSlug = value;
      continue;
    }

    if (arg.startsWith('--')) {
      throw new Error(`Flag no reconocido: ${arg}`);
    }
  }

  return {
    postalCode,
    ...(supermarketSlug ? { supermarketSlug } : {}),
  };
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

export function computeNormalizerAudit(params: {
  postalCode: string;
  products: AuditProductRow[];
  supermarketSlugById: Map<string, string>;
  latestPriceByProductId: Map<string, AuditPriceSnapshot>;
}): NormalizerAuditReport {
  const { postalCode, products, supermarketSlugById, latestPriceByProductId } =
    params;

  let validCount = 0;
  let missingUnitTypeCount = 0;
  let missingUnitPriceCount = 0;
  const byUnitType: Record<string, number> = {
    kg: 0,
    l: 0,
    ud: 0,
    null: 0,
  };
  const perSupermarket = new Map<string, { total: number; valid: number }>();
  const missingCategoryCounts = new Map<string, number>();
  const sampleIssues: AuditIssueItem[] = [];

  for (const product of products) {
    const slug =
      (product.supermarket_id &&
        supermarketSlugById.get(product.supermarket_id)) ||
      'unknown';
    const marketStats = perSupermarket.get(slug) ?? { total: 0, valid: 0 };
    marketStats.total += 1;

    const unitType = product.unit_type ? String(product.unit_type) : null;
    const hasValidUnitType =
      unitType !== null && VALID_BASE_UNITS.has(unitType as UnitType);

    if (hasValidUnitType) {
      byUnitType[unitType] = (byUnitType[unitType] ?? 0) + 1;
    } else {
      byUnitType[unitType ?? 'null'] = (byUnitType[unitType ?? 'null'] ?? 0) + 1;
      missingUnitTypeCount += 1;
    }

    const latestPrice = latestPriceByProductId.get(product.id);
    const unitPrice =
      latestPrice &&
      latestPrice.unit_price !== null &&
      Number.isFinite(Number(latestPrice.unit_price)) &&
      Number(latestPrice.unit_price) > 0
        ? Number(latestPrice.unit_price)
        : null;

    if (unitPrice === null) {
      missingUnitPriceCount += 1;
    }

    if (hasValidUnitType && unitPrice !== null) {
      validCount += 1;
      marketStats.valid += 1;
    } else {
      const catKey = product.category_name?.trim() || '(sin categoría)';
      missingCategoryCounts.set(
        catKey,
        (missingCategoryCounts.get(catKey) ?? 0) + 1,
      );

      if (sampleIssues.length < MAX_ISSUES_DISPLAYED) {
        const reasons: string[] = [];
        if (!hasValidUnitType) {
          reasons.push(`unit_type=${unitType ?? 'null'}`);
        }
        if (unitPrice === null) {
          reasons.push('unit_price=null');
        }
        sampleIssues.push({
          supermarketSlug: slug,
          externalSku: product.external_sku,
          rawName: product.raw_name,
          categoryName: product.category_name,
          price: latestPrice ? Number(latestPrice.price) : null,
          netQuantity:
            product.net_quantity === null ? null : Number(product.net_quantity),
          unitType,
          unitPrice,
          reason: reasons.join(', '),
        });
      }
    }

    perSupermarket.set(slug, marketStats);
  }

  const totalProducts = products.length;
  const validPercentage =
    totalProducts > 0 ? (validCount / totalProducts) * 100 : 0;

  const bySupermarket = Array.from(perSupermarket.entries())
    .map(([slug, stats]) => ({
      slug,
      total: stats.total,
      valid: stats.valid,
      validPercentage: stats.total > 0 ? (stats.valid / stats.total) * 100 : 0,
    }))
    .sort((a, b) => b.total - a.total);

  const topMissingCategories = Array.from(missingCategoryCounts.entries())
    .map(([category, count]) => ({ category, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 15);

  return {
    postalCode,
    totalProducts,
    validCount,
    validPercentage,
    missingUnitTypeCount,
    missingUnitPriceCount,
    byUnitType,
    bySupermarket,
    topMissingCategories,
    sampleIssues,
  };
}

export async function runNormalizerAudit(
  options: AuditCliOptions,
  supabase: TypedSupabaseClient,
): Promise<NormalizerAuditReport> {
  const { data: supermarkets, error: superError } = await supabase
    .from('supermarkets')
    .select('id, slug');

  if (superError) {
    throw new Error(`Error cargando supermarkets: ${superError.message}`);
  }

  const supermarketSlugById = new Map<string, string>();
  let filterSupermarketId: string | undefined;

  for (const market of supermarkets ?? []) {
    supermarketSlugById.set(market.id, market.slug);
    if (options.supermarketSlug && market.slug === options.supermarketSlug) {
      filterSupermarketId = market.id;
    }
  }

  if (options.supermarketSlug && !filterSupermarketId) {
    throw new Error(
      `No se encontró el supermercado "${options.supermarketSlug}" en la tabla supermarkets.`,
    );
  }

  let zoneQuery = supabase
    .from('store_zones')
    .select('id, supermarket_id')
    .eq('postal_code', options.postalCode);

  if (filterSupermarketId) {
    zoneQuery = zoneQuery.eq('supermarket_id', filterSupermarketId);
  }

  const { data: zones, error: zoneError } = await zoneQuery;
  if (zoneError) {
    throw new Error(`Error cargando store_zones: ${zoneError.message}`);
  }

  const zoneIds = (zones ?? []).map((z) => z.id);
  const products: AuditProductRow[] = [];

  for (let offset = 0; ; offset += PRODUCT_PAGE_SIZE) {
    let query = supabase
      .from('supermarket_products')
      .select(
        'id, supermarket_id, external_sku, raw_name, category_name, net_quantity, unit_type',
      )
      .order('id', { ascending: true })
      .range(offset, offset + PRODUCT_PAGE_SIZE - 1);

    if (filterSupermarketId) {
      query = query.eq('supermarket_id', filterSupermarketId);
    }

    const { data: batch, error: prodError } = await query;
    if (prodError) {
      throw new Error(
        `Error paginando supermarket_products (offset=${offset}): ${prodError.message}`,
      );
    }

    const rows = (batch ?? []) as AuditProductRow[];
    products.push(...rows);

    if (rows.length < PRODUCT_PAGE_SIZE) {
      break;
    }
  }

  const latestPriceByProductId = new Map<string, AuditPriceSnapshot>();

  if (zoneIds.length > 0 && products.length > 0) {
    const productIds = products.map((p) => p.id);

    for (const idBatch of chunkArray(productIds, PRICE_CHUNK_SIZE)) {
      const { data: priceRows, error: priceError } = await supabase
        .from('price_records')
        .select('supermarket_product_id, price, unit_price, recorded_at')
        .in('store_zone_id', zoneIds)
        .in('supermarket_product_id', idBatch)
        .order('recorded_at', { ascending: false });

      if (priceError) {
        throw new Error(
          `Error cargando price_records para auditoría: ${priceError.message}`,
        );
      }

      for (const row of priceRows ?? []) {
        if (
          row.supermarket_product_id &&
          !latestPriceByProductId.has(row.supermarket_product_id)
        ) {
          latestPriceByProductId.set(row.supermarket_product_id, {
            price: Number(row.price),
            unit_price:
              row.unit_price === null ? null : Number(row.unit_price),
            recorded_at: row.recorded_at,
          });
        }
      }
    }
  }

  return computeNormalizerAudit({
    postalCode: options.postalCode,
    products,
    supermarketSlugById,
    latestPriceByProductId,
  });
}

function printAuditReport(report: NormalizerAuditReport): void {
  console.log(`\n=== Auditoría del Normalizador (CP ${report.postalCode}) ===`);
  console.log(`Total de productos: ${report.totalProducts}`);
  console.log(
    `Con unit_price y unidad base válidos (kg|l|ud): ${report.validCount}/${report.totalProducts} (${report.validPercentage.toFixed(2)}%)`,
  );
  console.log(
    `Sin unidad base válida: ${report.missingUnitTypeCount} | Sin unit_price válido: ${report.missingUnitPriceCount}`,
  );
  console.log(`Distribución por unidad base: ${JSON.stringify(report.byUnitType)}`);

  if (report.bySupermarket.length > 0) {
    console.log('\nDesglose por supermercado:');
    for (const row of report.bySupermarket) {
      console.log(
        `  - ${row.slug}: ${row.valid}/${row.total} (${row.validPercentage.toFixed(2)}%)`,
      );
    }
  }

  if (report.topMissingCategories.length > 0) {
    console.log('\nTop categorías con unidad desconocida o unit_price nulo:');
    for (const cat of report.topMissingCategories) {
      console.log(`  - ${cat.count}x ${cat.category}`);
    }
  }

  console.log(
    `\nPrimeros ${report.sampleIssues.length} productos con unidad desconocida o unit_price nulo:`,
  );
  if (report.sampleIssues.length === 0) {
    console.log('  (Ninguno — 100 % normalizado)');
  } else {
    for (const [idx, item] of report.sampleIssues.entries()) {
      console.log(
        `  ${String(idx + 1).padStart(2, ' ')}. [${item.supermarketSlug}:${item.externalSku}] ${item.rawName} | cat="${
          item.categoryName ?? '-'
        }" | precio=${item.price !== null ? `${item.price.toFixed(2)} €` : 'null'} | qty=${
          item.netQuantity ?? 'null'
        } | ${item.reason}`,
      );
    }
  }
}

function loadLocalEnv(): void {
  if (existsSync('.env.local')) {
    process.loadEnvFile?.('.env.local');
  }
}

async function main(): Promise<void> {
  loadLocalEnv();
  const options = parseAuditCliArgs(process.argv.slice(2));
  const supabase = isSupabaseAdminConfigured()
    ? getSupabaseAdminClient()
    : getSupabaseClient();
  const report = await runNormalizerAudit(options, supabase);
  printAuditReport(report);
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[Audit] Error fatal: ${message}`);
    process.exitCode = 1;
  });
}
