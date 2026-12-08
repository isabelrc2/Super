export type SupermarketSlug =
  | 'mercadona'
  | 'carrefour'
  | 'dia'
  | 'consum'
  | 'bm'
  | 'ahorramas'
  | 'eci'
  | 'alcampo'
  | 'lidl'
  | 'aldi';
export type DataSource =
  | 'direct_internal_api'
  | 'third_party_aggregator'
  | 'hybrid_web_and_receipts';
export type DataOrigin =
  | 'ecommerce_api'
  | 'aggregator_apify'
  | 'open_prices'
  | 'web_catalog'
  | 'weekly_offer'
  | 'receipt_ocr'
  | 'aisle_scanner';
export type ReceiptSourceType = 'digital_pdf' | 'photo_ocr' | 'manual_text';
export type UnitType = 'kg' | 'l' | 'ud';
export type SyncRunStatus = 'running' | 'ok' | 'error';

export type PromoType =
  | 'none'
  | '3x2'
  | '2nd_50_pct'
  | '2nd_70_pct'
  | 'pack_discount';
export type QualityTier = 1 | 2 | 3;
export type ShoppingListMode = 'general' | 'supermarket' | 'category';
export type ShoppingListRole = 'owner' | 'editor' | 'viewer';
export type QuantityUnit = 'ud' | 'kg' | 'l';
export type ExpenseScope = 'shared' | 'personal';

export type ProductPriceTrendRow = {
  supermarket_product_id: string;
  store_zone_id: string;
  current_price: number;
  current_unit_price: number | null;
  current_base_quantity: number | null;
  loyalty_price: number | null;
  promo_type: PromoType | string | null;
  promo_min_units: number | null;
  valid_until: string | null;
  last_updated_at: string;
  previous_price: number | null;
  previous_unit_price: number | null;
  previous_base_quantity: number | null;
  delta_prev_pct: number | null;
  delta_30d_avg_pct: number | null;
  avg_unit_price_30d: number | null;
  min_unit_price_30d: number | null;
  is_recent_drop: boolean;
  is_30d_low: boolean;
  is_shrinkflation: boolean;
  quantity_delta_pct: number | null;
  data_origin?: DataOrigin | string | null;
};

