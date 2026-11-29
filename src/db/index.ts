import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.ts';

const { Pool } = pg;

const dbHost = process.env.DB_HOST;
const dbPort = Number(process.env.DB_PORT || 5432);
const dbName = process.env.DB_NAME;
const dbUser = process.env.DB_USER;
const dbPassword = process.env.DB_PASSWORD;

if (!dbHost || !dbName || !dbUser || !dbPassword) {
  throw new Error(
    'Database configuration missing. Set DB_HOST, DB_PORT, DB_NAME, DB_USER, and DB_PASSWORD in your environment or .env file.'
  );
}

const sslEnv = (process.env.DB_SSL || '').toLowerCase();
const useSsl =
  ['true', '1', 'require', 'required'].includes(sslEnv) ||
  dbHost.includes('supabase.com');

export const pool = new Pool({
  host: dbHost,
  port: dbPort,
  database: dbName,
  user: dbUser,
  password: dbPassword,
  ssl: useSsl ? { rejectUnauthorized: false } : undefined,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});

export const db = drizzle(pool, { schema });

export async function ensureSchema(): Promise<void> {
  await pool.query(`
    CREATE SCHEMA IF NOT EXISTS gstremer_studio;

    CREATE TABLE IF NOT EXISTS gstremer_studio.users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      email text NOT NULL UNIQUE,
      name text NOT NULL,
      password_hash text NOT NULL,
      role text DEFAULT 'operator' NOT NULL,
      created_at timestamptz DEFAULT now() NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gstremer_studio.api_keys (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      user_id uuid NOT NULL REFERENCES gstremer_studio.users(id) ON DELETE CASCADE,
      name text NOT NULL,
      key_prefix text NOT NULL,
      key_hash text NOT NULL UNIQUE,
      is_active boolean DEFAULT true NOT NULL,
      last_used_at timestamptz,
      created_at timestamptz DEFAULT now() NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gstremer_studio.pipelines (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      owner_id uuid NOT NULL REFERENCES gstremer_studio.users(id) ON DELETE CASCADE,
      name text NOT NULL,
      folder text DEFAULT 'GStreamer pipeline' NOT NULL,
      description text DEFAULT '' NOT NULL,
      is_running boolean DEFAULT false NOT NULL,
      created_at timestamptz DEFAULT now() NOT NULL,
      updated_at timestamptz DEFAULT now() NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gstremer_studio.pipeline_nodes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      pipeline_id uuid NOT NULL REFERENCES gstremer_studio.pipelines(id) ON DELETE CASCADE,
      kind text NOT NULL,
      category text NOT NULL,
      title text NOT NULL,
      subtitle text DEFAULT '' NOT NULL,
      instructions text DEFAULT '' NOT NULL,
      x integer DEFAULT 0 NOT NULL,
      y integer DEFAULT 0 NOT NULL,
      width integer DEFAULT 224 NOT NULL,
      toggle_label text,
      toggle_enabled boolean DEFAULT true NOT NULL,
      is_locked boolean DEFAULT false NOT NULL,
      variant text DEFAULT 'standard' NOT NULL,
      config jsonb DEFAULT '{}'::jsonb NOT NULL,
      actions jsonb DEFAULT '[]'::jsonb NOT NULL,
      created_at timestamptz DEFAULT now() NOT NULL,
      updated_at timestamptz DEFAULT now() NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gstremer_studio.pipeline_edges (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      pipeline_id uuid NOT NULL REFERENCES gstremer_studio.pipelines(id) ON DELETE CASCADE,
      source_node_id uuid NOT NULL REFERENCES gstremer_studio.pipeline_nodes(id) ON DELETE CASCADE,
      target_node_id uuid NOT NULL REFERENCES gstremer_studio.pipeline_nodes(id) ON DELETE CASCADE,
      source_port text DEFAULT 'out' NOT NULL,
      target_port text DEFAULT 'in' NOT NULL,
      created_at timestamptz DEFAULT now() NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gstremer_studio.stream_ingest_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      owner_id uuid NOT NULL REFERENCES gstremer_studio.users(id) ON DELETE CASCADE,
      pipeline_id uuid REFERENCES gstremer_studio.pipelines(id) ON DELETE SET NULL,
      api_key_id uuid REFERENCES gstremer_studio.api_keys(id) ON DELETE SET NULL,
      stream_key text NOT NULL,
      source_url text NOT NULL,
      target_sink_url text DEFAULT '' NOT NULL,
      fps double precision DEFAULT 0 NOT NULL,
      bitrate_kbps integer DEFAULT 0 NOT NULL,
      latency_ms double precision DEFAULT 0 NOT NULL,
      frame_width integer DEFAULT 1920 NOT NULL,
      frame_height integer DEFAULT 1080 NOT NULL,
      codec text DEFAULT 'H.264' NOT NULL,
      yolo_detections jsonb DEFAULT '[]'::jsonb NOT NULL,
      opencv_metrics jsonb DEFAULT '{}'::jsonb NOT NULL,
      frame_preview_data text,
      status text DEFAULT 'streaming' NOT NULL,
      ingested_at timestamptz DEFAULT now() NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gstremer_studio.yolo_models (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      owner_id uuid REFERENCES gstremer_studio.users(id) ON DELETE CASCADE,
      name text NOT NULL,
      file_name text NOT NULL,
      storage_path text NOT NULL,
      is_default boolean DEFAULT false NOT NULL,
      architecture text NOT NULL,
      input_name text NOT NULL,
      input_shape jsonb DEFAULT '[]'::jsonb NOT NULL,
      input_width integer DEFAULT 640 NOT NULL,
      input_height integer DEFAULT 640 NOT NULL,
      output_name text NOT NULL,
      output_shape jsonb DEFAULT '[]'::jsonb NOT NULL,
      output_layout text NOT NULL,
      num_classes integer DEFAULT 80 NOT NULL,
      class_names jsonb DEFAULT '[]'::jsonb NOT NULL,
      file_size_bytes integer DEFAULT 0 NOT NULL,
      created_at timestamptz DEFAULT now() NOT NULL
    );

    UPDATE gstremer_studio.pipeline_nodes
    SET
      title = 'RTSP Source stream',
      subtitle = 'Wowza H.264 · 864x480',
      instructions = 'rtspsrc location=rtsp://9627b0bf2a7b.entrypoint.cloud.wowza.com:1935/app-p5260J38/66abe4b9_stream1 latency=100 ! rtph264depay ! h264parse',
      config = jsonb_set(config, '{rtspUrl}', '"rtsp://9627b0bf2a7b.entrypoint.cloud.wowza.com:1935/app-p5260J38/66abe4b9_stream1"'::jsonb),
      updated_at = now()
    WHERE kind = 'rtsp-source'
      AND (config->>'rtspUrl' = 'rtsp://10.20.1.45:554/cam01' OR config->>'rtspUrl' = 'rtsp://10.20.1.45:554/stream1');
  `);
}
