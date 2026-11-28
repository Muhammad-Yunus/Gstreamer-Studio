import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  MonitorPlay,
  Maximize2,
  Minimize2,
  Radio,
  Play,
  Square,
  Upload,
} from 'lucide-react';
import { processFrameWithOpenCv, type OpenCvOperation } from '../lib/opencvProcessor.ts';
import { resolveSinkUpstreamEffects } from '../lib/pipelineGraph.ts';
import type {
  NodeRuntimeStatus,
  PipelineEdge,
  PipelineNode,
  SinkDebugFrame,
  StreamIngestEvent,
} from '../types/pipeline.ts';

interface SinkDebugWindowProps {
  pipelineId: string;
  pipelineIsRunning: boolean;
  sinkNode: PipelineNode;
  allNodes: PipelineNode[];
  edges: PipelineEdge[];
  latestEvent: StreamIngestEvent | null;
  debugFrame: SinkDebugFrame | null;
  debugFeedActive: boolean;
  nodeStatuses: Record<string, NodeRuntimeStatus>;
  onEnsurePipelineRunning: () => Promise<void>;
  onStartDebugFeed: (width?: number, height?: number) => Promise<void>;
  onStopDebugFeed: () => Promise<void>;
  onClose: () => void;
}

type DebugViewMode = 'sink-final' | 'raw-source' | 'opencv-only';

