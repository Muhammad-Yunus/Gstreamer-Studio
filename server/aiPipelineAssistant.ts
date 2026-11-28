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

export interface AiPipelinePlan {
  reply: string;
  nodesToAdd: PlannedNodeAddition[];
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

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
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

export async function planPipelineNodesWithAi(
  userMessage: string,
  history: ChatTurn[],
  nodes: ExistingGraphNode[],
  edges: ExistingGraphEdge[]
): Promise<AiPipelinePlan> {
  const ai = getGeminiClient();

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
    'Your job is to help the user design and add GStreamer nodes (and wire them cleanly) into their active visual pipeline.',
    'Reply concisely in the same language as the user (Indonesian or English), maximum 2-4 sentences.',
    'Valid node kinds ONLY: rtsp-source, file-source, webrtc-source, test-source, decodebin, yolo-inference, opencv-filter, tee-splitter, caps-scale, rtsp-sink, hls-sink, mp4-sink, webhook-sink.',
    'If the user asks to add one or more nodes, populate nodesToAdd with accurate GStreamer element instructions and wire them logically using connectFromNodeId (an existing node ID from the current graph) or chainFromPreviousAdded=true when adding a multi-step chain (e.g. decodebin -> yolo-inference -> rtsp-sink), and connectToNodeId if inserting before an existing sink.',
    'If the user is only asking a question without requesting new nodes, return nodesToAdd as an empty array [].',
    'Never invent node IDs that are not present in the provided graph summary.',
  ].join(' ');

  const prompt = [
    `CURRENT PIPELINE GRAPH:\n${JSON.stringify(graphSummary, null, 2)}`,
    recentHistoryText ? `RECENT CONVERSATION:\n${recentHistoryText}` : '',
    `USER REQUEST:\n${userMessage}`,
  ]
    .filter(Boolean)
    .join('\n\n');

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
        },
        required: ['reply', 'nodesToAdd'],
      },
    },
  });

  const rawText = (response.text ?? '{}').trim();
  const parsed = JSON.parse(rawText) as {
    reply?: string;
    nodesToAdd?: Array<Record<string, unknown>>;
  };

  const validExistingIds = new Set(nodes.map((n) => n.id));
  const sanitizedNodes: PlannedNodeAddition[] = [];

  for (const item of parsed.nodesToAdd || []) {
    const kind = String(item.kind || '');
    if (!VALID_KINDS.has(kind)) continue;
    const fromId =
      typeof item.connectFromNodeId === 'string' && validExistingIds.has(item.connectFromNodeId)
        ? item.connectFromNodeId
        : undefined;
    const toId =
      typeof item.connectToNodeId === 'string' && validExistingIds.has(item.connectToNodeId)
        ? item.connectToNodeId
        : undefined;

    sanitizedNodes.push({
      kind: kind as PlannedNodeAddition['kind'],
      title: String(item.title || kind).slice(0, 120),
      subtitle: String(item.subtitle || '').slice(0, 160),
      instructions: String(item.instructions || '').slice(0, 1500),
      connectFromNodeId: fromId,
      chainFromPreviousAdded: Boolean(item.chainFromPreviousAdded),
      connectToNodeId: toId,
      rtspUrl: typeof item.rtspUrl === 'string' ? item.rtspUrl : undefined,
      sinkUrl: typeof item.sinkUrl === 'string' ? item.sinkUrl : undefined,
      opencvOperation:
        item.opencvOperation === 'canny' ||
        item.opencvOperation === 'sobel' ||
        item.opencvOperation === 'gaussian' ||
        item.opencvOperation === 'threshold'
          ? item.opencvOperation
          : undefined,
      yoloThreshold: typeof item.yoloThreshold === 'number' ? item.yoloThreshold : undefined,
      yoloModel: typeof item.yoloModel === 'string' ? item.yoloModel : undefined,
      playlistPath: typeof item.playlistPath === 'string' ? item.playlistPath : undefined,
      outputPath: typeof item.outputPath === 'string' ? item.outputPath : undefined,
    });
  }

  return {
    reply: parsed.reply || (sanitizedNodes.length > 0 ? 'Nodes added to your pipeline.' : 'Ready.'),
    nodesToAdd: sanitizedNodes,
  };
}
