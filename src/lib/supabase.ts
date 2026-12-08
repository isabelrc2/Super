import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/types/database';

export type {
  CanonicalProduct,
  CanonicalProductInsert,
  CanonicalProductUpdate,
  CustomCategory,
  CustomCategoryInsert,
  CustomCategoryUpdate,
  CustomCategoryItem,
  CustomCategoryItemInsert,
  CustomCategoryItemUpdate,
  DataOrigin,
  DataSource,
  Database,
  ExpenseScope,
  PriceRecord,
  PriceRecordInsert,
  PriceWatchlist,
  PriceWatchlistInsert,
  PriceWatchlistUpdate,
  ProductNutrition,
  ProductNutritionInsert,
  ProductPriceTrendRow,
  PromoType,
  QualityTier,
  QuantityUnit,
  ReceiptSourceType,
  ReceiptUpload,
  ReceiptUploadInsert,
  ReceiptUploadUpdate,
  ShoppingList,
  ShoppingListInsert,
  ShoppingListUpdate,
  ShoppingListItem,
  ShoppingListItemInsert,
  ShoppingListItemUpdate,
  ShoppingListMember,
  ShoppingListMemberInsert,
  ShoppingListMemberUpdate,
  ShoppingListMode,
  ShoppingListRole,
  ShoppingListSection,
  ShoppingListSectionInsert,
  ShoppingListSectionUpdate,
  StoreZone,
  StoreZoneInsert,
  Supermarket,
  SupermarketInsert,
  SupermarketProduct,
  SupermarketProductInsert,
  SupermarketSlug,
  SyncRun,
  SyncRunInsert,
  SyncRunStatus,
  SyncRunUpdate,
  UnitType,
  UserProductExclusion,
  UserProductExclusionInsert,
  UserProfile,
  UserProfileInsert,
  UserProfileUpdate,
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

/** Returns true when the Supabase URL and service role key are configured for workers. */
export function isSupabaseAdminConfigured(): boolean {
  return Boolean(getSupabaseUrl() && process.env.SUPABASE_SERVICE_ROLE_KEY?.trim());
}

/** Resets cached Supabase client singletons (intended for tests). */
export function resetSupabaseClients(): void {
  publicClient = null;
  adminClient = null;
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
 * Returns a lazily instantiated server/CLI Supabase client using the service role key.
 * Intended for workers that need to write bypassing RLS; throws explicitly if unset.
 */
export function getSupabaseAdminClient(): TypedSupabaseClient {
  if (adminClient) {
    return adminClient;
  }

  const url = getSupabaseUrl();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!url || !serviceRoleKey) {
    throw new Error(
      'Missing Supabase admin configuration: set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local.'
    );
  }

  adminClient = createClient<Database>(url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
  return adminClient;
}
