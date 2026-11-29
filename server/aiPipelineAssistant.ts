import { GoogleGenAI, Type } from '@google/genai';

export interface ExistingGraphNode {
  id: string;
  kind: string;
  category: string;
  title: string;
  subtitle: string;
  x: number;
  y: number;
  config: Record<string, unknown>;
}

export interface ExistingGraphEdge {
  id: string;
  sourceNodeId: string;
  targetNodeId: string;
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface PlannedNodeAddition {
  kind:
    | 'rtsp-source'
    | 'file-source'
    | 'webrtc-source'
    | 'test-source'
    | 'decodebin'
    | 'yolo-inference'
    | 'opencv-filter'
    | 'tee-splitter'
    | 'caps-scale'
    | 'rtsp-sink'
    | 'hls-sink'
    | 'mp4-sink'
    | 'webhook-sink';
  title: string;
  subtitle: string;
  instructions: string;
  connectFromNodeId?: string;
  chainFromPreviousAdded?: boolean;
  connectToNodeId?: string;
  rtspUrl?: string;
  sinkUrl?: string;
  opencvOperation?: 'canny' | 'sobel' | 'gaussian' | 'threshold';
  yoloThreshold?: number;
  yoloModel?: string;
  playlistPath?: string;
  outputPath?: string;
}

export interface PlannedEdgeAddition {
  fromNodeId?: string;
  toNodeId?: string;
  fromNewIndex?: number;
  toNewIndex?: number;
}

export interface PlannedEdgeRemoval {
  fromNodeId: string;
  toNodeId: string;
}

export interface AiPipelinePlan {
  reply: string;
  nodesToAdd: PlannedNodeAddition[];
  edgesToAdd: PlannedEdgeAddition[];
  edgesToRemove: PlannedEdgeRemoval[];
}

const VALID_KINDS = new Set([
  'rtsp-source',
  'file-source',
  'webrtc-source',
  'test-source',
  'decodebin',
  'yolo-inference',
  'opencv-filter',
  'tee-splitter',
  'caps-scale',
  'rtsp-sink',
  'hls-sink',
  'mp4-sink',
  'webhook-sink',
]);

let cachedAi: GoogleGenAI | null = null;

function hasGeminiConfigured(): boolean {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  return Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY');
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY is not configured in Settings > Secrets.');
  }
  if (!cachedAi) {
    cachedAi = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedAi;
}

interface OpenAiFallbackConfig {
  endpointUrl: string;
  secret: string;
  model: string;
}

function getOpenAiFallbackConfig(): OpenAiFallbackConfig | null {
  const rawBase = (process.env.AI_BASE_URL || '').trim();
  const secret = (process.env.AI_SECRET || '').trim();
  const model = (process.env.AI_MODEL || '').trim() || 'gpt-4o-mini';

  if (!rawBase) return null;

  let parsed: URL;
  try {
    parsed = new URL(rawBase);
  } catch {
    throw new Error('AI_BASE_URL is not a valid URL');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('AI_BASE_URL must use http:// or https://');
  }
  if (parsed.hostname === '169.254.169.254') {
    throw new Error('AI_BASE_URL host is not permitted');
  }

  const normalizedBase = rawBase.replace(/\/+$/, '');
  const endpointUrl = normalizedBase.endsWith('/chat/completions')
    ? normalizedBase
    : `${normalizedBase}/chat/completions`;

  return { endpointUrl, secret, model };
}

function extractJsonObject(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenced && fenced[1]) {
    return fenced[1].trim();
  }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

export function mapKindMetadata(kind: PlannedNodeAddition['kind']): {
  category: 'sources' | 'processing' | 'sinks';
  variant: 'hero-source' | 'toggle-card' | 'branch-card' | 'sink-card';
  toggleLabel: string | null;
} {
  switch (kind) {
    case 'rtsp-source':
      return { category: 'sources', variant: 'hero-source', toggleLabel: null };
    case 'file-source':
    case 'webrtc-source':
    case 'test-source':
      return { category: 'sources', variant: 'branch-card', toggleLabel: null };
    case 'decodebin':
      return { category: 'processing', variant: 'toggle-card', toggleLabel: 'Hardware NVDEC' };
    case 'yolo-inference':
    case 'opencv-filter':
    case 'tee-splitter':
    case 'caps-scale':
      return { category: 'processing', variant: 'branch-card', toggleLabel: null };
    case 'rtsp-sink':
    case 'hls-sink':
    case 'mp4-sink':
    case 'webhook-sink':
      return { category: 'sinks', variant: 'sink-card', toggleLabel: null };
  }
}

function isPlaceholderText(val: unknown): boolean {
  if (typeof val !== 'string') return true;
  const normalized = val.trim().toLowerCase();
  return (
    !normalized ||
    normalized === 'string' ||
    normalized === '<string>' ||
    normalized === 'reply' ||
    normalized === 'title' ||
    normalized === 'subtitle' ||
    normalized === 'instructions' ||
    normalized === 'optional' ||
    normalized.startsWith('concise helpful explanation')
  );
}

function defaultNodeText(
  kind: PlannedNodeAddition['kind'],
  extractedRtspUrl?: string
): { title: string; subtitle: string; instructions: string } {
  switch (kind) {
    case 'rtsp-source':
      return {
        title: 'RTSP Source',
        subtitle: extractedRtspUrl || 'H.264 RTSP live ingest',
        instructions: extractedRtspUrl
          ? `rtspsrc location=${extractedRtspUrl} latency=100 ! rtph264depay ! h264parse`
          : 'rtspsrc location=rtsp://127.0.0.1:8554/live/stream latency=100 ! rtph264depay ! h264parse',
      };
    case 'file-source':
      return {
        title: 'File / URI Source',
        subtitle: 'Local MP4 / MKV demuxer',
        instructions: 'filesrc location=/media/input.mp4 ! qtdemux ! h264parse',
      };
    case 'webrtc-source':
      return {
        title: 'WebRTC / SRT Source',
        subtitle: 'Low-latency SRT/WebRTC ingest',
        instructions: 'srtsrc uri=srt://0.0.0.0:9000 ! tsdemux ! h264parse',
      };
    case 'test-source':
      return {
        title: 'Test Pattern',
        subtitle: 'videotestsrc SMPTE pattern',
        instructions: 'videotestsrc is-live=true pattern=smpte ! video/x-raw,width=1280,height=720,framerate=30/1',
      };
    case 'decodebin':
      return {
        title: 'GStreamer Decodebin',
        subtitle: 'Hardware NVDEC / avdec_h264',
        instructions: 'decodebin ! videoconvert',
      };
    case 'yolo-inference':
      return {
        title: 'YOLO v8 Inference',
        subtitle: 'ONNX Runtime object detection',
        instructions: 'videoconvert ! yoloinfer model=yolov8n.onnx threshold=0.45 ! bboxoverlay',
      };
    case 'opencv-filter':
      return {
        title: 'OpenCV.js Vision',
        subtitle: 'Canny / Sobel vision filter',
        instructions: 'videoconvert ! cvfilter op=canny ! videoconvert',
      };
    case 'tee-splitter':
      return {
        title: 'Tee Splitter',
        subtitle: 'Multi-branch stream fan-out',
        instructions: 'tee name=t t. ! queue t. ! queue',
      };
    case 'caps-scale':
      return {
        title: 'Caps & Scale',
        subtitle: 'videoscale · 1280x720',
        instructions: 'videoscale ! video/x-raw,width=1280,height=720 ! videoconvert',
      };
    case 'rtsp-sink':
      return {
        title: 'RTSP Sink',
        subtitle: 'rtspclientsink · live output',
        instructions: 'x264enc tune=zerolatency ! rtspclientsink location=rtsp://127.0.0.1:8554/live/out protocols=tcp',
      };
    case 'hls-sink':
      return {
        title: 'HLS / DASH Sink',
        subtitle: 'hlssink2 · segmented stream',
        instructions: 'x264enc tune=zerolatency ! mpegtsmux ! hlssink2 location=/var/hls/seg%05d.ts',
      };
    case 'mp4-sink':
      return {
        title: 'MP4 Archive',
        subtitle: 'splitmuxsink · segmented MP4',
        instructions: 'x264enc ! mp4mux ! filesink location=/recordings/output.mp4',
      };
    case 'webhook-sink':
      return {
        title: 'WS Telemetry',
        subtitle: 'appsink JSON metadata bridge',
        instructions: 'appsink emit-signals=true drop=true max-buffers=1',
      };
  }
}

function extractFirstRtspUrl(text: string): string | undefined {
  const match = text.match(/rtsp:\/\/[^\s"'<>]+/i);
  if (!match) return undefined;
  return match[0].replace(/[.,;!?)]+$/, '');
}

function pickUpstreamAnchorNode(
  existingNodes: ExistingGraphNode[],
  existingEdges: ExistingGraphEdge[]
): ExistingGraphNode | undefined {
  if (existingNodes.length === 0) return undefined;

  const nodeMap = new Map(existingNodes.map((n) => [n.id, n]));
  const outgoingMap = new Map<string, string[]>();
  for (const e of existingEdges) {
    const list = outgoingMap.get(e.sourceNodeId) || [];
    list.push(e.targetNodeId);
    outgoingMap.set(e.sourceNodeId, list);
  }

  const processingNodes = existingNodes.filter((n) => n.category === 'processing');
  if (processingNodes.length > 0) {
    // Prefer the tail processing node (one feeding into a sink or having no processing child)
    const beforeSink = processingNodes.find((p) =>
      (outgoingMap.get(p.id) || []).some((tid) => nodeMap.get(tid)?.category === 'sinks')
    );
    if (beforeSink) return beforeSink;

    const leafProcessing = processingNodes.find(
      (p) => !(outgoingMap.get(p.id) || []).some((tid) => nodeMap.get(tid)?.category === 'processing')
    );
    return leafProcessing || processingNodes[processingNodes.length - 1];
  }

  const sourceNodes = existingNodes.filter((n) => n.category === 'sources');
  if (sourceNodes.length > 0) {
    const connectedSource = sourceNodes.find((s) => (outgoingMap.get(s.id) || []).length > 0);
    return connectedSource || sourceNodes[0];
  }

  return undefined;
}

export function sanitizeAiPlan(
  rawText: string,
  validExistingIds: Set<string>,
  userMessage = '',
  existingNodes: ExistingGraphNode[] = [],
  existingEdges: ExistingGraphEdge[] = []
): AiPipelinePlan {
  const cleaned = extractJsonObject(rawText);
  const parsed = JSON.parse(cleaned || '{}') as {
    reply?: unknown;
    nodesToAdd?: Array<Record<string, unknown>>;
    edgesToAdd?: Array<Record<string, unknown>>;
    edgesToRemove?: Array<Record<string, unknown>>;
  };

  const userRtspUrl = extractFirstRtspUrl(userMessage);
  const sanitizedNodes: PlannedNodeAddition[] = [];

  for (const item of parsed.nodesToAdd || []) {
    const kindStr = String(item.kind || '');
    if (!VALID_KINDS.has(kindStr)) continue;
    const kind = kindStr as PlannedNodeAddition['kind'];

    const fromId =
      typeof item.connectFromNodeId === 'string' && validExistingIds.has(item.connectFromNodeId)
        ? item.connectFromNodeId
        : undefined;
    const toId =
      typeof item.connectToNodeId === 'string' && validExistingIds.has(item.connectToNodeId)
        ? item.connectToNodeId
        : undefined;

    const rawRtspUrl =
      typeof item.rtspUrl === 'string' && /^rtsp:\/\//i.test(item.rtspUrl.trim())
        ? item.rtspUrl.trim()
        : undefined;
    const effectiveRtspUrl =
      kind === 'rtsp-source' ? rawRtspUrl || userRtspUrl : rawRtspUrl;

    const defaults = defaultNodeText(kind, effectiveRtspUrl);
    const title = !isPlaceholderText(item.title)
      ? String(item.title).trim().slice(0, 120)
      : defaults.title;
    const subtitle = !isPlaceholderText(item.subtitle)
      ? String(item.subtitle).trim().slice(0, 160)
      : defaults.subtitle;
    const instructions = !isPlaceholderText(item.instructions)
      ? String(item.instructions).trim().slice(0, 1500)
      : defaults.instructions;

    const meta = mapKindMetadata(kind);
    const shouldChainFromPrev =
      sanitizedNodes.length > 0 &&
      (Boolean(item.chainFromPreviousAdded) || (!fromId && meta.category !== 'sources'));

    sanitizedNodes.push({
      kind,
      title,
      subtitle,
      instructions,
      connectFromNodeId: fromId,
      chainFromPreviousAdded: shouldChainFromPrev,
      connectToNodeId: toId,
      rtspUrl: effectiveRtspUrl,
      sinkUrl:
        typeof item.sinkUrl === 'string' && !isPlaceholderText(item.sinkUrl)
          ? item.sinkUrl.trim()
          : undefined,
      opencvOperation:
        item.opencvOperation === 'canny' ||
        item.opencvOperation === 'sobel' ||
        item.opencvOperation === 'gaussian' ||
        item.opencvOperation === 'threshold'
          ? item.opencvOperation
          : undefined,
      yoloThreshold: typeof item.yoloThreshold === 'number' ? item.yoloThreshold : undefined,
      yoloModel:
        typeof item.yoloModel === 'string' && !isPlaceholderText(item.yoloModel)
          ? item.yoloModel.trim()
          : undefined,
      playlistPath:
        typeof item.playlistPath === 'string' && !isPlaceholderText(item.playlistPath)
          ? item.playlistPath.trim()
          : undefined,
      outputPath:
        typeof item.outputPath === 'string' && !isPlaceholderText(item.outputPath)
          ? item.outputPath.trim()
          : undefined,
    });
  }

  const sanitizedEdges: PlannedEdgeAddition[] = [];
  for (const edge of parsed.edgesToAdd || []) {
    if (!edge || typeof edge !== 'object') continue;
    const fromNodeId =
      typeof edge.fromNodeId === 'string' && validExistingIds.has(edge.fromNodeId)
        ? edge.fromNodeId
        : undefined;
    const toNodeId =
      typeof edge.toNodeId === 'string' && validExistingIds.has(edge.toNodeId)
        ? edge.toNodeId
        : undefined;
    const fromNewIndex =
      typeof edge.fromNewIndex === 'number' &&
      Number.isInteger(edge.fromNewIndex) &&
      edge.fromNewIndex >= 0 &&
      edge.fromNewIndex < sanitizedNodes.length
        ? edge.fromNewIndex
        : undefined;
    const toNewIndex =
      typeof edge.toNewIndex === 'number' &&
      Number.isInteger(edge.toNewIndex) &&
      edge.toNewIndex >= 0 &&
      edge.toNewIndex < sanitizedNodes.length
        ? edge.toNewIndex
        : undefined;

    const hasSource = fromNodeId !== undefined || fromNewIndex !== undefined;
    const hasTarget = toNodeId !== undefined || toNewIndex !== undefined;
    if (!hasSource || !hasTarget) continue;
    if (fromNodeId && toNodeId && fromNodeId === toNodeId) continue;
    if (fromNewIndex !== undefined && toNewIndex !== undefined && fromNewIndex === toNewIndex) {
      continue;
    }

    sanitizedEdges.push({ fromNodeId, toNodeId, fromNewIndex, toNewIndex });
  }

  const sanitizedRemovals: PlannedEdgeRemoval[] = [];
  const removalKeys = new Set<string>();
  const addRemoval = (fromNodeId: string, toNodeId: string) => {
    const key = `${fromNodeId}->${toNodeId}`;
    if (removalKeys.has(key)) return;
    if (!existingEdges.some((e) => e.sourceNodeId === fromNodeId && e.targetNodeId === toNodeId)) {
      return;
    }
    removalKeys.add(key);
    sanitizedRemovals.push({ fromNodeId, toNodeId });
  };

  for (const rem of parsed.edgesToRemove || []) {
    if (!rem || typeof rem !== 'object') continue;
    const fromNodeId =
      typeof rem.fromNodeId === 'string' && validExistingIds.has(rem.fromNodeId)
        ? rem.fromNodeId
        : undefined;
    const toNodeId =
      typeof rem.toNodeId === 'string' && validExistingIds.has(rem.toNodeId)
        ? rem.toNodeId
        : undefined;
    if (fromNodeId && toNodeId && fromNodeId !== toNodeId) {
      addRemoval(fromNodeId, toNodeId);
    }
  }

  // Graph-aware deterministic wiring so new nodes NEVER float detached from an existing pipeline
  if (sanitizedNodes.length > 0 && existingNodes.length > 0) {
    const existingNodeMap = new Map(existingNodes.map((n) => [n.id, n]));

    // If AI duplicated an existing sink whose exact title already exists on canvas, wire to that existing sink instead
    if (sanitizedNodes.length > 1) {
      const lastNode = sanitizedNodes[sanitizedNodes.length - 1];
      if (mapKindMetadata(lastNode.kind).category === 'sinks') {
        const matchingExistingSink = existingNodes.find(
          (n) =>
            n.category === 'sinks' &&
            n.title.trim().toLowerCase() === lastNode.title.trim().toLowerCase()
        );
        if (matchingExistingSink) {
          sanitizedNodes.pop();
          sanitizedNodes[sanitizedNodes.length - 1].connectToNodeId = matchingExistingSink.id;
        }
      }
    }

    const firstNode = sanitizedNodes[0];
    if (mapKindMetadata(firstNode.kind).category !== 'sources' && !firstNode.connectFromNodeId) {
      const anchor = pickUpstreamAnchorNode(existingNodes, existingEdges);
      if (anchor) {
        firstNode.connectFromNodeId = anchor.id;
      }
    }

    // If adding processing node(s) without adding a new sink, splice directly before an existing downstream sink
    const lastNode = sanitizedNodes[sanitizedNodes.length - 1];
    const addsSink = sanitizedNodes.some((n) => mapKindMetadata(n.kind).category === 'sinks');
    if (!addsSink && firstNode.connectFromNodeId) {
      const anchorId = firstNode.connectFromNodeId;
      if (!lastNode.connectToNodeId) {
        const directSinkEdge = existingEdges.find(
          (e) =>
            e.sourceNodeId === anchorId &&
            existingNodeMap.get(e.targetNodeId)?.category === 'sinks'
        );
        if (directSinkEdge) {
          lastNode.connectToNodeId = directSinkEdge.targetNodeId;
        }
      }
      if (
        lastNode.connectToNodeId &&
        existingNodeMap.get(anchorId)?.kind !== 'tee-splitter'
      ) {
        addRemoval(anchorId, lastNode.connectToNodeId);
      }
    }
  }

  let reply = typeof parsed.reply === 'string' ? parsed.reply.trim() : '';
  if (isPlaceholderText(reply)) {
    if (sanitizedNodes.length > 0) {
      const titles = sanitizedNodes.map((n) => n.title).join(' -> ');
      reply =
        sanitizedNodes.length > 1
          ? `Menambahkan dan menghubungkan ${titles} ke pipeline.`
          : `Menambahkan node ${titles} ke pipeline.`;
    } else if (sanitizedEdges.length > 0) {
      reply = `Menghubungkan ${sanitizedEdges.length} koneksi antar node pada pipeline.`;
    } else {
      reply = 'Siap membantu menambah dan menghubungkan node GStreamer pada pipeline.';
    }
  }

  return {
    reply,
    nodesToAdd: sanitizedNodes,
    edgesToAdd: sanitizedEdges,
    edgesToRemove: sanitizedRemovals,
  };
}

async function planWithGemini(
  systemInstruction: string,
  prompt: string,
  validExistingIds: Set<string>,
  userMessage: string,
  existingNodes: ExistingGraphNode[],
  existingEdges: ExistingGraphEdge[]
): Promise<AiPipelinePlan> {
  const ai = getGeminiClient();

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: prompt,
    config: {
      systemInstruction,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          reply: {
            type: Type.STRING,
            description: 'Concise helpful explanation to show in chat.',
          },
          nodesToAdd: {
            type: Type.ARRAY,
            description: 'List of new GStreamer nodes to add to the pipeline.',
            items: {
              type: Type.OBJECT,
              properties: {
                kind: {
                  type: Type.STRING,
                  description:
                    'Must be one of: rtsp-source, file-source, webrtc-source, test-source, decodebin, yolo-inference, opencv-filter, tee-splitter, caps-scale, rtsp-sink, hls-sink, mp4-sink, webhook-sink',
                },
                title: { type: Type.STRING },
                subtitle: { type: Type.STRING },
                instructions: { type: Type.STRING },
                connectFromNodeId: {
                  type: Type.STRING,
                  description: 'Existing node UUID to connect from, if applicable.',
                },
                chainFromPreviousAdded: {
                  type: Type.BOOLEAN,
                  description: 'True to connect from the immediately preceding node in nodesToAdd.',
                },
                connectToNodeId: {
                  type: Type.STRING,
                  description: 'Existing node UUID to connect into, if applicable.',
                },
                rtspUrl: { type: Type.STRING },
                sinkUrl: { type: Type.STRING },
                opencvOperation: {
                  type: Type.STRING,
                  description: 'canny, sobel, gaussian, or threshold',
                },
                yoloThreshold: { type: Type.NUMBER },
                yoloModel: { type: Type.STRING },
                playlistPath: { type: Type.STRING },
                outputPath: { type: Type.STRING },
              },
              required: ['kind', 'title', 'subtitle', 'instructions'],
            },
          },
          edgesToAdd: {
            type: Type.ARRAY,
            description:
              'Optional extra connections between existing nodes (fromNodeId/toNodeId) or newly created nodes (fromNewIndex/toNewIndex).',
            items: {
              type: Type.OBJECT,
              properties: {
                fromNodeId: { type: Type.STRING },
                toNodeId: { type: Type.STRING },
                fromNewIndex: { type: Type.INTEGER },
                toNewIndex: { type: Type.INTEGER },
              },
            },
          },
          edgesToRemove: {
            type: Type.ARRAY,
            description:
              'Optional existing edges (fromNodeId -> toNodeId) to remove when splicing a new node between two connected existing nodes.',
            items: {
              type: Type.OBJECT,
              properties: {
                fromNodeId: { type: Type.STRING },
                toNodeId: { type: Type.STRING },
              },
              required: ['fromNodeId', 'toNodeId'],
            },
          },
        },
        required: ['reply', 'nodesToAdd'],
      },
    },
  });

  return sanitizeAiPlan(
    response.text ?? '{}',
    validExistingIds,
    userMessage,
    existingNodes,
    existingEdges
  );
}

