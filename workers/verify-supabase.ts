import { existsSync } from 'node:fs';
import {
  getSupabaseAdminClient,
  getSupabaseClient,
  isSupabaseAdminConfigured,
} from '../src/lib/supabase';

function loadLocalEnv(): void {
  if (existsSync('.env.local')) {
    process.loadEnvFile?.('.env.local');
  }
}

async function main(): Promise<void> {
  loadLocalEnv();

  const supabase = getSupabaseClient();

  const { data: supermarkets, error: superError } = await supabase
    .from('supermarkets')
    .select('id, slug, name, data_source')
    .order('slug');

  if (superError) {
    throw new Error(`Error consultando supermarkets: ${superError.message}`);
  }

  const [zonesRes, productsRes, pricesRes] = await Promise.all([
    supabase.from('store_zones').select('*', { count: 'exact', head: true }),
    supabase
      .from('supermarket_products')
      .select('*', { count: 'exact', head: true }),
    supabase.from('price_records').select('*', { count: 'exact', head: true }),
  ]);

  if (zonesRes.error || productsRes.error || pricesRes.error) {
    const err = zonesRes.error ?? productsRes.error ?? pricesRes.error;
    throw new Error(`Error consultando conteos de tablas: ${err?.message}`);
  }

  console.log('Conexión pública (anon key): OK');
  console.log(
    `Supermercados (${supermarkets?.length ?? 0}): ${
      supermarkets?.map((s) => `${s.slug} (${s.data_source})`).join(', ') ?? ''
    }`,
  );
  console.log(
    `Conteos actuales -> store_zones: ${zonesRes.count ?? 0}, supermarket_products: ${productsRes.count ?? 0}, price_records: ${pricesRes.count ?? 0}`,
  );

  if (isSupabaseAdminConfigured()) {
    const admin = getSupabaseAdminClient();
    const { error: adminError } = await admin
      .from('supermarkets')
      .select('id')
      .limit(1);

    if (adminError) {
      throw new Error(`Error con admin client (service_role): ${adminError.message}`);
    }
    console.log('Admin client (service_role): OK');
  } else {
    console.log(
      'Admin client (service_role): PENDIENTE (falta SUPABASE_SERVICE_ROLE_KEY en .env.local para escritura de workers)',
    );
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Verificación Supabase fallida: ${message}`);
  process.exitCode = 1;
});
