export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
  public: {
    Tables: {
      faucet_log: {
        Row: {
          amount_lamports: number;
          burner_pubkey: string;
          created_at: string;
          id: number;
          ip_hash: string;
          reject_reason: string | null;
          status: string;
          treasury_balance_lamports: number | null;
          tx_signature: string | null;
        };
        ComputedFields: never;
        Insert: {
          amount_lamports: number;
          burner_pubkey: string;
          created_at?: string;
          id?: never;
          ip_hash: string;
          reject_reason?: string | null;
          status?: string;
          treasury_balance_lamports?: number | null;
          tx_signature?: string | null;
        };
        Update: {
          amount_lamports?: number;
          burner_pubkey?: string;
          created_at?: string;
          id?: never;
          ip_hash?: string;
          reject_reason?: string | null;
          status?: string;
          treasury_balance_lamports?: number | null;
          tx_signature?: string | null;
        };
        Relationships: [];
      };
      results: {
        Row: {
          base_idx: number | null;
          biggest_steal_value: number;
          cashed_out_assets: string[];
          created_at: string;
          creatures_cashed_out: number;
          display_name: string | null;
          final_cash: number;
          id: number;
          is_bot: boolean;
          mvp_creature: Json | null;
          net_worth: number;
          player_pubkey: string;
          rank: number | null;
          room_id: number;
          steals: number;
          stolen_from: number;
          tags: number;
        };
        ComputedFields: never;
        Insert: {
          base_idx?: number | null;
          biggest_steal_value?: number;
          cashed_out_assets?: string[];
          created_at?: string;
          creatures_cashed_out?: number;
          display_name?: string | null;
          final_cash?: number;
          id?: never;
          is_bot?: boolean;
          mvp_creature?: Json | null;
          net_worth?: number;
          player_pubkey: string;
          rank?: number | null;
          room_id: number;
          steals?: number;
          stolen_from?: number;
          tags?: number;
        };
        Update: {
          base_idx?: number | null;
          biggest_steal_value?: number;
          cashed_out_assets?: string[];
          created_at?: string;
          creatures_cashed_out?: number;
          display_name?: string | null;
          final_cash?: number;
          id?: never;
          is_bot?: boolean;
          mvp_creature?: Json | null;
          net_worth?: number;
          player_pubkey?: string;
          rank?: number | null;
          room_id?: number;
          steals?: number;
          stolen_from?: number;
          tags?: number;
        };
        Relationships: [
          {
            foreignKeyName: "results_room_id_fkey";
            columns: ["room_id"];
            isOneToOne: false;
            referencedRelation: "public_rooms";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "results_room_id_fkey";
            columns: ["room_id"];
            isOneToOne: false;
            referencedRelation: "rooms";
            referencedColumns: ["id"];
          },
        ];
      };
      rooms: {
        Row: {
          bots: number;
          commit_signatures: string[];
          created_at: string;
          end_slot: number | null;
          ended_at: string | null;
          humans: number;
          id: number;
          max_players: number;
          room_pda: string | null;
          start_slot: number | null;
          started_at: string | null;
          status: string;
          updated_at: string;
          winner: string | null;
        };
        ComputedFields: never;
        Insert: {
          bots?: number;
          commit_signatures?: string[];
          created_at?: string;
          end_slot?: number | null;
          ended_at?: string | null;
          humans?: number;
          id: number;
          max_players?: number;
          room_pda?: string | null;
          start_slot?: number | null;
          started_at?: string | null;
          status?: string;
          updated_at?: string;
          winner?: string | null;
        };
        Update: {
          bots?: number;
          commit_signatures?: string[];
          created_at?: string;
          end_slot?: number | null;
          ended_at?: string | null;
          humans?: number;
          id?: number;
          max_players?: number;
          room_pda?: string | null;
          start_slot?: number | null;
          started_at?: string | null;
          status?: string;
          updated_at?: string;
          winner?: string | null;
        };
        Relationships: [];
      };
      telemetry: {
        Row: {
          action: string;
          created_at: string;
          error_code: string | null;
          error_message: string | null;
          event_type: string;
          id: number;
          latency_ms: number | null;
          layer: string;
          metadata: NonNullable<Json>;
          p50_ms: number | null;
          p95_ms: number | null;
          player_pubkey: string | null;
          room_id: number | null;
          sample_count: number;
          session_id: string | null;
          source: string;
          tx_signature: string | null;
        };
        ComputedFields: never;
        Insert: {
          action: string;
          created_at?: string;
          error_code?: string | null;
          error_message?: string | null;
          event_type: string;
          id?: never;
          latency_ms?: number | null;
          layer?: string;
          metadata?: NonNullable<Json>;
          p50_ms?: number | null;
          p95_ms?: number | null;
          player_pubkey?: string | null;
          room_id?: number | null;
          sample_count?: number;
          session_id?: string | null;
          source?: string;
          tx_signature?: string | null;
        };
        Update: {
          action?: string;
          created_at?: string;
          error_code?: string | null;
          error_message?: string | null;
          event_type?: string;
          id?: never;
          latency_ms?: number | null;
          layer?: string;
          metadata?: NonNullable<Json>;
          p50_ms?: number | null;
          p95_ms?: number | null;
          player_pubkey?: string | null;
          room_id?: number | null;
          sample_count?: number;
          session_id?: string | null;
          source?: string;
          tx_signature?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "telemetry_room_id_fkey";
            columns: ["room_id"];
            isOneToOne: false;
            referencedRelation: "public_rooms";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "telemetry_room_id_fkey";
            columns: ["room_id"];
            isOneToOne: false;
            referencedRelation: "rooms";
            referencedColumns: ["id"];
          },
        ];
      };
    };
    Views: {
      leaderboard_all_time: {
        Row: {
          best_net_worth: number | null;
          biggest_steal_value: number | null;
          display_name: string | null;
          last_played_at: string | null;
          player_pubkey: string;
          rank: number | null;
          rounds_played: number;
          total_creatures_cashed_out: number | null;
          total_net_worth: number | null;
          total_steals: number | null;
          total_tags: number | null;
          wins: number;
        };
        ComputedFields: never;
        Relationships: [];
      };
      leaderboard_daily: {
        Row: {
          best_net_worth: number | null;
          biggest_steal_value: number | null;
          display_name: string | null;
          last_played_at: string | null;
          player_pubkey: string;
          rank: number | null;
          rounds_played: number;
          total_creatures_cashed_out: number | null;
          total_net_worth: number | null;
          total_steals: number | null;
          total_tags: number | null;
          wins: number;
        };
        ComputedFields: never;
        Relationships: [];
      };
      public_room_results: {
        Row: {
          base_idx: number | null;
          biggest_steal_value: number;
          cashed_out_assets: string[];
          created_at: string;
          creatures_cashed_out: number;
          display_name: string | null;
          final_cash: number;
          id: number;
          is_bot: boolean;
          mvp_creature: Json | null;
          net_worth: number;
          player_pubkey: string;
          rank: number | null;
          room_ended_at: string | null;
          room_id: number;
          room_status: string;
          steals: number;
          stolen_from: number;
          tags: number;
        };
        ComputedFields: never;
        Relationships: [
          {
            foreignKeyName: "results_room_id_fkey";
            columns: ["room_id"];
            isOneToOne: false;
            referencedRelation: "public_rooms";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "results_room_id_fkey";
            columns: ["room_id"];
            isOneToOne: false;
            referencedRelation: "rooms";
            referencedColumns: ["id"];
          },
        ];
      };
      public_rooms: {
        Row: {
          bots: number;
          commit_signatures: string[];
          created_at: string;
          ended_at: string | null;
          humans: number;
          id: number;
          max_players: number;
          room_pda: string | null;
          started_at: string | null;
          status: string;
          winner: string | null;
        };
        ComputedFields: never;
        Insert: {
          bots?: number | null;
          commit_signatures?: string[] | null;
          created_at?: string | null;
          ended_at?: string | null;
          humans?: number | null;
          id?: number | null;
          max_players?: number | null;
          room_pda?: string | null;
          started_at?: string | null;
          status?: string | null;
          winner?: string | null;
        };
        Update: {
          bots?: number | null;
          commit_signatures?: string[] | null;
          created_at?: string | null;
          ended_at?: string | null;
          humans?: number | null;
          id?: number | null;
          max_players?: number | null;
          room_pda?: string | null;
          started_at?: string | null;
          status?: string | null;
          winner?: string | null;
        };
        Relationships: [];
      };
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

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">;

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">];

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R;
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R;
      }
      ? R
      : never
    : never;

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I;
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I;
      }
      ? I
      : never
    : never;

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U;
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U;
      }
      ? U
      : never
    : never;

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never;

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never;

export const Constants = {
  public: {
    Enums: {},
  },
} as const;