export type Database = {
  public: {
    Tables: {
      supermarkets: {
        Row: {
          id: string;
          slug: SupermarketSlug | string;
          name: string;
          data_source: DataSource | string;
        };
        Insert: {
          id?: string;
          slug: SupermarketSlug | string;
          name: string;
          data_source: DataSource | string;
        };
        Update: {
          id?: string;
          slug?: SupermarketSlug | string;
          name?: string;
          data_source?: DataSource | string;
        };
        Relationships: [];
      };
      store_zones: {
        Row: {
          id: string;
          supermarket_id: string | null;
          postal_code: string;
          external_store_id: string | null;
        };
        Insert: {
          id?: string;
          supermarket_id?: string | null;
          postal_code: string;
          external_store_id?: string | null;
        };
        Update: {
          id?: string;
          supermarket_id?: string | null;
          postal_code?: string;
          external_store_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'store_zones_supermarket_id_fkey';
            columns: ['supermarket_id'];
            isOneToOne: false;
            referencedRelation: 'supermarkets';
            referencedColumns: ['id'];
          },
        ];
      };
      supermarket_products: {
        Row: {
          id: string;
          supermarket_id: string | null;
          external_sku: string;
          ean_barcode: string | null;
          brand: string | null;
          raw_name: string;
          normalized_search_text: string;
          category_name: string | null;
          image_url: string | null;
          product_url: string | null;
          net_quantity: number | null;
          unit_type: UnitType | null;
          canonical_product_id: string | null;
          last_seen_at: string | null;
        };
        Insert: {
          id?: string;
          supermarket_id?: string | null;
          external_sku: string;
          ean_barcode?: string | null;
          brand?: string | null;
          raw_name: string;
          normalized_search_text: string;
          category_name?: string | null;
          image_url?: string | null;
          product_url?: string | null;
          net_quantity?: number | null;
          unit_type?: UnitType | null;
          canonical_product_id?: string | null;
          last_seen_at?: string | null;
        };
        Update: {
          id?: string;
          supermarket_id?: string | null;
          external_sku?: string;
          ean_barcode?: string | null;
          brand?: string | null;
          raw_name?: string;
          normalized_search_text?: string;
          category_name?: string | null;
          image_url?: string | null;
          product_url?: string | null;
          net_quantity?: number | null;
          unit_type?: UnitType | null;
          canonical_product_id?: string | null;
          last_seen_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'supermarket_products_supermarket_id_fkey';
            columns: ['supermarket_id'];
            isOneToOne: false;
            referencedRelation: 'supermarkets';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'supermarket_products_canonical_product_id_fkey';
            columns: ['canonical_product_id'];
            isOneToOne: false;
            referencedRelation: 'canonical_products';
            referencedColumns: ['id'];
          },
        ];
      };
      price_records: {
        Row: {
          id: string;
          supermarket_product_id: string | null;
          store_zone_id: string | null;
          price: number;
          unit_price: number | null;
          base_quantity: number | null;
          loyalty_price: number | null;
          promo_type: PromoType | string | null;
          promo_min_units: number | null;
          valid_until: string | null;
          data_origin: DataOrigin | string;
          source_updated_at: string | null;
          recorded_at: string | null;
        };
        Insert: {
          id?: string;
          supermarket_product_id?: string | null;
          store_zone_id?: string | null;
          price: number;
          unit_price?: number | null;
          base_quantity?: number | null;
          loyalty_price?: number | null;
          promo_type?: PromoType | string | null;
          promo_min_units?: number | null;
          valid_until?: string | null;
          data_origin?: DataOrigin | string;
          source_updated_at?: string | null;
          recorded_at?: string | null;
        };
        Update: {
          id?: string;
          supermarket_product_id?: string | null;
          store_zone_id?: string | null;
          price?: number;
          unit_price?: number | null;
          base_quantity?: number | null;
          loyalty_price?: number | null;
          promo_type?: PromoType | string | null;
          promo_min_units?: number | null;
          valid_until?: string | null;
          data_origin?: DataOrigin | string;
          source_updated_at?: string | null;
          recorded_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'price_records_supermarket_product_id_fkey';
            columns: ['supermarket_product_id'];
            isOneToOne: false;
            referencedRelation: 'supermarket_products';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'price_records_store_zone_id_fkey';
            columns: ['store_zone_id'];
            isOneToOne: false;
            referencedRelation: 'store_zones';
            referencedColumns: ['id'];
          },
        ];
      };
      sync_runs: {
        Row: {
          id: string;
          supermarket_slug: SupermarketSlug | string;
          postal_code: string;
          started_at: string;
          finished_at: string | null;
          status: SyncRunStatus;
          products_fetched: number;
          products_upserted: number;
          prices_inserted: number;
          error_message: string | null;
        };
        Insert: {
          id?: string;
          supermarket_slug: SupermarketSlug | string;
          postal_code: string;
          started_at?: string;
          finished_at?: string | null;
          status: SyncRunStatus;
          products_fetched?: number;
          products_upserted?: number;
          prices_inserted?: number;
          error_message?: string | null;
        };
        Update: {
          id?: string;
          supermarket_slug?: SupermarketSlug | string;
          postal_code?: string;
          started_at?: string;
          finished_at?: string | null;
          status?: SyncRunStatus;
          products_fetched?: number;
          products_upserted?: number;
          prices_inserted?: number;
          error_message?: string | null;
        };
        Relationships: [];
      };
      canonical_products: {
        Row: {
          id: string;
          canonical_key: string;
          canonical_name: string;
          normalized_name: string;
          brand: string | null;
          category: string | null;
          base_unit: UnitType | null;
          ean: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          canonical_key: string;
          canonical_name: string;
          normalized_name: string;
          brand?: string | null;
          category?: string | null;
          base_unit?: UnitType | null;
          ean?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          canonical_key?: string;
          canonical_name?: string;
          normalized_name?: string;
          brand?: string | null;
          category?: string | null;
          base_unit?: UnitType | null;
          ean?: string | null;
          created_at?: string;
        };
        Relationships: [];
      };
      user_profiles: {
        Row: {
          user_id: string;
          default_postal_code: string;
          preferred_supermarket_ids: string[];
          loyalty_cards: string[];
          min_split_savings_eur: number;
          max_stores_per_trip: number;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          default_postal_code?: string;
          preferred_supermarket_ids?: string[];
          loyalty_cards?: string[];
          min_split_savings_eur?: number;
          max_stores_per_trip?: number;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          user_id?: string;
          default_postal_code?: string;
          preferred_supermarket_ids?: string[];
          loyalty_cards?: string[];
          min_split_savings_eur?: number;
          max_stores_per_trip?: number;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      custom_categories: {
        Row: {
          id: string;
          user_id: string;
          parent_id: string | null;
          base_canonical_id: string | null;
          name: string;
          description: string | null;
          color_hex: string | null;
          is_substitute_group: boolean;
          max_pack_size: number | null;
          is_non_perishable: boolean;
          sort_order: number;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          parent_id?: string | null;
          base_canonical_id?: string | null;
          name: string;
          description?: string | null;
          color_hex?: string | null;
          is_substitute_group?: boolean;
          max_pack_size?: number | null;
          is_non_perishable?: boolean;
          sort_order?: number;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          parent_id?: string | null;
          base_canonical_id?: string | null;
          name?: string;
          description?: string | null;
          color_hex?: string | null;
          is_substitute_group?: boolean;
          max_pack_size?: number | null;
          is_non_perishable?: boolean;
          sort_order?: number;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'custom_categories_parent_id_fkey';
            columns: ['parent_id'];
            isOneToOne: false;
            referencedRelation: 'custom_categories';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'custom_categories_base_canonical_id_fkey';
            columns: ['base_canonical_id'];
            isOneToOne: false;
            referencedRelation: 'canonical_products';
            referencedColumns: ['id'];
          },
        ];
      };
      custom_category_items: {
        Row: {
          id: string;
          user_id: string;
          custom_category_id: string;
          supermarket_product_id: string;
          quality_tier: QualityTier;
          max_acceptable_unit_price: number | null;
          notes: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          custom_category_id: string;
          supermarket_product_id: string;
          quality_tier?: QualityTier;
          max_acceptable_unit_price?: number | null;
          notes?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          custom_category_id?: string;
          supermarket_product_id?: string;
          quality_tier?: QualityTier;
          max_acceptable_unit_price?: number | null;
          notes?: string | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'custom_category_items_custom_category_id_fkey';
            columns: ['custom_category_id'];
            isOneToOne: false;
            referencedRelation: 'custom_categories';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'custom_category_items_supermarket_product_id_fkey';
            columns: ['supermarket_product_id'];
            isOneToOne: false;
            referencedRelation: 'supermarket_products';
            referencedColumns: ['id'];
          },
        ];
      };
      user_product_exclusions: {
        Row: {
          id: string;
          user_id: string;
          supermarket_product_id: string;
          reason: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          supermarket_product_id: string;
          reason?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          supermarket_product_id?: string;
          reason?: string | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'user_product_exclusions_supermarket_product_id_fkey';
            columns: ['supermarket_product_id'];
            isOneToOne: false;
            referencedRelation: 'supermarket_products';
            referencedColumns: ['id'];
          },
        ];
      };
      price_watchlists: {
        Row: {
          id: string;
          user_id: string;
          supermarket_product_id: string | null;
          custom_category_id: string | null;
          target_unit_price: number | null;
          min_drop_percent: number | null;
          is_active: boolean;
          created_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          supermarket_product_id?: string | null;
          custom_category_id?: string | null;
          target_unit_price?: number | null;
          min_drop_percent?: number | null;
          is_active?: boolean;
          created_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          supermarket_product_id?: string | null;
          custom_category_id?: string | null;
          target_unit_price?: number | null;
          min_drop_percent?: number | null;
          is_active?: boolean;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'price_watchlists_supermarket_product_id_fkey';
            columns: ['supermarket_product_id'];
            isOneToOne: false;
            referencedRelation: 'supermarket_products';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'price_watchlists_custom_category_id_fkey';
            columns: ['custom_category_id'];
            isOneToOne: false;
            referencedRelation: 'custom_categories';
            referencedColumns: ['id'];
          },
        ];
      };
      shopping_lists: {
        Row: {
          id: string;
          user_id: string;
          name: string;
          list_mode: ShoppingListMode;
          supermarket_id: string | null;
          custom_category_id: string | null;
          is_archived: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          name: string;
          list_mode?: ShoppingListMode;
          supermarket_id?: string | null;
          custom_category_id?: string | null;
          is_archived?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          name?: string;
          list_mode?: ShoppingListMode;
          supermarket_id?: string | null;
          custom_category_id?: string | null;
          is_archived?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'shopping_lists_supermarket_id_fkey';
            columns: ['supermarket_id'];
            isOneToOne: false;
            referencedRelation: 'supermarkets';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'shopping_lists_custom_category_id_fkey';
            columns: ['custom_category_id'];
            isOneToOne: false;
            referencedRelation: 'custom_categories';
            referencedColumns: ['id'];
          },
        ];
      };
      shopping_list_members: {
        Row: {
          id: string;
          shopping_list_id: string;
          user_id: string;
          role: ShoppingListRole;
          created_at: string;
        };
        Insert: {
          id?: string;
          shopping_list_id: string;
          user_id: string;
          role?: ShoppingListRole;
          created_at?: string;
        };
        Update: {
          id?: string;
          shopping_list_id?: string;
          user_id?: string;
          role?: ShoppingListRole;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'shopping_list_members_shopping_list_id_fkey';
            columns: ['shopping_list_id'];
            isOneToOne: false;
            referencedRelation: 'shopping_lists';
            referencedColumns: ['id'];
          },
        ];
      };
      shopping_list_sections: {
        Row: {
          id: string;
          user_id: string;
          shopping_list_id: string;
          parent_section_id: string | null;
          name: string;
          sort_order: number;
          created_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          shopping_list_id: string;
          parent_section_id?: string | null;
          name: string;
          sort_order?: number;
          created_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          shopping_list_id?: string;
          parent_section_id?: string | null;
          name?: string;
          sort_order?: number;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'shopping_list_sections_shopping_list_id_fkey';
            columns: ['shopping_list_id'];
            isOneToOne: false;
            referencedRelation: 'shopping_lists';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'shopping_list_sections_parent_section_id_fkey';
            columns: ['parent_section_id'];
            isOneToOne: false;
            referencedRelation: 'shopping_list_sections';
            referencedColumns: ['id'];
          },
        ];
      };
      shopping_list_items: {
        Row: {
          id: string;
          user_id: string;
          shopping_list_id: string;
          section_id: string | null;
          supermarket_product_id: string | null;
          custom_category_id: string | null;
          custom_label: string | null;
          quantity: number;
          quantity_unit: QuantityUnit;
          locked_supermarket_id: string | null;
          expense_scope: ExpenseScope;
          assigned_to_user_id: string | null;
          is_checked: boolean;
          sort_order: number;
          notes: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          shopping_list_id: string;
          section_id?: string | null;
          supermarket_product_id?: string | null;
          custom_category_id?: string | null;
          custom_label?: string | null;
          quantity?: number;
          quantity_unit?: QuantityUnit;
          locked_supermarket_id?: string | null;
          expense_scope?: ExpenseScope;
          assigned_to_user_id?: string | null;
          is_checked?: boolean;
          sort_order?: number;
          notes?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          shopping_list_id?: string;
          section_id?: string | null;
          supermarket_product_id?: string | null;
          custom_category_id?: string | null;
          custom_label?: string | null;
          quantity?: number;
          quantity_unit?: QuantityUnit;
          locked_supermarket_id?: string | null;
          expense_scope?: ExpenseScope;
          assigned_to_user_id?: string | null;
          is_checked?: boolean;
          sort_order?: number;
          notes?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'shopping_list_items_shopping_list_id_fkey';
            columns: ['shopping_list_id'];
            isOneToOne: false;
            referencedRelation: 'shopping_lists';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'shopping_list_items_section_id_fkey';
            columns: ['section_id'];
            isOneToOne: false;
            referencedRelation: 'shopping_list_sections';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'shopping_list_items_supermarket_product_id_fkey';
            columns: ['supermarket_product_id'];
            isOneToOne: false;
            referencedRelation: 'supermarket_products';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'shopping_list_items_custom_category_id_fkey';
            columns: ['custom_category_id'];
            isOneToOne: false;
            referencedRelation: 'custom_categories';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'shopping_list_items_locked_supermarket_id_fkey';
            columns: ['locked_supermarket_id'];
            isOneToOne: false;
            referencedRelation: 'supermarkets';
            referencedColumns: ['id'];
          },
        ];
      };
      product_nutrition: {
        Row: {
          ean: string;
          nutriscore_grade: string | null;
          nova_group: number | null;
          allergens: string[];
          diet_labels: string[];
          energy_kcal_100g: number | null;
          proteins_100g: number | null;
          sugars_100g: number | null;
          salt_100g: number | null;
          ingredients_text: string | null;
          fetched_at: string;
        };
        Insert: {
          ean: string;
          nutriscore_grade?: string | null;
          nova_group?: number | null;
          allergens?: string[];
          diet_labels?: string[];
          energy_kcal_100g?: number | null;
          proteins_100g?: number | null;
          sugars_100g?: number | null;
          salt_100g?: number | null;
          ingredients_text?: string | null;
          fetched_at?: string;
        };
        Update: {
          ean?: string;
          nutriscore_grade?: string | null;
          nova_group?: number | null;
          allergens?: string[];
          diet_labels?: string[];
          energy_kcal_100g?: number | null;
          proteins_100g?: number | null;
          sugars_100g?: number | null;
          salt_100g?: number | null;
          ingredients_text?: string | null;
          fetched_at?: string;
        };
        Relationships: [];
      };
      receipt_uploads: {
        Row: {
          id: string;
          user_id: string;
          supermarket_id: string;
          postal_code: string;
          purchase_date: string;
          source_type: ReceiptSourceType | string;
          items_detected: number;
          items_ingested: number;
          parsed_payload: unknown;
          created_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          supermarket_id: string;
          postal_code?: string;
          purchase_date?: string;
          source_type: ReceiptSourceType | string;
          items_detected?: number;
          items_ingested?: number;
          parsed_payload?: unknown;
          created_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          supermarket_id?: string;
          postal_code?: string;
          purchase_date?: string;
          source_type?: ReceiptSourceType | string;
          items_detected?: number;
          items_ingested?: number;
          parsed_payload?: unknown;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'receipt_uploads_supermarket_id_fkey';
            columns: ['supermarket_id'];
            isOneToOne: false;
            referencedRelation: 'supermarkets';
            referencedColumns: ['id'];
          },
        ];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      find_canonical_trgm_matches: {
        Args: {
          candidates: unknown;
          min_similarity?: number;
        };
        Returns: Array<{
          product_id: string;
          canonical_product_id: string;
          similarity_score: number;
        }>;
      };
      bulk_assign_canonical_products: {
        Args: {
          assignments: unknown;
        };
        Returns: number;
      };
      get_product_price_trends: {
        Args: {
          target_postal_code?: string;
          only_drops?: boolean;
          only_shrinkflation?: boolean;
          max_rows?: number;
          product_ids?: string[] | null;
        };
        Returns: ProductPriceTrendRow[];
      };
      refresh_product_price_trends: {
        Args: Record<PropertyKey, never>;
        Returns: undefined;
      };
      can_access_list: {
        Args: {
          target_list_id: string;
        };
        Returns: boolean;
      };
      resolve_auth_user_by_email: {
        Args: {
          target_email: string;
        };
        Returns: Array<{
          user_id: string;
          email: string;
          display_name: string;
        }>;
      };
      resolve_auth_users_brief: {
        Args: {
          target_user_ids: string[];
        };
        Returns: Array<{
          user_id: string;
          email: string;
          display_name: string;
        }>;
      };
    };
    Enums: {
      [_ in never]: never;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};

