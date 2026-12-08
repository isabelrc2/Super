import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  getSupabaseAdminClient,
  type TypedSupabaseClient,
} from '../src/lib/supabase';

export type CleanupMocksOptions = {
  supermarketSlug: string;
  dryRun: boolean;
  updateDataSource: boolean;
};

export function parseCleanupCliArgs(argv: string[]): CleanupMocksOptions {
  let supermarketSlug = 'dia';
  let dryRun = false;
  let updateDataSource = true;

  for (const arg of argv) {
    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }

    if (arg === '--no-update-source') {
      updateDataSource = false;
      continue;
    }

    if (arg.startsWith('--supermarket=')) {
      const value = arg.slice('--supermarket='.length).trim().toLowerCase();
      if (!value) {
        throw new Error('Valor vacío en --supermarket.');
      }
      supermarketSlug = value;
      continue;
    }

    if (arg.startsWith('--')) {
      throw new Error(`Flag no reconocido: ${arg}`);
    }
  }

  return {
    supermarketSlug,
    dryRun,
    updateDataSource,
  };
}

/**
 * Elimina los productos antiguos (mocks) de un supermercado concreto en Supabase
 * (borrando en cascada sus `price_records`) sin afectar a otras cadenas.
 */
export async function cleanupSupermarketMocks(
  supabase: TypedSupabaseClient,
  options: CleanupMocksOptions,
): Promise<{
  supermarketSlug: string;
  productsDeleted: number;
  dataSourceUpdated: boolean;
}> {
  if (options.supermarketSlug === 'mercadona') {
    throw new Error(
      'Protección activa: cleanup-mocks no está permitido sobre "mercadona".',
    );
  }

  const { data: market, error: marketError } = await supabase
    .from('supermarkets')
    .select('id, slug, data_source')
    .eq('slug', options.supermarketSlug)
    .single();

  if (marketError || !market) {
    throw new Error(
      `No se encontró el supermercado "${options.supermarketSlug}": ${
        marketError?.message ?? 'sin resultados'
      }`,
    );
  }

  const { count, error: countError } = await supabase
    .from('supermarket_products')
    .select('*', { count: 'exact', head: true })
    .eq('supermarket_id', market.id);

  if (countError) {
    throw new Error(
      `Error contando productos de "${market.slug}": ${countError.message}`,
    );
  }

  const toDelete = count ?? 0;
  if (options.dryRun) {
    console.log(
      `[Cleanup] --dry-run: se eliminarían ${toDelete} productos de "${market.slug}" (sin tocar otras cadenas).`,
    );
    return {
      supermarketSlug: market.slug,
      productsDeleted: 0,
      dataSourceUpdated: false,
    };
  }

  if (toDelete > 0) {
    const { error: deleteError } = await supabase
      .from('supermarket_products')
      .delete()
      .eq('supermarket_id', market.id);

    if (deleteError) {
      throw new Error(
        `Error eliminando productos de "${market.slug}": ${deleteError.message}`,
      );
    }
  }

  if (market.data_source === 'third_party_aggregator') {
    const { error: zoneDeleteError } = await supabase
      .from('store_zones')
      .delete()
      .eq('supermarket_id', market.id)
      .like('external_store_id', 'aggregator-%');

    if (zoneDeleteError) {
      throw new Error(
        `Error eliminando store_zones mock de "${market.slug}": ${zoneDeleteError.message}`,
      );
    }

    const { error: canonicalDeleteError } = await supabase
      .from('canonical_products')
      .delete()
      .like('canonical_key', `ind:${market.slug}:%`);

    if (canonicalDeleteError) {
      throw new Error(
        `Error eliminando canonical_products huérfanos de "${market.slug}": ${canonicalDeleteError.message}`,
      );
    }
  }

  let dataSourceUpdated = false;
  if (
    options.updateDataSource &&
    market.slug === 'dia' &&
    market.data_source !== 'direct_internal_api'
  ) {
    const { error: updateError } = await supabase
      .from('supermarkets')
      .update({ data_source: 'direct_internal_api' })
      .eq('id', market.id);

    if (updateError) {
      throw new Error(
        `Error actualizando data_source de "${market.slug}": ${updateError.message}`,
      );
    }
    dataSourceUpdated = true;
  }

  console.log(
    `[Cleanup] "${market.slug}": ${toDelete} productos antiguos eliminados${
      dataSourceUpdated ? ' y data_source actualizado a direct_internal_api' : ''
    }.`,
  );

  return {
    supermarketSlug: market.slug,
    productsDeleted: toDelete,
    dataSourceUpdated,
  };
}

function loadLocalEnv(): void {
  if (existsSync('.env.local')) {
    process.loadEnvFile?.('.env.local');
  }
}

async function main(): Promise<void> {
  loadLocalEnv();
  const options = parseCleanupCliArgs(process.argv.slice(2));
  const supabase = getSupabaseAdminClient();
  await cleanupSupermarketMocks(supabase, options);
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[Cleanup] Error fatal: ${message}`);
    process.exitCode = 1;
  });
}
