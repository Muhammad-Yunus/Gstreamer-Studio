import {
  pgSchema,
  uuid,
  text,
  boolean,
  integer,
  doublePrecision,
  timestamp,
  jsonb,
} from 'drizzle-orm/pg-core';

export const gsSchema = pgSchema('gstremer_studio');

export interface PipelineNodeAction {
  id: string;
  title: string;
  detail: string;
  endpoint?: string;
}

export interface YoloDetection {
  label: string;
  confidence: number;
  bbox: [number, number, number, number]; // normalized [x, y, w, h] 0..1
}

export interface OpencvMetrics {
  operation?: string;
  edgeDensity?: number;
  motionScore?: number;
  kernelSize?: number;
  roiCount?: number;
  processingMs?: number;
  yoloModelName?: string;
  yoloInferenceMs?: number;
}

export const users = gsSchema.table('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  role: text('role').notNull().default('operator'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const apiKeys = gsSchema.table('api_keys', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  keyPrefix: text('key_prefix').notNull(),
  keyHash: text('key_hash').notNull().unique(),
  isActive: boolean('is_active').notNull().default(true),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const pipelines = gsSchema.table('pipelines', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: uuid('owner_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  folder: text('folder').notNull().default('GStreamer pipeline'),
  description: text('description').notNull().default(''),
  isRunning: boolean('is_running').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const pipelineNodes = gsSchema.table('pipeline_nodes', {
  id: uuid('id').primaryKey().defaultRandom(),
  pipelineId: uuid('pipeline_id')
    .notNull()
    .references(() => pipelines.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  category: text('category').notNull(),
  title: text('title').notNull(),
  subtitle: text('subtitle').notNull().default(''),
  instructions: text('instructions').notNull().default(''),
  x: integer('x').notNull().default(0),
  y: integer('y').notNull().default(0),
  width: integer('width').notNull().default(224),
  toggleLabel: text('toggle_label'),
  toggleEnabled: boolean('toggle_enabled').notNull().default(true),
  isLocked: boolean('is_locked').notNull().default(false),
  variant: text('variant').notNull().default('standard'),
  config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),
  actions: jsonb('actions').$type<PipelineNodeAction[]>().notNull().default([]),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const pipelineEdges = gsSchema.table('pipeline_edges', {
  id: uuid('id').primaryKey().defaultRandom(),
  pipelineId: uuid('pipeline_id')
    .notNull()
    .references(() => pipelines.id, { onDelete: 'cascade' }),
  sourceNodeId: uuid('source_node_id')
    .notNull()
    .references(() => pipelineNodes.id, { onDelete: 'cascade' }),
  targetNodeId: uuid('target_node_id')
    .notNull()
    .references(() => pipelineNodes.id, { onDelete: 'cascade' }),
  sourcePort: text('source_port').notNull().default('out'),
  targetPort: text('target_port').notNull().default('in'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const streamIngestEvents = gsSchema.table('stream_ingest_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: uuid('owner_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  pipelineId: uuid('pipeline_id').references(() => pipelines.id, { onDelete: 'set null' }),
  apiKeyId: uuid('api_key_id').references(() => apiKeys.id, { onDelete: 'set null' }),
  streamKey: text('stream_key').notNull(),
  sourceUrl: text('source_url').notNull(),
  targetSinkUrl: text('target_sink_url').notNull().default(''),
  fps: doublePrecision('fps').notNull().default(0),
  bitrateKbps: integer('bitrate_kbps').notNull().default(0),
  latencyMs: doublePrecision('latency_ms').notNull().default(0),
  frameWidth: integer('frame_width').notNull().default(1920),
  frameHeight: integer('frame_height').notNull().default(1080),
  codec: text('codec').notNull().default('H.264'),
  yoloDetections: jsonb('yolo_detections').$type<YoloDetection[]>().notNull().default([]),
  opencvMetrics: jsonb('opencv_metrics').$type<OpencvMetrics>().notNull().default({}),
  framePreviewData: text('frame_preview_data'),
  status: text('status').notNull().default('streaming'),
  ingestedAt: timestamp('ingested_at', { withTimezone: true }).defaultNow().notNull(),
});

export const yoloModels = gsSchema.table('yolo_models', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  fileName: text('file_name').notNull(),
  storagePath: text('storage_path').notNull(),
  isDefault: boolean('is_default').notNull().default(false),
  architecture: text('architecture').notNull(),
  inputName: text('input_name').notNull(),
  inputShape: jsonb('input_shape').$type<Array<number | string>>().notNull().default([]),
  inputWidth: integer('input_width').notNull().default(640),
  inputHeight: integer('input_height').notNull().default(640),
  outputName: text('output_name').notNull(),
  outputShape: jsonb('output_shape').$type<Array<number | string>>().notNull().default([]),
  outputLayout: text('output_layout').notNull(),
  numClasses: integer('num_classes').notNull().default(80),
  classNames: jsonb('class_names').$type<string[]>().notNull().default([]),
  fileSizeBytes: integer('file_size_bytes').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

