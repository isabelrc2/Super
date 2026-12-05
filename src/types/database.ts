export type SupermarketSlug = 'mercadona' | 'carrefour' | 'dia' | 'consum';
export type DataSource = 'direct_internal_api' | 'third_party_aggregator';
export type UnitType = 'kg' | 'l' | 'ud';
export type SyncRunStatus = 'running' | 'ok' | 'error';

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
        ];
      };
      price_records: {
        Row: {
          id: string;
          supermarket_product_id: string | null;
          store_zone_id: string | null;
          price: number;
          unit_price: number | null;
          source_updated_at: string | null;
          recorded_at: string | null;
        };
        Insert: {
          id?: string;
          supermarket_product_id?: string | null;
          store_zone_id?: string | null;
          price: number;
          unit_price?: number | null;
          source_updated_at?: string | null;
          recorded_at?: string | null;
        };
        Update: {
          id?: string;
          supermarket_product_id?: string | null;
          store_zone_id?: string | null;
          price?: number;
          unit_price?: number | null;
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
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      [_ in never]: never;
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
