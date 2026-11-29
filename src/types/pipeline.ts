export interface User {
  id: string;
  email: string;
  name: string;
  role: string;
}

export interface Pipeline {
  id: string;
  ownerId: string;
  name: string;
  folder: string;
  description: string;
  isRunning: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PipelineNodeAction {
  id: string;
  title: string;
  detail: string;
  endpoint?: string;
}

export interface PipelineNode {
  id: string;
  pipelineId: string;
  kind: string;
  category: 'sources' | 'processing' | 'sinks';
  title: string;
  subtitle: string;
  instructions: string;
  x: number;
  y: number;
  width: number;
  toggleLabel: string | null;
  toggleEnabled: boolean;
  isLocked: boolean;
  variant: 'hero-source' | 'toggle-card' | 'branch-card' | 'sink-card' | 'standard';
  config: Record<string, unknown>;
  actions: PipelineNodeAction[];
}

export interface PipelineEdge {
  id: string;
  pipelineId: string;
  sourceNodeId: string;
  targetNodeId: string;
  sourcePort: string;
  targetPort: string;
}

export interface YoloDetection {
  label: string;
  confidence: number;
  bbox: [number, number, number, number];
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

export interface StreamIngestEvent {
  id: string;
  pipelineId: string | null;
  streamKey: string;
  sourceUrl: string;
  targetSinkUrl: string;
  fps: number;
  bitrateKbps: number;
  latencyMs: number;
  frameWidth: number;
  frameHeight: number;
  codec: string;
  yoloDetections: YoloDetection[];
  opencvMetrics: OpencvMetrics;
  framePreviewData: string | null;
  status: 'streaming' | 'warning' | 'error';
  ingestedAt: string;
}

export interface ApiKeyRecord {
  id: string;
  name: string;
  keyPrefix: string;
  isActive: boolean;
  lastUsedAt: string | null;
  createdAt: string;
}

export interface NodePaletteTemplate {
  kind: string;
  category: 'sources' | 'processing' | 'sinks';
  label: string;
  defaultTitle: string;
  defaultSubtitle: string;
  defaultInstructions: string;
  variant: PipelineNode['variant'];
  toggleLabel?: string;
  defaultConfig: Record<string, unknown>;
  defaultActions: PipelineNodeAction[];
}

export interface RtspProbeResult {
  url: string;
  reachable: boolean;
  optionsStatus: number | null;
  describeStatus: number | null;
  setupStatus: number | null;
  serverHeader: string;
  codec: string;
  width: number;
  height: number;
  fps: number;
  latencyMs: number;
  sdpRaw: string;
  error?: string;
}

export interface NodeRuntimeStatus {
  nodeId: string;
  kind: string;
  state: 'idle' | 'probing' | 'streaming' | 'warning' | 'error';
  summary: string;
  detail: string;
  updatedAt: string;
  metrics?: {
    fps?: number;
    bitrateKbps?: number;
    latencyMs?: number;
    codec?: string;
    resolution?: string;
    framesProcessed?: number;
    detectionsCount?: number;
    inferenceMs?: number;
  };
}

export interface SinkDebugFrame {
  pipelineId: string;
  frameNum: number;
  fps: number;
  bitrateKbps: number;
  frameWidth: number;
  frameHeight: number;
  codec: string;
  framePreviewData: string;
}

export interface YoloModelRecord {
  id: string;
  ownerId: string | null;
  name: string;
  fileName: string;
  isDefault: boolean;
  architecture: string;
  inputName: string;
  inputShape: Array<number | string>;
  inputWidth: number;
  inputHeight: number;
  outputName: string;
  outputShape: Array<number | string>;
  outputLayout: string;
  numClasses: number;
  classNames: string[];
  fileSizeBytes: number;
  createdAt: string;
}

export interface YoloModelValidationResult {
  valid: boolean;
  architecture?: string;
  inputName?: string;
  inputShape?: Array<number | string>;
  inputType?: string;
  inputWidth?: number;
  inputHeight?: number;
  outputName?: string;
  outputShape?: Array<number | string>;
  outputType?: string;
  outputLayout?: string;
  numClasses?: number;
  classNames?: string[];
  errors: string[];
}


