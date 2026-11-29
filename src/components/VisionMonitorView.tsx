import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Cpu, Eye, Radio, Trash2 } from 'lucide-react';
import {
  drawBitmapWithOpenCv,
  processFrameWithOpenCv,
  type OpenCvOperation,
} from '../lib/opencvProcessor.ts';
import { subscribeLiveFrames, type DecodedLiveFrame } from '../lib/liveFrameBus.ts';
import type { StreamIngestEvent } from '../types/pipeline.ts';

interface VisionMonitorViewProps {
  pipelineId: string | null;
  events: StreamIngestEvent[];
  onClearEvents: () => void;
  onNavigateToIngestApi: () => void;
}

export function VisionMonitorView({
  pipelineId,
  events,
  onClearEvents,
  onNavigateToIngestApi,
}: VisionMonitorViewProps) {
  const [selectedStreamKey, setSelectedStreamKey] = useState<string>('');
  const [operation, setOperation] = useState<OpenCvOperation>('canny');
  const [kernelSize, setKernelSize] = useState<number>(5);
  const [hasBinaryLive, setHasBinaryLive] = useState(false);
  const [cvStats, setCvStats] = useState<{ processingMs: number; edgeDensity: number }>({
    processingMs: 0,
    edgeDensity: 0,
  });
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const latestFrameRef = useRef<DecodedLiveFrame | null>(null);
  const lastHudRef = useRef<number>(0);

  const streamsByKey = useMemo(() => {
    const map = new Map<string, StreamIngestEvent>();
    for (const ev of events) {
      if (!map.has(ev.streamKey)) {
        map.set(ev.streamKey, ev);
      }
    }
    return Array.from(map.values());
  }, [events]);

  const activeEvent = useMemo(() => {
    if (streamsByKey.length === 0) return null;
    if (selectedStreamKey) {
      const found = streamsByKey.find((s) => s.streamKey === selectedStreamKey);
      if (found) return found;
    }
    return streamsByKey[0];
  }, [streamsByKey, selectedStreamKey]);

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
      const res = drawBitmapWithOpenCv(
        canvas,
        frame.bitmap,
        operation,
        kernelSize,
        frame.meta.detections
      );
      const now = performance.now();
      if (now - lastHudRef.current >= 250) {
        lastHudRef.current = now;
        setCvStats({ processingMs: res.processingMs, edgeDensity: res.edgeDensity });
      }
    };

    const unsub = subscribeLiveFrames(pipelineId, (frame) => {
      latestFrameRef.current = frame;
      dirty = true;
      setHasBinaryLive(true);
      if (!rafId) {
        rafId = window.requestAnimationFrame(paint);
      }
    });

    return () => {
      unsub();
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [pipelineId, hasBinaryLive, operation, kernelSize]);

  useEffect(() => {
    if (hasBinaryLive || !canvasRef.current || !activeEvent?.framePreviewData) return;
    void processFrameWithOpenCv(
      canvasRef.current,
      activeEvent.framePreviewData,
      operation,
      kernelSize,
      activeEvent.yoloDetections
    ).then((res) => {
      setCvStats({ processingMs: res.processingMs, edgeDensity: res.edgeDensity });
    });
  }, [hasBinaryLive, activeEvent, operation, kernelSize]);

  if (events.length === 0 && !hasBinaryLive) {
    return (
      <div className="flex-1 glass-panel rounded-[18px] p-8 flex flex-col items-center justify-center text-center">
        <div className="w-14 h-14 rounded-[16px] bg-white/[0.12] border border-white/[0.2] flex items-center justify-center mb-4">
          <Eye className="w-7 h-7 text-[#7ec9ff]" />
        </div>
        <h2 className="text-[18px] font-semibold text-white mb-2">
          Waiting for External RTSP &amp; Vision Ingest
        </h2>
        <p className="text-[13.5px] text-white/75 max-w-lg leading-relaxed mb-5">
          No telemetry packets have been ingested yet. Connect your external GStreamer worker or run the CLI simulator script against{' '}
          <span className="font-mono-tech text-white">POST /api/ingest/stream</span> to stream live YOLO bounding boxes and OpenCV.js frames over Socket.IO.
        </p>
        <button
          type="button"
          onClick={onNavigateToIngestApi}
          className="rounded-[11px] bg-[#60b0fb] hover:bg-[#4da3f5] text-slate-950 font-semibold text-[13px] px-4 py-2 transition-colors cursor-pointer"
        >
          Configure Ingest API Key
        </button>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col lg:flex-row gap-3.5 overflow-hidden">
      {/* Left: Stream Selector + Live Metrics */}
      <div className="lg:w-[300px] shrink-0 glass-panel rounded-[18px] p-4 flex flex-col overflow-hidden">
        <div className="flex items-center justify-between mb-3">
          <div className="text-[11px] font-semibold tracking-[0.08em] text-white/65 uppercase">
            INGESTED STREAMS ({streamsByKey.length})
          </div>
          <button
            type="button"
            onClick={onClearEvents}
            className="text-[11.5px] text-white/70 hover:text-rose-300 flex items-center gap-1 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Clear</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto glass-scroll space-y-2.5">
          {streamsByKey.map((stream) => {
            const isSelected = activeEvent?.streamKey === stream.streamKey;
            return (
              <button
                key={stream.streamKey}
                type="button"
                onClick={() => setSelectedStreamKey(stream.streamKey)}
                className={`w-full text-left rounded-[14px] p-3 border transition-all cursor-pointer ${
                  isSelected
                    ? 'bg-white/[0.18] border-[#67c3ff] shadow-[0_0_20px_rgba(103,195,255,0.2)]'
                    : 'bg-white/[0.09] border-white/[0.15] hover:bg-white/[0.14]'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="text-[13px] font-semibold text-white truncate">
                    {stream.streamKey}
                  </span>
                  <span className="text-[11px] font-mono-tech text-[#8bd3ff] tabular-nums">
                    {stream.fps.toFixed(1)} fps
                  </span>
                </div>
                <div className="text-[11px] font-mono-tech text-white/70 truncate">
                  {stream.sourceUrl}
                </div>
                <div className="mt-2 flex items-center gap-2 text-[11px] text-white/75 font-mono-tech tabular-nums">
                  <span>{stream.codec}</span>
                  <span>·</span>
                  <span>{stream.bitrateKbps} kbps</span>
                  <span>·</span>
                  <span>{stream.yoloDetections.length} obj</span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Right: Live OpenCV.js Frame Processor & YOLO Detections */}
      <div className="flex-1 glass-panel rounded-[18px] p-4 flex flex-col overflow-y-auto glass-scroll">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 mb-3.5 border-b border-white/[0.14]">
          <div>
            <h2 className="text-[16px] font-semibold text-white">
              OpenCV.js Kernel &amp; YOLO Detection Stage
            </h2>
            {activeEvent && (
              <div className="text-[11.5px] font-mono-tech text-white/70 mt-0.5">
                {activeEvent.sourceUrl} → {activeEvent.targetSinkUrl || 'appsink'}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(['yolo-osd', 'canny', 'sobel', 'gaussian', 'threshold'] as OpenCvOperation[]).map((op) => (
              <button
                key={op}
                type="button"
                onClick={() => setOperation(op)}
                className={`px-3 py-1.5 rounded-[10px] text-[12px] capitalize transition-colors whitespace-nowrap cursor-pointer ${
                  operation === op
                    ? 'bg-white/[0.72] text-slate-900 font-semibold'
                    : 'bg-white/[0.11] text-white/85 hover:bg-white/[0.18]'
                }`}
              >
                {op === 'yolo-osd' ? 'YOLO OSD' : op}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-3 gap-4 flex-1">
          <div className="xl:col-span-2 flex flex-col gap-3">
            <div className="relative rounded-[14px] overflow-hidden border border-white/[0.2] bg-slate-950/90 aspect-video flex items-center justify-center">
              {hasBinaryLive || activeEvent?.framePreviewData ? (
                <canvas
                  ref={canvasRef}
                  width={640}
                  height={360}
                  className="w-full h-full object-contain"
                />
              ) : (
                <div className="text-[13px] text-white/60">
                  Stream telemetry received without image framePreviewData
                </div>
              )}
            </div>

            {activeEvent && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="rounded-[12px] bg-white/[0.09] border border-white/[0.14] p-3">
                  <div className="text-[11px] text-white/65 flex items-center gap-1.5">
                    <Radio className="w-3.5 h-3.5" /> Frame Rate
                  </div>
                  <div className="text-[17px] font-semibold font-mono-tech text-white mt-1">
                    {activeEvent.fps.toFixed(1)} fps
                  </div>
                </div>
                <div className="rounded-[12px] bg-white/[0.09] border border-white/[0.14] p-3">
                  <div className="text-[11px] text-white/65 flex items-center gap-1.5">
                    <Activity className="w-3.5 h-3.5" /> Pipeline Latency
                  </div>
                  <div className="text-[17px] font-semibold font-mono-tech text-white mt-1">
                    {activeEvent.latencyMs.toFixed(1)} ms
                  </div>
                </div>
                <div className="rounded-[12px] bg-white/[0.09] border border-white/[0.14] p-3">
                  <div className="text-[11px] text-white/65 flex items-center gap-1.5">
                    <Cpu className="w-3.5 h-3.5" /> OpenCV.js Time
                  </div>
                  <div className="text-[17px] font-semibold font-mono-tech text-white mt-1">
                    {cvStats.processingMs} ms
                  </div>
                </div>
                <div className="rounded-[12px] bg-white/[0.09] border border-white/[0.14] p-3">
                  <div className="text-[11px] text-white/65">Kernel Size</div>
                  <div className="flex items-center gap-2 mt-1">
                    {[3, 5, 7].map((k) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setKernelSize(k)}
                        className={`px-2 py-0.5 rounded text-[12px] font-mono-tech cursor-pointer ${
                          kernelSize === k
                            ? 'bg-[#67c3ff] text-slate-950 font-semibold'
                            : 'bg-white/[0.12] text-white/80'
                        }`}
                      >
                        {k}x{k}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="rounded-[14px] bg-white/[0.09] border border-white/[0.14] p-3.5 flex flex-col">
            <div className="flex items-center justify-between gap-2 mb-2.5">
              <div className="text-[10.5px] font-medium tracking-[0.08em] text-white/65 uppercase">
                YOLO DETECTIONS ({activeEvent?.yoloDetections.length || 0})
              </div>
              {activeEvent?.opencvMetrics?.yoloInferenceMs !== undefined &&
                activeEvent.opencvMetrics.yoloInferenceMs > 0 && (
                  <span className="text-[10.5px] font-mono-tech text-[#84d2ff]">
                    ONNX · {activeEvent.opencvMetrics.yoloInferenceMs}ms
                  </span>
                )}
            </div>
            {activeEvent?.opencvMetrics?.yoloModelName && (
              <div className="text-[11px] font-mono-tech text-white/65 mb-2 truncate">
                Model: {activeEvent.opencvMetrics.yoloModelName}
              </div>
            )}
            <div className="flex-1 overflow-y-auto glass-scroll space-y-2">
              {activeEvent?.yoloDetections.map((det, idx) => (
                <div
                  key={`${det.label}-${idx}`}
                  className="rounded-[10px] bg-white/[0.09] border border-white/[0.12] px-3 py-2 flex items-center justify-between"
                >
                  <div>
                    <div className="text-[13px] font-medium text-white capitalize">{det.label}</div>
                    <div className="text-[11px] font-mono-tech text-white/65">
                      bbox [{det.bbox.map((n) => n.toFixed(2)).join(', ')}]
                    </div>
                  </div>
                  <div className="text-[13px] font-mono-tech font-semibold text-[#84d2ff]">
                    {(det.confidence * 100).toFixed(0)}%
                  </div>
                </div>
              ))}
              {(!activeEvent || activeEvent.yoloDetections.length === 0) && (
                <div className="text-[12px] text-white/60">No objects detected in latest frame.</div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
