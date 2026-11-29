import React, { useEffect, useRef, useState } from 'react';
import { Lock, Unlock, X, Plus, MoreHorizontal, ZoomIn, ZoomOut, RotateCcw, MonitorPlay } from 'lucide-react';
import { BlueGlassFolderIcon, IsometricNodeIcon } from './IsometricIcons.tsx';
import { ALL_TEMPLATES } from '../lib/paletteTemplates.ts';
import {
  drawBitmapWithOpenCv,
  processFrameWithOpenCv,
} from '../lib/opencvProcessor.ts';
import { subscribeLiveFrames, type DecodedLiveFrame } from '../lib/liveFrameBus.ts';
import { resolveSinkUpstreamEffects } from '../lib/pipelineGraph.ts';
import type {
  NodePaletteTemplate,
  NodeRuntimeStatus,
  PipelineEdge,
  PipelineNode,
  StreamIngestEvent,
} from '../types/pipeline.ts';

interface PipelineCanvasProps {
  pipelineId: string | null;
  nodes: PipelineNode[];
  edges: PipelineEdge[];
  selectedNodeId: string | null;
  latestEvents: StreamIngestEvent[];
  nodeStatuses: Record<string, NodeRuntimeStatus>;
  onSelectNode: (nodeId: string | null) => void;
  onMoveNode: (nodeId: string, x: number, y: number, commit: boolean) => void;
  onToggleNodeSwitch: (nodeId: string, enabled: boolean) => void;
  onToggleNodeLock: (nodeId: string, locked: boolean) => void;
  onDeleteNode: (nodeId: string) => void;
  onSpawnChildNode: (parentNode: PipelineNode) => void;
  onDropTemplate: (tpl: NodePaletteTemplate, x: number, y: number) => void;
  onCreateEdge: (sourceNodeId: string, targetNodeId: string) => void;
  onDeleteEdge: (edgeId: string) => void;
  onOpenSinkDebug: (nodeId: string) => void;
}

function getNodeEstimatedHeight(node: PipelineNode, hasSinkPreview: boolean): number {
  if (node.variant === 'hero-source') return 126;
  if (node.variant === 'toggle-card') return 114;
  if (node.category === 'sinks' && hasSinkPreview) return 156;
  return 68;
}