export type Supermarket = Database['public']['Tables']['supermarkets']['Row'];
export type StoreZone = Database['public']['Tables']['store_zones']['Row'];
export type SupermarketProduct =
  Database['public']['Tables']['supermarket_products']['Row'];
export type PriceRecord = Database['public']['Tables']['price_records']['Row'];
export type SyncRun = Database['public']['Tables']['sync_runs']['Row'];
export type CanonicalProduct =
  Database['public']['Tables']['canonical_products']['Row'];
export type UserProfile = Database['public']['Tables']['user_profiles']['Row'];
export type CustomCategory =
  Database['public']['Tables']['custom_categories']['Row'];
export type CustomCategoryItem =
  Database['public']['Tables']['custom_category_items']['Row'];
export type UserProductExclusion =
  Database['public']['Tables']['user_product_exclusions']['Row'];
export type PriceWatchlist =
  Database['public']['Tables']['price_watchlists']['Row'];
export type ShoppingList =
  Database['public']['Tables']['shopping_lists']['Row'];
export type ShoppingListMember =
  Database['public']['Tables']['shopping_list_members']['Row'];
export type ShoppingListSection =
  Database['public']['Tables']['shopping_list_sections']['Row'];
export type ShoppingListItem =
  Database['public']['Tables']['shopping_list_items']['Row'];