async function planWithOpenAiFallback(
  cfg: OpenAiFallbackConfig,
  systemInstruction: string,
  history: ChatTurn[],
  graphSummary: unknown,
  userMessage: string,
  validExistingIds: Set<string>,
  existingNodes: ExistingGraphNode[],
  existingEdges: ExistingGraphEdge[]
): Promise<AiPipelinePlan> {
  const jsonContract = [
    systemInstruction,
    'Respond ONLY with a single valid JSON object (no markdown fences, no commentary).',
    'IMPORTANT RULES:',
    '- "reply" MUST be a real natural-language explanation (2-3 sentences in the user language). NEVER write literally "string".',
    '- ALWAYS inspect CURRENT PIPELINE GRAPH first! If existing nodes exist, connect new processing/sink nodes to an existing upstream node UUID via "connectFromNodeId" on the first added node (never leave a floating disconnected branch!).',
    '- If inserting a processing node between an existing parent A and existing sink B, set "connectFromNodeId": A.id, "connectToNodeId": B.id, and put {"fromNodeId": A.id, "toNodeId": B.id} in "edgesToRemove".',
    '- For multi-node additions (e.g. YOLO -> Multi-RTSP Sink), set "connectFromNodeId" on node 0 to the existing source/processing UUID and "chainFromPreviousAdded": true on subsequent nodes.',
    '- Do NOT duplicate an existing source or existing sink that is already in CURRENT PIPELINE GRAPH.',
    'Example valid JSON when extending an existing pipeline (where existing source UUID is "src-uuid-1"):',
    JSON.stringify({
      reply: 'Saya telah menambahkan YOLO v8 Inference terhubung dari RTSP Source yang ada dan menyambungkannya ke Multi-RTSP Sink.',
      nodesToAdd: [
        {
          kind: 'yolo-inference',
          title: 'YOLO v8 Inference',
          subtitle: 'ONNX Runtime · YOLOv8n',
          instructions: 'videoconvert ! yoloinfer model=yolov8n.onnx threshold=0.45 ! bboxoverlay',
          connectFromNodeId: 'src-uuid-1',
        },
        {
          kind: 'rtsp-sink',
          title: 'Multi-RTSP Sink',
          subtitle: 'rtspclientsink · annotated stream',
          instructions: 'x264enc tune=zerolatency ! rtspclientsink location=rtsp://127.0.0.1:8554/live/annotated',
          chainFromPreviousAdded: true,
        },
      ],
      edgesToAdd: [],
      edgesToRemove: [],
    }),
  ].join('\n');

  const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
    { role: 'system', content: jsonContract },
    ...history.slice(-6).map((h) => ({
      role: h.role,
      content: h.content,
    })),
    {
      role: 'user',
      content: `CURRENT PIPELINE GRAPH:\n${JSON.stringify(graphSummary, null, 2)}\n\nUSER REQUEST:\n${userMessage}`,
    },
  ];

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (cfg.secret) {
    headers.Authorization = `Bearer ${cfg.secret}`;
  }

  const doRequest = async (includeResponseFormat: boolean) => {
    const body: Record<string, unknown> = {
      model: cfg.model,
      messages,
      temperature: 0.2,
    };
    if (includeResponseFormat) {
      body.response_format = { type: 'json_object' };
    }
    return fetch(cfg.endpointUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    });
  };

  let res = await doRequest(true);
  if (res.status === 400) {
    // Some OpenAI-compatible providers reject response_format: json_object
    res = await doRequest(false);
  }

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw new Error(`OpenAI-compatible fallback error (${res.status}): ${errBody.slice(0, 300) || res.statusText}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string | null } }>;
  };
  const content = data?.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error('OpenAI-compatible fallback returned an empty completion');
  }

  return sanitizeAiPlan(content, validExistingIds, userMessage, existingNodes, existingEdges);
}

export async function planPipelineNodesWithAi(
  userMessage: string,
  history: ChatTurn[],
  nodes: ExistingGraphNode[],
  edges: ExistingGraphEdge[]
): Promise<AiPipelinePlan> {
  const graphSummary = {
    nodes: nodes.map((n) => ({
      id: n.id,
      kind: n.kind,
      category: n.category,
      title: n.title,
      subtitle: n.subtitle,
      x: n.x,
      y: n.y,
    })),
    edges: edges.map((e) => ({
      from: e.sourceNodeId,
      to: e.targetNodeId,
    })),
  };

  const recentHistoryText = history
    .slice(-6)
    .map((h) => `${h.role === 'user' ? 'User' : 'Assistant'}: ${h.content}`)
    .join('\n');

  const systemInstruction = [
    'You are the GstremerStudio AI Pipeline Architect.',
    'Your job is to inspect the CURRENT PIPELINE GRAPH and modify or extend it seamlessly (never create detached disconnected pipelines when an existing source/pipeline is already present, unless the user explicitly asks for a separate new source).',
    'Reply concisely in the same language as the user (Indonesian or English), maximum 2-4 sentences. Never reply with placeholder words like "string".',
    'Valid node kinds ONLY: rtsp-source, file-source, webrtc-source, test-source, decodebin, yolo-inference, opencv-filter, tee-splitter, caps-scale, rtsp-sink, hls-sink, mp4-sink, webhook-sink.',
    'CRITICAL GRAPH WIRING RULES:',
    '1) When adding processing/sink nodes to an existing pipeline, ALWAYS set connectFromNodeId on nodesToAdd[0] to an existing upstream node UUID from CURRENT PIPELINE GRAPH (such as the existing rtsp-source, decodebin, or tee-splitter).',
    '2) When adding multiple sequential new nodes, set chainFromPreviousAdded=true on nodesToAdd[1..N].',
    '3) When inserting a processing node between an existing parent A and existing sink B (A -> B), set connectFromNodeId=A.id, connectToNodeId=B.id, and add {fromNodeId: A.id, toNodeId: B.id} to edgesToRemove so the node splices cleanly inline.',
    '4) Do not re-create a source or sink node that already exists in CURRENT PIPELINE GRAPH; reference its existing UUID instead.',
    '5) If the user provides an rtsp:// URL for a new source, set rtspUrl on rtsp-source and include it in instructions.',
    '6) Never invent node IDs that are not present in the provided graph summary.',
  ].join(' ');

  const prompt = [
    `CURRENT PIPELINE GRAPH:\n${JSON.stringify(graphSummary, null, 2)}`,
    recentHistoryText ? `RECENT CONVERSATION:\n${recentHistoryText}` : '',
    `USER REQUEST:\n${userMessage}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const validExistingIds = new Set(nodes.map((n) => n.id));
  const fallbackCfg = getOpenAiFallbackConfig();

  let geminiError: unknown = null;
  if (hasGeminiConfigured()) {
    try {
      return await planWithGemini(
        systemInstruction,
        prompt,
        validExistingIds,
        userMessage,
        nodes,
        edges
      );
    } catch (err) {
      geminiError = err;
      const errMsg = err instanceof Error ? err.message : String(err);
      if (!fallbackCfg) {
        throw err;
      }
      console.warn(`Gemini AI failed (${errMsg}); falling back to OpenAI-compatible endpoint (${fallbackCfg.model}).`);
    }
  }

  if (fallbackCfg) {
    try {
      return await planWithOpenAiFallback(
        fallbackCfg,
        systemInstruction,
        history,
        graphSummary,
        userMessage,
        validExistingIds,
        nodes,
        edges
      );
    } catch (fallbackErr) {
      const fbMsg = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
      if (geminiError) {
        const gMsg = geminiError instanceof Error ? geminiError.message : String(geminiError);
        throw new Error(`Gemini failed (${gMsg}) and OpenAI fallback failed (${fbMsg})`);
      }
      throw fallbackErr;
    }
  }

  throw new Error('GEMINI_API_KEY is not configured in Settings > Secrets (and AI_BASE_URL fallback is not set).');
}