function SinkMiniPreview({
  pipelineId,
  sinkNodeId,
  event,
  nodes,
  edges,
}: {
  pipelineId: string | null;
  sinkNodeId: string;
  event?: StreamIngestEvent;
  nodes: PipelineNode[];
  edges: PipelineEdge[];
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const latestFrameRef = useRef<DecodedLiveFrame | null>(null);
  const lastHudRef = useRef<number>(0);
  const [hud, setHud] = useState<{ streamKey: string; fps: number } | null>(null);
  const effects = resolveSinkUpstreamEffects(sinkNodeId, nodes, edges);

  useEffect(() => {
    if (!pipelineId) return;
    let rafId = 0;
    let dirty = false;

    const paint = () => {
      rafId = 0;
      if (!dirty) return;
      dirty = false;
      const frame = latestFrameRef.current;
      const canvas = canvasRef.current;
      if (!frame || !canvas) return;
      const filteredDetections = effects.hasYolo
        ? frame.meta.detections.filter((d) => d.confidence >= effects.yoloThreshold)
        : [];
      drawBitmapWithOpenCv(
        canvas,
        frame.bitmap,
        effects.opencvOperation,
        effects.kernelSize,
        filteredDetections
      );
      const now = performance.now();
      if (now - lastHudRef.current >= 400) {
        lastHudRef.current = now;
        setHud({ streamKey: frame.meta.streamKey, fps: frame.meta.fps });
      }
    };

    const unsub = subscribeLiveFrames(pipelineId, (frame) => {
      latestFrameRef.current = frame;
      dirty = true;
      if (!rafId) {
        rafId = window.requestAnimationFrame(paint);
      }
    });

    return () => {
      unsub();
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [
    pipelineId,
    effects.opencvOperation,
    effects.kernelSize,
    effects.hasYolo,
    effects.yoloThreshold,
  ]);

  useEffect(() => {
    if (hud || !canvasRef.current || !event?.framePreviewData) return;
    const filteredDetections = effects.hasYolo
      ? event.yoloDetections.filter((d) => d.confidence >= effects.yoloThreshold)
      : [];
    void processFrameWithOpenCv(
      canvasRef.current,
      event.framePreviewData,
      effects.opencvOperation,
      effects.kernelSize,
      filteredDetections
    );
  }, [
    hud,
    event?.id,
    event?.framePreviewData,
    event?.yoloDetections,
    effects.opencvOperation,
    effects.kernelSize,
    effects.hasYolo,
    effects.yoloThreshold,
  ]);

  const labelStream = hud?.streamKey || event?.streamKey || 'gstreamer';
  const labelFps = (hud?.fps ?? event?.fps ?? 0).toFixed(1);

  return (
    <div className="mt-2 rounded-[10px] overflow-hidden border border-white/20 bg-slate-950/90 relative">
      <canvas ref={canvasRef} width={224} height={126} className="w-full h-[76px] object-cover block" />
      <div className="px-2 py-1 bg-black/55 flex items-center justify-between text-[10px] font-mono-tech text-white/85">
        <span>{labelStream}</span>
        <span>{labelFps} fps</span>
      </div>
    </div>
  );
}

export function PipelineCanvas({
  pipelineId,
  nodes,
  edges,
  selectedNodeId,
  latestEvents,
  nodeStatuses,
  onSelectNode,
  onMoveNode,
  onToggleNodeSwitch,
  onToggleNodeLock,
  onDeleteNode,
  onSpawnChildNode,
  onDropTemplate,
  onCreateEdge,
  onDeleteEdge,
  onOpenSinkDebug,
}: PipelineCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const [connectingFromId, setConnectingFromId] = useState<string | null>(null);
  const [pointerWorld, setPointerWorld] = useState<{ x: number; y: number } | null>(null);

  const dragStateRef = useRef<{
    type: 'node' | 'pan';
    nodeId?: string;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null>(null);

  const newestEvent = latestEvents[0] || null;

  function clientToWorld(clientX: number, clientY: number): { x: number; y: number } {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: (clientX - rect.left - pan.x) / zoom,
      y: (clientY - rect.top - pan.y) / zoom,
    };
  }

  function handleCanvasPointerDown(e: React.PointerEvent) {
    if (e.target === e.currentTarget || (e.target as HTMLElement).dataset.canvasBg === 'true') {
      onSelectNode(null);
      setConnectingFromId(null);
      dragStateRef.current = {
        type: 'pan',
        startClientX: e.clientX,
        startClientY: e.clientY,
        origX: pan.x,
        origY: pan.y,
        moved: false,
      };
    }
  }

  function handleNodePointerDown(e: React.PointerEvent, node: PipelineNode) {
    e.stopPropagation();
    onSelectNode(node.id);
    if (node.isLocked) return;

    dragStateRef.current = {
      type: 'node',
      nodeId: node.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX: node.x,
      origY: node.y,
      moved: false,
    };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }

  function handlePointerMove(e: React.PointerEvent) {
    if (connectingFromId) {
      setPointerWorld(clientToWorld(e.clientX, e.clientY));
    }
    const drag = dragStateRef.current;
    if (!drag) return;

    const dx = e.clientX - drag.startClientX;
    const dy = e.clientY - drag.startClientY;
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
      drag.moved = true;
    }

    if (drag.type === 'pan') {
      setPan({ x: drag.origX + dx, y: drag.origY + dy });
    } else if (drag.type === 'node' && drag.nodeId) {
      const nextX = Math.round(drag.origX + dx / zoom);
      const nextY = Math.round(drag.origY + dy / zoom);
      onMoveNode(drag.nodeId, nextX, nextY, false);
    }
  }

  function handlePointerUp(e: React.PointerEvent) {
    const drag = dragStateRef.current;
    dragStateRef.current = null;
    if (drag?.type === 'node' && drag.nodeId && drag.moved) {
      const dx = e.clientX - drag.startClientX;
      const dy = e.clientY - drag.startClientY;
      onMoveNode(
        drag.nodeId,
        Math.round(drag.origX + dx / zoom),
        Math.round(drag.origY + dy / zoom),
        true
      );
    }
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    const kind = e.dataTransfer.getData('application/gstreamer-template');
    if (!kind) return;
    const tpl = ALL_TEMPLATES.find((t) => t.kind === kind);
    if (!tpl) return;
    const pt = clientToWorld(e.clientX, e.clientY);
    onDropTemplate(tpl, Math.round(pt.x - 110), Math.round(pt.y - 34));
  }

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const hasLiveFrameStream = Boolean(
    newestEvent?.framePreviewData ||
      Object.values(nodeStatuses).some((st) => st.state === 'streaming')
  );
  const hasSinkPreview = hasLiveFrameStream;

  function getDynamicSubtitle(node: PipelineNode): string {
    const runtime = nodeStatuses[node.id];
    if (runtime && runtime.summary) {
      return runtime.summary;
    }
    if (node.kind === 'decodebin' && newestEvent) {
      return `${newestEvent.fps.toFixed(1)} fps · ${newestEvent.bitrateKbps.toLocaleString()} kbps`;
    }
    if (node.kind === 'yolo-inference' && newestEvent) {
      const thresh = Number(node.config?.confidenceThreshold ?? 0.45);
      const filtered = newestEvent.yoloDetections.filter((d) => d.confidence >= thresh);
      const ms = newestEvent.opencvMetrics?.yoloInferenceMs;
      return `${filtered.length} obj ≥ ${thresh.toFixed(2)}${ms ? ` · ${ms}ms` : ''}`;
    }
    if (node.kind === 'opencv-filter' && newestEvent && newestEvent.opencvMetrics?.processingMs !== undefined) {
      return `${String(node.config?.operation || newestEvent.opencvMetrics.operation || 'canny')} · ${newestEvent.opencvMetrics.processingMs} ms`;
    }
    if (node.category === 'sinks' && newestEvent) {
      return `${newestEvent.fps.toFixed(1)} fps · ${newestEvent.bitrateKbps} kbps`;
    }
    return node.subtitle;
  }

  return (
    <div
      ref={containerRef}
      onPointerDown={handleCanvasPointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onDragOver={(e) => e.preventDefault()}
      onDrop={handleDrop}
      data-canvas-bg="true"
      className="relative flex-1 h-full overflow-hidden rounded-[18px] select-none touch-none"
    >
      <div
        data-canvas-bg="true"
        className="pointer-events-none absolute inset-0 canvas-dot-grid"
      />

      <div
        data-canvas-bg="true"
        style={{
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          transformOrigin: '0 0',
        }}
        className="absolute inset-0"
      >
        {/* SVG Bezier Edge Layer */}
        <svg
          className="absolute inset-0 overflow-visible pointer-events-none"
          width="100%"
          height="100%"
        >
          {edges.map((edge) => {
            const src = nodeMap.get(edge.sourceNodeId);
            const tgt = nodeMap.get(edge.targetNodeId);
            if (!src || !tgt) return null;

            const x1 = src.x + (src.width || 224) / 2;
            const y1 = src.y + getNodeEstimatedHeight(src, hasSinkPreview);
            const x2 = tgt.x + (tgt.width || 224) / 2;
            const y2 = tgt.y;

            const deltaY = Math.max(36, Math.abs(y2 - y1) * 0.55);
            const d = `M ${x1} ${y1} C ${x1} ${y1 + deltaY}, ${x2} ${y2 - deltaY}, ${x2} ${y2}`;
            const isHovered = hoveredEdgeId === edge.id;
            const midX = (x1 + x2) / 2;
            const midY = (y1 + y2) / 2;

            return (
              <g key={edge.id} className="pointer-events-auto">
                <path
                  d={d}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={14}
                  className="cursor-pointer"
                  onMouseEnter={() => setHoveredEdgeId(edge.id)}
                  onMouseLeave={() => setHoveredEdgeId(null)}
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteEdge(edge.id);
                  }}
                />
                <path
                  d={d}
                  fill="none"
                  stroke={isHovered ? '#fca5a5' : 'rgba(255, 255, 255, 0.7)'}
                  strokeWidth={isHovered ? 2 : 1.35}
                  className="pointer-events-none transition-colors"
                />
                {isHovered && (
                  <g
                    transform={`translate(${midX}, ${midY})`}
                    className="cursor-pointer"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteEdge(edge.id);
                    }}
                  >
                    <circle r="9" fill="rgba(15,23,42,0.85)" stroke="rgba(255,255,255,0.6)" strokeWidth="1" />
                    <path d="M-3 -3 L3 3 M3 -3 L-3 3" stroke="#fca5a5" strokeWidth="1.5" strokeLinecap="round" />
                  </g>
                )}
              </g>
            );
          })}

          {connectingFromId && pointerWorld && (() => {
            const src = nodeMap.get(connectingFromId);
            if (!src) return null;
            const x1 = src.x + (src.width || 224) / 2;
            const y1 = src.y + getNodeEstimatedHeight(src, hasSinkPreview);
            const x2 = pointerWorld.x;
            const y2 = pointerWorld.y;
            const deltaY = Math.max(32, Math.abs(y2 - y1) * 0.5);
            const d = `M ${x1} ${y1} C ${x1} ${y1 + deltaY}, ${x2} ${y2 - deltaY}, ${x2} ${y2}`;
            return (
              <path
                d={d}
                fill="none"
                stroke="#67c3ff"
                strokeWidth="1.8"
                strokeDasharray="5 4"
              />
            );
          })()}
        </svg>

        {/* Nodes Layer */}
        {nodes.map((node) => {
          const isSelected = selectedNodeId === node.id;
          const isHovered = hoveredNodeId === node.id;
          const showActionTab =
            isSelected || isHovered || node.variant === 'hero-source' || node.variant === 'sink-card';
          const width = node.width || 224;
          const displaySubtitle = getDynamicSubtitle(node);
          const runtime = nodeStatuses[node.id];

          const runtimeAccentClass =
            runtime?.state === 'warning'
              ? 'text-amber-200'
              : runtime?.state === 'error'
              ? 'text-rose-200'
              : runtime?.state === 'streaming'
              ? 'text-[#9ce0ff]'
              : 'text-white/75';

          return (
            <div
              key={node.id}
              style={{ left: node.x, top: node.y, width }}
              onPointerDown={(e) => handleNodePointerDown(e, node)}
              onMouseEnter={() => setHoveredNodeId(node.id)}
              onMouseLeave={() => setHoveredNodeId(null)}
              className="absolute group"
            >
              {showActionTab && (
                <div
                  onPointerDown={(e) => e.stopPropagation()}
                  className="absolute -top-[25px] left-1/2 -translate-x-1/2 bg-[#eef2f6]/92 text-slate-700 rounded-t-[10px] rounded-b-[4px] px-2.5 py-[3px] border border-white/75 shadow-sm flex items-center gap-2 z-20"
                >
                  <button
                    type="button"
                    title={node.isLocked ? 'Unlock node position' : 'Lock node position'}
                    onClick={() => onToggleNodeLock(node.id, !node.isLocked)}
                    className="hover:text-slate-950 transition-colors cursor-pointer"
                  >
                    {node.isLocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3 opacity-75" />}
                  </button>
                  <button
                    type="button"
                    title="Delete node"
                    onClick={() => onDeleteNode(node.id)}
                    className="hover:text-rose-600 transition-colors cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    title="Add connected downstream node"
                    onClick={() => onSpawnChildNode(node)}
                    className="hover:text-sky-600 transition-colors cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    title="Inspect node parameters"
                    onClick={() => onSelectNode(node.id)}
                    className="hover:text-slate-950 transition-colors cursor-pointer"
                  >
                    <MoreHorizontal className="w-3 h-3" />
                  </button>
                </div>
              )}

              <button
                type="button"
                title="Connect target input"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  if (connectingFromId && connectingFromId !== node.id) {
                    onCreateEdge(connectingFromId, node.id);
                    setConnectingFromId(null);
                    setPointerWorld(null);
                  }
                }}
                className={`absolute -top-[5px] left-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full border transition-all z-10 cursor-pointer ${
                  connectingFromId && connectingFromId !== node.id
                    ? 'bg-[#67c3ff] border-white scale-125'
                    : 'bg-white/40 border-white/70 opacity-0 group-hover:opacity-100'
                }`}
              />

              {node.variant === 'hero-source' ? (
                <div
                  className={`glass-node rounded-[16px] px-4 py-3.5 text-center cursor-grab active:cursor-grabbing ${
                    isSelected ? 'glass-node-selected' : ''
                  }`}
                >
                  <BlueGlassFolderIcon className="w-14 h-12 mx-auto mb-1.5" />
                  <div className="text-[13.5px] font-medium text-white truncate">{node.title}</div>
                  <div className={`text-[11.5px] mt-0.5 tabular-nums truncate ${runtimeAccentClass}`}>
                    {displaySubtitle}
                  </div>
                </div>
              ) : node.variant === 'toggle-card' ? (
                <div
                  className={`glass-node rounded-[16px] p-3 cursor-grab active:cursor-grabbing ${
                    isSelected ? 'glass-node-selected' : ''
                  }`}
                >
                  <div className="flex items-center gap-2.5 px-1">
                    <IsometricNodeIcon kind={node.kind} className="w-8 h-8 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-medium text-white truncate">{node.title}</div>
                      <div className={`text-[11.5px] tabular-nums truncate ${runtimeAccentClass}`}>
                        {displaySubtitle}
                      </div>
                    </div>
                  </div>
                  {node.toggleLabel && (
                    <div
                      onPointerDown={(e) => e.stopPropagation()}
                      className="mt-2.5 rounded-[10px] bg-white/[0.13] border border-white/[0.14] px-3 py-1.5 flex items-center justify-between"
                    >
                      <span className="text-[12px] text-white/90">{node.toggleLabel}</span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={node.toggleEnabled}
                        onClick={() => onToggleNodeSwitch(node.id, !node.toggleEnabled)}
                        className={`w-9 h-5 rounded-full p-0.5 transition-colors cursor-pointer ${
                          node.toggleEnabled ? 'bg-[#54aaff]' : 'bg-white/25'
                        }`}
                      >
                        <div
                          className={`w-4 h-4 rounded-full bg-white shadow transition-transform ${
                            node.toggleEnabled ? 'translate-x-4' : 'translate-x-0'
                          }`}
                        />
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div
                  className={`glass-node rounded-[16px] px-3.5 py-3 cursor-grab active:cursor-grabbing ${
                    isSelected ? 'glass-node-selected' : ''
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <IsometricNodeIcon kind={node.kind} className="w-8 h-8 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-medium text-white truncate">{node.title}</div>
                      <div className={`text-[11.5px] tabular-nums truncate ${runtimeAccentClass}`}>
                        {displaySubtitle}
                      </div>
                    </div>
                  </div>

                  {/* Live Sink Output Preview & Debug Window Trigger strictly on Sink Nodes */}
                  {node.category === 'sinks' && (
                    <>
                      {hasSinkPreview && (
                        <SinkMiniPreview
                          pipelineId={pipelineId}
                          sinkNodeId={node.id}
                          event={newestEvent}
                          nodes={nodes}
                          edges={edges}
                        />
                      )}
                      <button
                        type="button"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenSinkDebug(node.id);
                        }}
                        className="mt-2 w-full rounded-[9px] bg-white/[0.13] hover:bg-white/[0.22] border border-white/[0.16] py-1 px-2.5 text-[11px] font-medium text-white flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                      >
                        <MonitorPlay className="w-3.5 h-3.5 text-[#8fd4ff]" />
                        <span>Debug Video Window</span>
                      </button>
                    </>
                  )}
                </div>
              )}

              <button
                type="button"
                title="Drag or click to wire output to another node"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  setConnectingFromId((prev) => (prev === node.id ? null : node.id));
                }}
                className={`absolute -bottom-[5px] left-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full border transition-all z-10 cursor-pointer ${
                  connectingFromId === node.id
                    ? 'bg-[#67c3ff] border-white scale-125'
                    : 'bg-white/55 border-white/80 opacity-0 group-hover:opacity-100'
                }`}
              />
            </div>
          );
        })}
      </div>

      <div className="absolute bottom-3 left-3 flex items-center gap-1 rounded-[12px] bg-white/[0.11] border border-white/[0.16] backdrop-blur-md p-1 z-20">
        <button
          type="button"
          onClick={() => setZoom((z) => Math.max(0.55, Number((z - 0.1).toFixed(2))))}
          aria-label="Zoom out"
          className="p-1.5 rounded-[8px] text-white/80 hover:text-white hover:bg-white/[0.12] cursor-pointer"
        >
          <ZoomOut className="w-3.5 h-3.5" />
        </button>
        <span className="px-1.5 text-[11px] font-mono-tech text-white/80 tabular-nums">
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          onClick={() => setZoom((z) => Math.min(1.6, Number((z + 0.1).toFixed(2))))}
          aria-label="Zoom in"
          className="p-1.5 rounded-[8px] text-white/80 hover:text-white hover:bg-white/[0.12] cursor-pointer"
        >
          <ZoomIn className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => {
            setZoom(1);
            setPan({ x: 0, y: 0 });
          }}
          aria-label="Reset canvas view"
          className="p-1.5 rounded-[8px] text-white/80 hover:text-white hover:bg-white/[0.12] cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