export type ProductNutrition =
  Database['public']['Tables']['product_nutrition']['Row'];
export type ReceiptUpload =
  Database['public']['Tables']['receipt_uploads']['Row'];

export type SupermarketInsert =
  Database['public']['Tables']['supermarkets']['Insert'];
export type StoreZoneInsert =
  Database['public']['Tables']['store_zones']['Insert'];
export type SupermarketProductInsert =
  Database['public']['Tables']['supermarket_products']['Insert'];
export type PriceRecordInsert =
  Database['public']['Tables']['price_records']['Insert'];
export type SyncRunInsert = Database['public']['Tables']['sync_runs']['Insert'];
export type SyncRunUpdate = Database['public']['Tables']['sync_runs']['Update'];
export type CanonicalProductInsert =
  Database['public']['Tables']['canonical_products']['Insert'];
export type CanonicalProductUpdate =
  Database['public']['Tables']['canonical_products']['Update'];
export type UserProfileInsert =
  Database['public']['Tables']['user_profiles']['Insert'];
export type UserProfileUpdate =
  Database['public']['Tables']['user_profiles']['Update'];
export type CustomCategoryInsert =
  Database['public']['Tables']['custom_categories']['Insert'];
export type CustomCategoryUpdate =
  Database['public']['Tables']['custom_categories']['Update'];
