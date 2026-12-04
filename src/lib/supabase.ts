import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/types/database';

export type {
  DataSource,
  Database,
  PriceRecord,
  PriceRecordInsert,
  StoreZone,
  StoreZoneInsert,
  Supermarket,
  SupermarketInsert,
  SupermarketProduct,
  SupermarketProductInsert,
  SupermarketSlug,
  UnitType,
} from '@/types/database';

export type TypedSupabaseClient = SupabaseClient<Database>;

let publicClient: TypedSupabaseClient | null = null;
let adminClient: TypedSupabaseClient | null = null;

function getSupabaseUrl(): string | undefined {
  return process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL;
}

function getSupabaseAnonKey(): string | undefined {
  return (
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? process.env.SUPABASE_ANON_KEY
  );
}

/** Returns true when the required Supabase URL and anon key are configured. */
export function isSupabaseConfigured(): boolean {
  return Boolean(getSupabaseUrl() && getSupabaseAnonKey());
}

/**
 * Returns a lazily instantiated public Supabase client.
 * Avoids throwing during build-time module evaluation when env vars are unset.
 */
export function getSupabaseClient(): TypedSupabaseClient {
  if (publicClient) {
    return publicClient;
  }

  const url = getSupabaseUrl();
  const anonKey = getSupabaseAnonKey();

  if (!url || !anonKey) {
    throw new Error(
      'Missing Supabase configuration: set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY.'
    );
  }

  publicClient = createClient<Database>(url, anonKey);
  return publicClient;
}

/**
 * Returns a lazily instantiated server/CLI Supabase client using the service role key
 * when available (falling back to the anon key). Intended for workers and route handlers.
 */
export function getSupabaseAdminClient(): TypedSupabaseClient {
  if (adminClient) {
    return adminClient;
  }

  const url = getSupabaseUrl();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? getSupabaseAnonKey();

  if (!url || !key) {
    throw new Error(
      'Missing Supabase configuration: set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (or NEXT_PUBLIC_SUPABASE_ANON_KEY).'
    );
  }

  adminClient = createClient<Database>(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
  return adminClient;
}
