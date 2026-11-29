import type { PipelineEdge, PipelineNode } from '../types/pipeline.ts';
import type { OpenCvOperation } from './opencvProcessor.ts';

export interface SinkUpstreamEffects {
  hasOpencv: boolean;
  opencvOperation: OpenCvOperation;
  kernelSize: number;
  hasYolo: boolean;
  yoloThreshold: number;
  yoloModelId: string | null;
  upstreamChain: PipelineNode[];
}

/**
 * Resolves which processing stages (YOLO, OpenCV.js) are actually connected
 * upstream of a given Sink node in the current pipeline graph.
 */
export function resolveSinkUpstreamEffects(
  sinkNodeId: string,
  allNodes: PipelineNode[],
  edges: PipelineEdge[]
): SinkUpstreamEffects {
  const nodeMap = new Map(allNodes.map((n) => [n.id, n]));
  const incomingMap = new Map<string, string[]>();

  for (const e of edges) {
    const list = incomingMap.get(e.targetNodeId) || [];
    list.push(e.sourceNodeId);
    incomingMap.set(e.targetNodeId, list);
  }

  const visited = new Set<string>();
  const queue: string[] = [...(incomingMap.get(sinkNodeId) || [])];
  const upstreamChain: PipelineNode[] = [];

  while (queue.length > 0) {
    const curId = queue.shift()!;
    if (visited.has(curId)) continue;
    visited.add(curId);
    const node = nodeMap.get(curId);
    if (!node) continue;
    upstreamChain.push(node);
    for (const prevId of incomingMap.get(curId) || []) {
      if (!visited.has(prevId)) {
        queue.push(prevId);
      }
    }
  }

  const opencvNode = upstreamChain.find(
    (n) => n.kind === 'opencv-filter' && n.toggleEnabled !== false
  );
  const yoloNode = upstreamChain.find(
    (n) => n.kind === 'yolo-inference' && n.toggleEnabled !== false
  );

  const hasOpencv = Boolean(opencvNode);
  const opencvOperation: OpenCvOperation = hasOpencv
    ? ((opencvNode?.config?.operation as OpenCvOperation) || 'canny')
    : 'yolo-osd';

  const kernelSize = Number(opencvNode?.config?.kernelSize ?? 5);
  const hasYolo = Boolean(yoloNode);
  const yoloThreshold = Number(yoloNode?.config?.confidenceThreshold ?? 0.45);
  const yoloModelId = yoloNode?.config?.modelId ? String(yoloNode.config.modelId) : null;

  return {
    hasOpencv,
    opencvOperation,
    kernelSize,
    hasYolo,
    yoloThreshold,
    yoloModelId,
    upstreamChain,
  };
}