export type CustomCategoryItemInsert =
  Database['public']['Tables']['custom_category_items']['Insert'];
export type CustomCategoryItemUpdate =
  Database['public']['Tables']['custom_category_items']['Update'];
export type UserProductExclusionInsert =
  Database['public']['Tables']['user_product_exclusions']['Insert'];
export type PriceWatchlistInsert =
  Database['public']['Tables']['price_watchlists']['Insert'];
export type PriceWatchlistUpdate =
  Database['public']['Tables']['price_watchlists']['Update'];
export type ShoppingListInsert =
  Database['public']['Tables']['shopping_lists']['Insert'];
export type ShoppingListUpdate =
  Database['public']['Tables']['shopping_lists']['Update'];
export type ShoppingListMemberInsert =
  Database['public']['Tables']['shopping_list_members']['Insert'];
export type ShoppingListMemberUpdate =
  Database['public']['Tables']['shopping_list_members']['Update'];
export type ShoppingListSectionInsert =
  Database['public']['Tables']['shopping_list_sections']['Insert'];
export type ShoppingListSectionUpdate =
  Database['public']['Tables']['shopping_list_sections']['Update'];
export type ShoppingListItemInsert =
  Database['public']['Tables']['shopping_list_items']['Insert'];
export type ShoppingListItemUpdate =
  Database['public']['Tables']['shopping_list_items']['Update'];
export type ProductNutritionInsert =
  Database['public']['Tables']['product_nutrition']['Insert'];
export type ReceiptUploadInsert =
  Database['public']['Tables']['receipt_uploads']['Insert'];
export type ReceiptUploadUpdate =
  Database['public']['Tables']['receipt_uploads']['Update'];