export function SinkDebugWindow({
  pipelineId,
  pipelineIsRunning,
  sinkNode,
  allNodes,
  edges,
  latestEvent,
  debugFrame,
  debugFeedActive,
  nodeStatuses,
  onEnsurePipelineRunning,
  onStartDebugFeed,
  onStopDebugFeed,
  onClose,
}: SinkDebugWindowProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const hiddenVideoRef = useRef<HTMLVideoElement | null>(null);
  const offscreenCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [viewMode, setViewMode] = useState<DebugViewMode>('sink-final');
  const [expanded, setExpanded] = useState(false);
  const [startingFeed, setStartingFeed] = useState(false);
  const [localVideoUrl, setLocalVideoUrl] = useState<string | null>(null);
  const [localVideoFrame, setLocalVideoFrame] = useState<string | null>(null);
  const [localVideoName, setLocalVideoName] = useState<string | null>(null);
  const [localResolution, setLocalResolution] = useState<{ w: number; h: number } | null>(null);
  const [cvStats, setCvStats] = useState<{ processingMs: number; edgeDensity: number }>({
    processingMs: 0,
    edgeDensity: 0,
  });

  const effects = useMemo(
    () => resolveSinkUpstreamEffects(sinkNode.id, allNodes, edges),
    [sinkNode.id, allNodes, edges]
  );

  const sourceNode = useMemo(
    () => allNodes.find((n) => n.category === 'sources'),
    [allNodes]
  );
  const sourceStatus = sourceNode ? nodeStatuses[sourceNode.id] : undefined;

  const filteredDetections = useMemo(() => {
    if (!effects.hasYolo) return [];
    return (latestEvent?.yoloDetections || []).filter(
      (d) => d.confidence >= effects.yoloThreshold
    );
  }, [effects.hasYolo, effects.yoloThreshold, latestEvent?.yoloDetections]);

  // If OpenCV node was removed from the graph while viewing opencv-only, revert to sink-final
  useEffect(() => {
    if (!effects.hasOpencv && viewMode === 'opencv-only') {
      setViewMode('sink-final');
    }
  }, [effects.hasOpencv, viewMode]);

  // If a real live stream frame arrives while FFmpeg test debug feed is running, stop test feed automatically
  useEffect(() => {
    if (latestEvent?.framePreviewData && debugFeedActive) {
      void onStopDebugFeed();
    }
  }, [latestEvent?.framePreviewData, debugFeedActive, onStopDebugFeed]);

  // When opened without live frames yet, trigger real pipeline execution (never auto-start fake testsrc2)
  useEffect(() => {
    if (latestEvent?.framePreviewData || localVideoUrl || debugFeedActive) return;
    if (!sourceNode) return;
    let cancelled = false;
    setStartingFeed(true);
    void onEnsurePipelineRunning().finally(() => {
      if (!cancelled) setStartingFeed(false);
    });
    return () => {
      cancelled = true;
    };
    // Run on open / pipeline switch
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pipelineId]);

  // Stop server-side FFmpeg debug feed on unmount
  useEffect(() => {
    return () => {
      void onStopDebugFeed();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sample frames at ~10 fps if user loaded a local video file
  useEffect(() => {
    if (!localVideoUrl) return;
    const video = hiddenVideoRef.current;
    if (!video) return;

    if (!offscreenCanvasRef.current) {
      offscreenCanvasRef.current = document.createElement('canvas');
    }

    const timer = window.setInterval(() => {
      if (video.readyState < 2 || video.paused || video.ended) return;
      const targetW = 640;
      const ratio =
        video.videoHeight && video.videoWidth ? video.videoHeight / video.videoWidth : 9 / 16;
      const targetH = Math.max(180, Math.round(targetW * ratio));
      const off = offscreenCanvasRef.current!;
      if (off.width !== targetW || off.height !== targetH) {
        off.width = targetW;
        off.height = targetH;
      }
      const ctx = off.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, targetW, targetH);
      setLocalResolution({ w: video.videoWidth || targetW, h: video.videoHeight || targetH });
      setLocalVideoFrame(off.toDataURL('image/jpeg', 0.75));
    }, 100);

    return () => {
      window.clearInterval(timer);
      URL.revokeObjectURL(localVideoUrl);
    };
  }, [localVideoUrl]);

  const activeFrameData =
    latestEvent?.framePreviewData || localVideoFrame || debugFrame?.framePreviewData || null;

  const activeFrameKey =
    latestEvent?.id ||
    (localVideoFrame ? `local-${localVideoFrame.length}-${localVideoFrame.slice(-16)}` : null) ||
    (debugFrame ? `dbg-${debugFrame.frameNum}` : 'none');

  useEffect(() => {
    if (!canvasRef.current || !activeFrameData) return;

    // Respect the actual pipeline graph: if no OpenCV node is connected, passthrough raw video!
    const op: OpenCvOperation =
      viewMode === 'raw-source'
        ? 'yolo-osd'
        : effects.hasOpencv
        ? effects.opencvOperation
        : 'yolo-osd';

    const detections =
      viewMode === 'raw-source' || viewMode === 'opencv-only' || !effects.hasYolo
        ? []
        : filteredDetections;

    void processFrameWithOpenCv(
      canvasRef.current,
      activeFrameData,
      op,
      effects.kernelSize,
      detections
    ).then((res) => {
      setCvStats({ processingMs: res.processingMs, edgeDensity: res.edgeDensity });
    });
  }, [
    activeFrameKey,
    activeFrameData,
    viewMode,
    effects.hasOpencv,
    effects.opencvOperation,
    effects.kernelSize,
    effects.hasYolo,
    filteredDetections,
  ]);

  function handleSelectLocalVideo(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (localVideoUrl) {
      URL.revokeObjectURL(localVideoUrl);
    }
    const url = URL.createObjectURL(file);
    setLocalVideoName(file.name);
    setLocalVideoUrl(url);
    if (debugFeedActive) {
      void onStopDebugFeed();
    }
  }

  function handleClearLocalVideo() {
    setLocalVideoUrl(null);
    setLocalVideoFrame(null);
    setLocalVideoName(null);
    setLocalResolution(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }

  async function handleToggleFfmpegFeed() {
    if (debugFeedActive) {
      await onStopDebugFeed();
    } else {
      handleClearLocalVideo();
      setStartingFeed(true);
      try {
        await onStartDebugFeed(864, 480);
      } finally {
        setStartingFeed(false);
      }
    }
  }

  const sinkStatus = nodeStatuses[sinkNode.id];
  const targetSinkUrl = String(
    sinkNode.config?.sinkUrl ||
      latestEvent?.targetSinkUrl ||
      'rtsp://10.20.1.100:8554/live/annotated'
  );

  const activeSourceLabel = latestEvent
    ? `${latestEvent.streamKey} · ${latestEvent.codec}`
    : localVideoName
    ? `Local Video · ${localVideoName}`
    : debugFrame
    ? `FFmpeg Debug #${debugFrame.frameNum} · ${debugFrame.codec}`
    : sourceStatus?.summary || sinkStatus?.summary || 'Idle';

  const displayFps = latestEvent
    ? latestEvent.fps.toFixed(1)
    : localVideoFrame
    ? '10.0'
    : debugFrame
    ? debugFrame.fps.toFixed(1)
    : '0.0';

  const displayBitrate = latestEvent
    ? `${latestEvent.bitrateKbps} kbps`
    : debugFrame
    ? `${debugFrame.bitrateKbps} kbps`
    : localVideoFrame
    ? 'Local File'
    : '0 kbps';

  const displayLatency = latestEvent
    ? `${latestEvent.latencyMs.toFixed(1)} ms`
    : debugFrame
    ? '12.4 ms'
    : localVideoFrame
    ? '0.0 ms'
    : '—';

  const displayResolution = latestEvent
    ? `${latestEvent.frameWidth}x${latestEvent.frameHeight}`
    : localResolution
    ? `${localResolution.w}x${localResolution.h}`
    : debugFrame
    ? `${debugFrame.frameWidth}x${debugFrame.frameHeight}`
    : '—';

  const viewModes: Array<{ id: DebugViewMode; label: string }> = [
    {
      id: 'sink-final',
      label:
        effects.hasOpencv || effects.hasYolo
          ? 'Sink Output (YOLO + OpenCV)'
          : 'Sink Output (Decoded Passthrough)',
    },
    ...(effects.hasOpencv
      ? [{ id: 'opencv-only' as const, label: `OpenCV (${effects.opencvOperation})` }]
      : []),
    { id: 'raw-source', label: 'Raw Source Frame' },
  ];

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="Sink Node Debug Video Preview"
    >
      <div
        className={`studio-shell rounded-[20px] border border-white/[0.24] shadow-2xl flex flex-col overflow-hidden transition-all ${
          expanded ? 'w-full max-w-[1040px] h-[88vh]' : 'w-full max-w-[820px]'
        }`}
      >
        {localVideoUrl && (
          <video
            ref={hiddenVideoRef}
            src={localVideoUrl}
            autoPlay
            loop
            muted
            playsInline
            className="hidden"
          />
        )}
        <input
          ref={fileInputRef}
          type="file"
          accept="video/*"
          onChange={handleSelectLocalVideo}
          className="hidden"
        />

        {/* Debug Window Header */}
        <div className="px-4 py-3 border-b border-white/[0.14] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-[10px] bg-[#60b0fb]/25 border border-[#67c3ff]/45 flex items-center justify-center shrink-0">
              <MonitorPlay className="w-4 h-4 text-[#8fd4ff]" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="text-[14px] font-semibold text-white truncate">
                  {sinkNode.title} — Debug Video Window
                </h3>
                <span className="text-[10.5px] font-mono-tech text-[#9ad8ff] whitespace-nowrap">
                  DEBUG ONLY
                </span>
              </div>
              <div className="text-[11px] font-mono-tech text-white/65 truncate">
                Target: {targetSinkUrl}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {!latestEvent?.framePreviewData && (
              <>
                <button
                  type="button"
                  onClick={() => void handleToggleFfmpegFeed()}
                  className={`px-2.5 py-1.5 rounded-[9px] text-[11px] font-medium flex items-center gap-1.5 cursor-pointer border transition-colors ${
                    debugFeedActive
                      ? 'bg-emerald-400/20 border-emerald-300/40 text-emerald-100 hover:bg-emerald-400/30'
                      : 'bg-[#60b0fb]/25 border-[#67c3ff]/45 text-white hover:bg-[#60b0fb]/40'
                  }`}
                >
                  {debugFeedActive ? (
                    <>
                      <Square className="w-3 h-3 fill-current" />
                      <span className="hidden sm:inline">Stop Test Pattern</span>
                    </>
                  ) : (
                    <>
                      <Play className="w-3 h-3 fill-current" />
                      <span className="hidden sm:inline">Test Pattern</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  title="Test local MP4/WebM video through Sink"
                  className="px-2.5 py-1.5 rounded-[9px] bg-white/[0.11] hover:bg-white/[0.2] border border-white/[0.14] text-[11px] text-white/90 flex items-center gap-1.5 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5 text-[#8fd4ff]" />
                  <span className="hidden sm:inline">Local Video</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-label={expanded ? 'Restore window size' : 'Maximize debug window'}
              className="p-1.5 rounded-[9px] bg-white/[0.11] hover:bg-white/[0.2] text-white/85 cursor-pointer"
            >
              {expanded ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => {
                void onStopDebugFeed();
                onClose();
              }}
              aria-label="Close debug preview window"
              className="p-1.5 rounded-[9px] bg-white/[0.11] hover:bg-rose-500/40 text-white/85 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Debug View Mode Switcher */}
        <div className="px-4 py-2.5 border-b border-white/[0.1] flex flex-wrap items-center justify-between gap-2 shrink-0 bg-black/15">
          <div className="flex items-center gap-1.5">
            {viewModes.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setViewMode(m.id)}
                className={`px-3 py-1 rounded-[9px] text-[11.5px] transition-colors whitespace-nowrap cursor-pointer ${
                  viewMode === m.id
                    ? 'bg-white/[0.75] text-slate-900 font-semibold'
                    : 'bg-white/[0.10] text-white/85 hover:bg-white/[0.18]'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          <div className="text-[11px] font-mono-tech text-white/75 flex items-center gap-2">
            <Radio
              className={`w-3.5 h-3.5 ${
                activeFrameData ? 'text-emerald-300' : 'text-[#7ec9ff]'
              }`}
            />
            <span className="truncate max-w-[260px]">{activeSourceLabel}</span>
          </div>
        </div>

        {/* Video Viewport */}
        <div className="flex-1 p-4 flex flex-col gap-3 overflow-y-auto glass-scroll">
          <div className="relative rounded-[14px] overflow-hidden border border-white/[0.2] bg-slate-950 aspect-video w-full flex items-center justify-center">
            {activeFrameData ? (
              <>
                <canvas
                  ref={canvasRef}
                  width={640}
                  height={360}
                  className="w-full h-full object-contain"
                />
                {!latestEvent?.framePreviewData && sourceStatus?.state === 'warning' && (
                  <div className="absolute top-2.5 left-2.5 rounded-[8px] bg-slate-950/80 border border-white/[0.18] px-2.5 py-1 text-[10.5px] font-mono-tech text-white/85">
                    RTSP {sourceStatus.summary} · Running local FFmpeg debug stream
                  </div>
                )}
              </>
            ) : (
              <div className="max-w-md text-center px-6 py-8 space-y-3">
                <MonitorPlay className="w-10 h-10 text-[#7ec9ff]/70 mx-auto" />
                <div className="text-[14px] font-medium text-white">
                  {startingFeed || sourceStatus?.state === 'probing' || (pipelineIsRunning && sourceStatus?.state !== 'error' && sourceStatus?.state !== 'warning')
                    ? 'Connecting RTSP Source & Decoding Live Stream...'
                    : sourceStatus?.summary || sinkStatus?.summary || 'Waiting for Live Video Frames'}
                </div>
                <p className="text-[12px] text-white/65 leading-relaxed">
                  {sourceStatus?.detail ||
                    'Connecting to the configured RTSP source. Frames appear automatically once the first H.264 keyframe arrives, or you can load a local video / test pattern manually.'}
                </p>
                {!startingFeed && (
                  <div className="flex items-center justify-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => void onEnsurePipelineRunning()}
                      className="rounded-[9px] bg-[#60b0fb] hover:bg-[#4da3f5] text-slate-950 font-semibold text-[12px] px-3.5 py-1.5 cursor-pointer"
                    >
                      Reconnect RTSP Stream
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleFfmpegFeed()}
                      className="rounded-[9px] bg-white/[0.12] hover:bg-white/[0.2] border border-white/[0.18] text-white text-[12px] px-3.5 py-1.5 cursor-pointer"
                    >
                      Test Pattern
                    </button>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="rounded-[9px] bg-white/[0.12] hover:bg-white/[0.2] border border-white/[0.18] text-white text-[12px] px-3.5 py-1.5 cursor-pointer"
                    >
                      Load Local Video
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Real-time Debug Telemetry Bar */}
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2 text-[11.5px]">
            <div className="rounded-[10px] bg-white/[0.09] border border-white/[0.13] px-3 py-2">
              <div className="text-[10px] text-white/55 uppercase">FPS</div>
              <div className="font-mono-tech font-semibold text-white mt-0.5 tabular-nums">
                {displayFps}
              </div>
            </div>
            <div className="rounded-[10px] bg-white/[0.09] border border-white/[0.13] px-3 py-2">
              <div className="text-[10px] text-white/55 uppercase">Bitrate</div>
              <div className="font-mono-tech font-semibold text-white mt-0.5 tabular-nums">
                {displayBitrate}
              </div>
            </div>
            <div className="rounded-[10px] bg-white/[0.09] border border-white/[0.13] px-3 py-2">
              <div className="text-[10px] text-white/55 uppercase">Latency</div>
              <div className="font-mono-tech font-semibold text-white mt-0.5 tabular-nums">
                {displayLatency}
              </div>
            </div>
            <div className="rounded-[10px] bg-white/[0.09] border border-white/[0.13] px-3 py-2">
              <div className="text-[10px] text-white/55 uppercase">Resolution</div>
              <div className="font-mono-tech font-semibold text-white mt-0.5 tabular-nums">
                {displayResolution}
              </div>
            </div>
            <div className="rounded-[10px] bg-white/[0.09] border border-white/[0.13] px-3 py-2">
              <div className="text-[10px] text-white/55 uppercase">OpenCV Time</div>
              <div className="font-mono-tech font-semibold text-[#8fd4ff] mt-0.5 tabular-nums">
                {effects.hasOpencv ? `${cvStats.processingMs} ms` : 'Passthrough'}
              </div>
            </div>
            <div className="rounded-[10px] bg-white/[0.09] border border-white/[0.13] px-3 py-2">
              <div className="text-[10px] text-white/55 uppercase">YOLO Objects</div>
              <div className="font-mono-tech font-semibold text-[#8fd4ff] mt-0.5 tabular-nums">
                {effects.hasYolo
                  ? `${filteredDetections.length} (≥${effects.yoloThreshold.toFixed(2)})`
                  : 'Not in graph'}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
