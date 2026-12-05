import { pathToFileURL } from 'node:url';
import { getSupabaseAdminClient } from '../src/lib/supabase';

/**
 * Refresca la vista materializada `private.mv_product_price_trends`
 * invocando el RPC `public.refresh_product_price_trends()` con `service_role`.
 */
export async function refreshPriceTrends(): Promise<{ durationMs: number }> {
  const startedAt = Date.now();
  const supabase = getSupabaseAdminClient();
  const { error } = await supabase.rpc('refresh_product_price_trends');

  if (error) {
    throw new Error(
      `Error refrescando vista materializada de tendencias: ${error.message}`,
    );
  }

  return { durationMs: Date.now() - startedAt };
}

async function main() {
  const { durationMs } = await refreshPriceTrends();
  console.log(
    `[sync:trends] Vista materializada mv_product_price_trends refrescada correctamente en ${durationMs} ms.`,
  );
}

const isMainModule =
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[sync:trends] Error fatal: ${message}`);
    process.exit(1);
  });
}
