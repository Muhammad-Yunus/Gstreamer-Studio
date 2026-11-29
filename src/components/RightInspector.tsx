import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Plus,
  Trash2,
  Copy,
  Check,
  Terminal,
  Radio,
  Activity,
  MonitorPlay,
  Upload,
  CheckCircle2,
  AlertTriangle,
  Cpu,
} from 'lucide-react';
import { IsometricNodeIcon, SixDotGrip } from './IsometricIcons.tsx';
import {
  drawBitmapWithOpenCv,
  processFrameWithOpenCv,
  type OpenCvOperation,
} from '../lib/opencvProcessor.ts';
import { subscribeLiveFrames, type DecodedLiveFrame } from '../lib/liveFrameBus.ts';
import { resolveSinkUpstreamEffects } from '../lib/pipelineGraph.ts';
import type {
  NodeRuntimeStatus,
  PipelineEdge,
  PipelineNode,
  PipelineNodeAction,
  RtspProbeResult,
  StreamIngestEvent,
  YoloModelRecord,
  YoloModelValidationResult,
} from '../types/pipeline.ts';

interface RightInspectorProps {
  pipelineId: string | null;
  node: PipelineNode | null;
  allNodes: PipelineNode[];
  edges: PipelineEdge[];
  gstLaunchCommand: string;
  latestEvent: StreamIngestEvent | null;
  nodeStatuses: Record<string, NodeRuntimeStatus>;
  yoloModels: YoloModelRecord[];
  onUpdateNode: (nodeId: string, patch: Partial<PipelineNode>) => void;
  onProbeRtsp: (rtspUrl: string) => Promise<RtspProbeResult | null>;
  onOpenSinkDebug: (nodeId: string) => void;
  onUploadYoloModel: (
    file: File,
    name: string,
    classNames: string
  ) => Promise<{
    ok: boolean;
    model?: YoloModelRecord;
    validation?: YoloModelValidationResult;
    error?: string;
  }>;
  onDeleteYoloModel: (modelId: string) => Promise<void>;
  className?: string;
}

export function RightInspector({
  pipelineId,
  node,
  allNodes,
  edges,
  gstLaunchCommand,
  latestEvent,
  nodeStatuses,
  yoloModels,
  onUpdateNode,
  onProbeRtsp,
  onOpenSinkDebug,
  onUploadYoloModel,
  onDeleteYoloModel,
  className = '',
}: RightInspectorProps) {
  const [title, setTitle] = useState('');
  const [subtitle, setSubtitle] = useState('');
  const [instructions, setInstructions] = useState('');
  const [rtspUrlInput, setRtspUrlInput] = useState('');
  const [sinkUrlInput, setSinkUrlInput] = useState('');
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [newActionTitle, setNewActionTitle] = useState('');
  const [addingAction, setAddingAction] = useState(false);
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<RtspProbeResult | null>(null);

  // Custom YOLO ONNX model upload state
  const onnxFileInputRef = useRef<HTMLInputElement | null>(null);
  const [showUploadForm, setShowUploadForm] = useState(false);
  const [uploadName, setUploadName] = useState('');
  const [uploadClasses, setUploadClasses] = useState('');
  const [selectedOnnxFile, setSelectedOnnxFile] = useState<File | null>(null);
  const [uploadingModel, setUploadingModel] = useState(false);
  const [uploadFeedback, setUploadFeedback] = useState<{
    ok: boolean;
    message: string;
    validation?: YoloModelValidationResult;
  } | null>(null);

  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const latestLiveRef = useRef<DecodedLiveFrame | null>(null);
  const lastInspectorHudRef = useRef<number>(0);
  const [hasBinaryLive, setHasBinaryLive] = useState(false);
  const [liveDetectionsCount, setLiveDetectionsCount] = useState(0);
  const [liveStreamMeta, setLiveStreamMeta] = useState<{ streamKey: string; codec: string } | null>(null);
  const [cvStats, setCvStats] = useState<{ processingMs: number; edgeDensity: number } | null>(null);

  useEffect(() => {
    if (!node) return;
    setTitle(node.title);
    setSubtitle(node.subtitle);
    setInstructions(node.instructions);
    setRtspUrlInput(
      String(
        node.config?.rtspUrl ||
          'rtsp://9627b0bf2a7b.entrypoint.cloud.wowza.com:1935/app-p5260J38/66abe4b9_stream1'
      )
    );
    setSinkUrlInput(String(node.config?.sinkUrl || 'rtsp://10.20.1.100:8554/live/annotated'));
    setAddingAction(false);
    setProbeResult(null);
  }, [node?.id, node?.title, node?.subtitle, node?.instructions, node?.config]);

  const sinkEffects = useMemo(
    () =>
      node && node.category === 'sinks'
        ? resolveSinkUpstreamEffects(node.id, allNodes, edges)
        : null,
    [node, allNodes, edges]
  );

  // High-FPS binary GStreamer frame rendering for OpenCV, YOLO, AND connected Sink nodes
  useEffect(() => {
    if (!pipelineId || !node) return;
    const isVisualStage =
      node.kind === 'opencv-filter' ||
      node.kind === 'yolo-inference' ||
      node.category === 'sinks';
    if (!isVisualStage) return;

    let rafId = 0;
    let dirty = false;

    const paint = () => {
      rafId = 0;
      if (!dirty) return;
      dirty = false;
      const frame = latestLiveRef.current;
      const canvas = previewCanvasRef.current;
      if (!frame || !canvas) return;

      let op: OpenCvOperation = 'yolo-osd';
      let kernel = 5;
      let filteredDetections = frame.meta.detections;

      if (node.kind === 'opencv-filter') {
        op = (node.config?.operation as OpenCvOperation) || 'canny';
        kernel = Number(node.config?.kernelSize ?? 5);
        filteredDetections = [];
      } else if (node.kind === 'yolo-inference') {
        const thresh = Number(node.config?.confidenceThreshold ?? 0.45);
        filteredDetections = frame.meta.detections.filter((d) => d.confidence >= thresh);
      } else if (node.category === 'sinks' && sinkEffects) {
        op = sinkEffects.opencvOperation;
        kernel = sinkEffects.kernelSize;
        filteredDetections = sinkEffects.hasYolo
          ? frame.meta.detections.filter((d) => d.confidence >= sinkEffects.yoloThreshold)
          : [];
      }

      const res = drawBitmapWithOpenCv(canvas, frame.bitmap, op, kernel, filteredDetections);
      const now = performance.now();
      if (now - lastInspectorHudRef.current >= 300) {
        lastInspectorHudRef.current = now;
        setCvStats({ processingMs: res.processingMs, edgeDensity: res.edgeDensity });
        setLiveDetectionsCount(filteredDetections.length);
        setLiveStreamMeta({ streamKey: frame.meta.streamKey, codec: frame.meta.codec });
      }
    };

    const unsub = subscribeLiveFrames(pipelineId, (frame) => {
      latestLiveRef.current = frame;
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
  }, [
    pipelineId,
    hasBinaryLive,
    node?.id,
    node?.kind,
    node?.category,
    node?.config,
    sinkEffects,
  ]);

  // Fallback for REST-ingested base64 events when no live binary GStreamer frame is active
  useEffect(() => {
    if (hasBinaryLive || !node || !previewCanvasRef.current || !latestEvent?.framePreviewData) return;
    const isVisualStage =
      node.kind === 'opencv-filter' ||
      node.kind === 'yolo-inference' ||
      node.category === 'sinks';
    if (!isVisualStage) return;

    let op: OpenCvOperation = 'yolo-osd';
    let kernel = 5;
    let filteredDetections = latestEvent.yoloDetections;

    if (node.kind === 'opencv-filter') {
      op = (node.config?.operation as OpenCvOperation) || 'canny';
      kernel = Number(node.config?.kernelSize ?? 5);
      filteredDetections = [];
    } else if (node.kind === 'yolo-inference') {
      const thresh = Number(node.config?.confidenceThreshold ?? 0.45);
      filteredDetections = latestEvent.yoloDetections.filter((d) => d.confidence >= thresh);
    } else if (node.category === 'sinks' && sinkEffects) {
      op = sinkEffects.opencvOperation;
      kernel = sinkEffects.kernelSize;
      filteredDetections = sinkEffects.hasYolo
        ? latestEvent.yoloDetections.filter((d) => d.confidence >= sinkEffects.yoloThreshold)
        : [];
    }

    void processFrameWithOpenCv(
      previewCanvasRef.current,
      latestEvent.framePreviewData,
      op,
      kernel,
      filteredDetections
    ).then((res) => {
      setCvStats({ processingMs: res.processingMs, edgeDensity: res.edgeDensity });
    });
  }, [
    hasBinaryLive,
    node?.id,
    node?.kind,
    node?.category,
    node?.config,
    sinkEffects,
    latestEvent?.id,
    latestEvent?.framePreviewData,
    latestEvent?.yoloDetections,
  ]);

  if (!node) {
    return (
      <aside
        className={`glass-panel rounded-[18px] p-4 flex flex-col justify-between overflow-y-auto glass-scroll ${className}`}
        aria-label="Pipeline inspector"
      >
        <div className="space-y-4">
          <div className="text-[10.5px] font-medium tracking-[0.08em] text-white/60 uppercase">
            PIPELINE INSPECTOR
          </div>
          <p className="text-[13px] text-white/80 leading-relaxed">
            Select any node on the GStreamer canvas to configure RTSP endpoints, probe Wowza / edge streams, tune YOLO confidence or OpenCV.js kernels, and inspect live Sink outputs.
          </p>
        </div>

        <div className="mt-6 pt-4 border-t border-white/[0.14]">
          <div className="flex items-center justify-between mb-2">
            <span className="text-[10.5px] font-medium tracking-[0.08em] text-white/60 uppercase">
              GST-LAUNCH-1.0 OUTPUT
            </span>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard.writeText(gstLaunchCommand);
                setCopiedCmd(true);
                setTimeout(() => setCopiedCmd(false), 1600);
              }}
              className="text-[11px] text-white/75 hover:text-white flex items-center gap-1 cursor-pointer"
            >
              {copiedCmd ? <Check className="w-3 h-3 text-emerald-300" /> : <Copy className="w-3 h-3" />}
              <span>{copiedCmd ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
          <div className="rounded-[12px] bg-black/25 border border-white/[0.12] p-3 font-mono-tech text-[11px] text-white/85 break-all leading-relaxed max-h-40 overflow-y-auto glass-scroll">
            {gstLaunchCommand}
          </div>
        </div>
      </aside>
    );
  }

  const runtime = nodeStatuses[node.id];

  function commitTextFields() {
    if (!node) return;
    if (title !== node.title || subtitle !== node.subtitle || instructions !== node.instructions) {
      onUpdateNode(node.id, { title, subtitle, instructions });
    }
  }

  function updateConfig(key: string, value: unknown) {
    if (!node) return;
    const nextConfig = { ...(node.config || {}), [key]: value };
    onUpdateNode(node.id, { config: nextConfig });
  }

  async function handleProbeClick() {
    if (!node) return;
    setProbing(true);
    try {
      const trimmedUrl = rtspUrlInput.trim();
      const nextInstructions = `rtspsrc location=${trimmedUrl} latency=100 ! rtph264depay ! h264parse`;
      onUpdateNode(node.id, {
        instructions: nextInstructions,
        config: { ...(node.config || {}), rtspUrl: trimmedUrl },
      });
      const res = await onProbeRtsp(trimmedUrl);
      setProbeResult(res);
      if (res && res.describeStatus === 200) {
        onUpdateNode(node.id, {
          subtitle: `${res.codec} · ${res.width}x${res.height} @ ${res.fps || 30}fps`,
          instructions: nextInstructions,
          config: { ...(node.config || {}), rtspUrl: trimmedUrl },
        });
      }
    } finally {
      setProbing(false);
    }
  }

  function handleAddAction(e: React.FormEvent) {
    e.preventDefault();
    if (!node || !newActionTitle.trim()) return;
    const nextAction: PipelineNodeAction = {
      id: `act-${Date.now()}`,
      title: newActionTitle.trim(),
      detail: 'Configured GStreamer branch / sink handler.',
    };
    onUpdateNode(node.id, { actions: [...(node.actions || []), nextAction] });
    setNewActionTitle('');
    setAddingAction(false);
  }

  function handleDeleteAction(actionId: string) {
    if (!node) return;
    onUpdateNode(node.id, {
      actions: (node.actions || []).filter((a) => a.id !== actionId),
    });
  }

  const isSinkNode = node.category === 'sinks';

  return (
    <aside
      className={`glass-panel rounded-[18px] p-4 flex flex-col overflow-y-auto glass-scroll ${className}`}
      aria-label="Node inspector"
    >
      {/* Top Header Row */}
      <div className="flex items-center gap-2.5 pb-3.5 mb-3.5 border-b border-white/[0.12]">
        <IsometricNodeIcon kind={node.kind} className="w-7 h-7 shrink-0" />
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-medium text-white truncate">{node.title}</h2>
          {runtime && (
            <div className="text-[11px] font-mono-tech text-[#9ad8ff] truncate">
              {runtime.detail}
            </div>
          )}
        </div>
      </div>

      {/* SINK NODE: Real Live Sink Output Panel Right at Top */}
      {isSinkNode && (
        <div className="mb-4 rounded-[14px] bg-black/25 border border-white/[0.16] p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10.5px] font-semibold tracking-[0.08em] text-[#8fd4ff] uppercase flex items-center gap-1.5">
              <Radio className="w-3.5 h-3.5" />
              <span>LIVE SINK OUTPUT</span>
            </span>
            <button
              type="button"
              onClick={() => onOpenSinkDebug(node.id)}
              className="rounded-[8px] bg-white/[0.13] hover:bg-white/[0.22] border border-white/[0.16] px-2 py-1 text-[10.5px] font-medium text-white flex items-center gap-1 cursor-pointer"
            >
              <MonitorPlay className="w-3 h-3 text-[#8fd4ff]" />
              <span>Preview Window</span>
            </button>
          </div>

          {hasBinaryLive || latestEvent?.framePreviewData ? (
            <>
              <canvas
                ref={previewCanvasRef}
                width={320}
                height={180}
                className="w-full rounded-[10px] border border-white/20 bg-slate-950"
              />
              <div className="grid grid-cols-2 gap-2 text-[11px] font-mono-tech text-white/80">
                <div className="rounded-[8px] bg-white/[0.08] px-2.5 py-1.5">
                  <div className="text-white/55 text-[10px]">SOURCE STREAM</div>
                  <div className="truncate text-white">
                    {liveStreamMeta?.streamKey || latestEvent?.streamKey || 'gstreamer'}
                  </div>
                </div>
                <div className="rounded-[8px] bg-white/[0.08] px-2.5 py-1.5">
                  <div className="text-white/55 text-[10px]">
                    {sinkEffects?.hasOpencv || sinkEffects?.hasYolo ? 'CV / YOLO' : 'DECODE MODE'}
                  </div>
                  <div className="truncate text-[#9ce0ff]">
                    {sinkEffects?.hasOpencv || sinkEffects?.hasYolo
                      ? `${sinkEffects.hasYolo ? `${hasBinaryLive ? liveDetectionsCount : latestEvent?.yoloDetections.length ?? 0} obj` : 'No YOLO'} · ${cvStats?.processingMs ?? 0}ms`
                      : `Passthrough (${liveStreamMeta?.codec || latestEvent?.codec || 'H.264'})`}
                  </div>
                </div>
              </div>
            </>
          ) : (
            <div className="rounded-[10px] border border-dashed border-white/20 p-3 space-y-1.5 text-[11.5px] text-white/70">
              <div className="flex items-center gap-1.5 text-white font-medium">
                <Activity className="w-3.5 h-3.5 text-[#7ec9ff]" />
                <span>{runtime?.summary || 'Pipeline Sink Standby'}</span>
              </div>
              <p className="leading-snug text-white/65">
                {runtime?.detail ||
                  'Click Start on the top bar to probe RTSP/FFmpeg flow, or ingest frames via /api/ingest/stream to view live processed video at this Sink.'}
              </p>
            </div>
          )}

          <div className="space-y-1 pt-1 border-t border-white/[0.1]">
            <div className="text-[10px] font-medium tracking-[0.07em] text-white/55 uppercase">
              ACTIVE FLOW STAGES ({allNodes.length} NODES · {edges.length} LINKS)
            </div>
            <div className="space-y-1 max-h-28 overflow-y-auto glass-scroll">
              {allNodes.map((n) => {
                const st = nodeStatuses[n.id];
                return (
                  <div
                    key={n.id}
                    className="flex items-center justify-between gap-2 text-[11px] font-mono-tech py-0.5"
                  >
                    <span className="text-white/85 truncate">{n.title}</span>
                    <span
                      className={
                        st?.state === 'streaming'
                          ? 'text-emerald-300 shrink-0'
                          : st?.state === 'warning'
                          ? 'text-amber-300 shrink-0'
                          : st?.state === 'error'
                          ? 'text-rose-300 shrink-0'
                          : 'text-white/55 shrink-0'
                      }
                    >
                      {st?.state === 'warning' && n.kind === 'rtsp-source'
                        ? 'SETUP 403'
                        : st?.state === 'idle'
                        ? 'standby'
                        : st?.state || (latestEvent ? 'linked' : 'standby')}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* NODE DETAILS Section */}
      <div className="space-y-3 mb-5">
        <div className="text-[10.5px] font-medium tracking-[0.08em] text-white/60 uppercase">
          NODE DETAILS
        </div>

        <div>
          <label className="block text-[12px] text-white/80 mb-1.5">Title</label>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={commitTextFields}
            className="w-full rounded-[10px] bg-white/[0.13] border border-white/[0.16] px-3 py-1.5 text-[13px] text-white focus:outline-none focus:border-[#67c3ff]"
          />
        </div>

        <div>
          <label className="block text-[12px] text-white/80 mb-1.5">Subtitle / Caps Summary</label>
          <input
            type="text"
            value={subtitle}
            onChange={(e) => setSubtitle(e.target.value)}
            onBlur={commitTextFields}
            className="w-full rounded-[10px] bg-white/[0.13] border border-white/[0.16] px-3 py-1.5 text-[12.5px] text-white/95 focus:outline-none focus:border-[#67c3ff]"
          />
        </div>

        <div>
          <label className="block text-[12px] text-white/80 mb-1.5">Instructions</label>
          <textarea
            rows={3}
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            onBlur={commitTextFields}
            className="w-full rounded-[12px] bg-white/[0.13] border border-white/[0.16] px-3 py-2 text-[12px] leading-relaxed text-white/95 focus:outline-none focus:border-[#67c3ff] resize-none glass-scroll"
          />
        </div>

        {node.kind === 'rtsp-source' && (
          <div className="space-y-2 pt-1">
            <label className="block text-[11.5px] text-white/75">Primary RTSP URI</label>
            <input
              type="text"
              value={rtspUrlInput}
              onChange={(e) => setRtspUrlInput(e.target.value)}
              onBlur={() => {
                updateConfig('rtspUrl', rtspUrlInput);
                onUpdateNode(node.id, {
                  instructions: `rtspsrc location=${rtspUrlInput} latency=100 ! rtph264depay ! h264parse`,
                });
              }}
              className="w-full rounded-[10px] bg-white/[0.12] border border-white/[0.15] px-2.5 py-1.5 text-[11.5px] font-mono-tech text-white focus:outline-none focus:border-[#67c3ff]"
            />
            <button
              type="button"
              disabled={probing}
              onClick={() => void handleProbeClick()}
              className="w-full rounded-[10px] bg-[#60b0fb] hover:bg-[#4da3f5] text-slate-950 font-semibold text-[12px] py-1.5 px-3 cursor-pointer transition-colors"
            >
              {probing ? 'Probing RTSP Handshake...' : 'Probe RTSP Stream'}
            </button>
            {probeResult && (
              <div className="rounded-[10px] bg-black/30 border border-white/[0.15] p-2.5 text-[11px] font-mono-tech space-y-1">
                <div className="flex justify-between text-white">
                  <span>OPTIONS / DESCRIBE</span>
                  <span>
                    {probeResult.optionsStatus ?? '-'} / {probeResult.describeStatus ?? '-'}
                  </span>
                </div>
                <div className="flex justify-between text-white/85">
                  <span>SETUP</span>
                  <span
                    className={
                      probeResult.setupStatus === 200
                        ? 'text-emerald-300'
                        : probeResult.reachable
                        ? 'text-amber-300'
                        : 'text-rose-300'
                    }
                  >
                    {probeResult.setupStatus ?? (probeResult.reachable ? 'ERR' : 'TIMEOUT')}
                  </span>
                </div>
                <div className="flex justify-between text-white/80">
                  <span>Video Caps</span>
                  <span>
                    {probeResult.width > 0
                      ? `${probeResult.codec} ${probeResult.width}x${probeResult.height} @${probeResult.fps}fps`
                      : probeResult.reachable
                      ? probeResult.codec
                      : 'Unavailable'}
                  </span>
                </div>
                <div className="text-white/60 truncate">{probeResult.serverHeader || probeResult.error}</div>
              </div>
            )}
          </div>
        )}

        {node.kind === 'rtsp-sink' && (
          <div className="space-y-2 pt-1">
            <label className="block text-[11.5px] text-white/75">Target RTSP Sink URI</label>
            <input
              type="text"
              value={sinkUrlInput}
              onChange={(e) => setSinkUrlInput(e.target.value)}
              onBlur={() => updateConfig('sinkUrl', sinkUrlInput)}
              className="w-full rounded-[10px] bg-white/[0.12] border border-white/[0.15] px-2.5 py-1.5 text-[11.5px] font-mono-tech text-white focus:outline-none focus:border-[#67c3ff]"
            />
          </div>
        )}

        {node.kind === 'yolo-inference' && (() => {
          const thresh = Number(node.config?.confidenceThreshold ?? 0.45);
          const configuredId = node.config?.modelId ? String(node.config.modelId) : '';
          const activeModel =
            yoloModels.find((m) => m.id === configuredId) ||
            yoloModels.find((m) => m.isDefault) ||
            yoloModels[0] ||
            null;
          const liveDetections = (latestEvent?.yoloDetections || []).filter(
            (d) => d.confidence >= thresh
          );
          const yoloMs = latestEvent?.opencvMetrics?.yoloInferenceMs;

          async function handleSubmitUpload(e: React.FormEvent) {
            e.preventDefault();
            if (!node || !selectedOnnxFile) return;
            setUploadingModel(true);
            setUploadFeedback(null);
            try {
              const res = await onUploadYoloModel(selectedOnnxFile, uploadName, uploadClasses);
              if (res.ok && res.model) {
                setUploadFeedback({
                  ok: true,
                  message: `Model "${res.model.name}" tervalidasi & aktif (${res.model.architecture}).`,
                  validation: res.validation,
                });
                onUpdateNode(node.id, {
                  subtitle: `${res.model.name} · ≥${thresh.toFixed(2)}`,
                  instructions: `nvinfer config-file-path=${res.model.fileName} threshold=${thresh.toFixed(2)} ! nvdsosd`,
                  config: {
                    ...(node.config || {}),
                    modelId: res.model.id,
                    model: res.model.name,
                  },
                });
                setSelectedOnnxFile(null);
                setUploadName('');
                setUploadClasses('');
                if (onnxFileInputRef.current) onnxFileInputRef.current.value = '';
              } else {
                setUploadFeedback({
                  ok: false,
                  message: res.error || 'Validasi struktur ONNX gagal.',
                  validation: res.validation,
                });
              }
            } finally {
              setUploadingModel(false);
            }
          }

          return (
            <div className="space-y-2.5 pt-1">
              {/* Engine & Model Selector */}
              <div className="rounded-[12px] bg-black/25 border border-white/[0.14] p-2.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10.5px] font-semibold tracking-[0.07em] text-[#8fd4ff] uppercase flex items-center gap-1.5">
                    <Cpu className="w-3.5 h-3.5" />
                    <span>ONNX Runtime Model</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setShowUploadForm((v) => !v);
                      setUploadFeedback(null);
                    }}
                    className="rounded-[7px] bg-white/[0.12] hover:bg-white/[0.2] border border-white/[0.15] px-2 py-0.5 text-[10.5px] text-white flex items-center gap-1 cursor-pointer"
                  >
                    <Upload className="w-3 h-3 text-[#8fd4ff]" />
                    <span>{showUploadForm ? 'Tutup' : 'Upload .onnx'}</span>
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <select
                    value={activeModel?.id || ''}
                    onChange={(e) => {
                      const picked = yoloModels.find((m) => m.id === e.target.value);
                      if (!picked) return;
                      onUpdateNode(node.id, {
                        subtitle: `${picked.name} · ≥${thresh.toFixed(2)}`,
                        instructions: `nvinfer config-file-path=${picked.fileName} threshold=${thresh.toFixed(2)} ! nvdsosd`,
                        config: {
                          ...(node.config || {}),
                          modelId: picked.id,
                          model: picked.name,
                        },
                      });
                    }}
                    className="flex-1 min-w-0 rounded-[9px] bg-slate-900/80 border border-white/[0.16] px-2.5 py-1.5 text-[11.5px] text-white focus:outline-none focus:border-[#67c3ff]"
                  >
                    {yoloModels.length === 0 && (
                      <option value="">YOLOv8n Default (COCO 80)</option>
                    )}
                    {yoloModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.isDefault ? `${m.name} [Default]` : `${m.name} (${m.numClasses} cls)`}
                      </option>
                    ))}
                  </select>
                  {activeModel && !activeModel.isDefault && (
                    <button
                      type="button"
                      title="Delete custom model"
                      onClick={() => {
                        const def = yoloModels.find((m) => m.isDefault);
                        void onDeleteYoloModel(activeModel.id).then(() => {
                          if (def) {
                            onUpdateNode(node.id, {
                              config: { ...(node.config || {}), modelId: def.id, model: def.name },
                            });
                          }
                        });
                      }}
                      className="p-1.5 rounded-[9px] bg-white/[0.1] hover:bg-rose-500/30 text-white/75 hover:text-rose-200 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {activeModel && (
                  <div className="rounded-[9px] bg-white/[0.06] border border-white/[0.1] p-2 text-[10.5px] font-mono-tech space-y-0.5 text-white/80">
                    <div className="text-[#9ce0ff] font-medium truncate">{activeModel.architecture}</div>
                    <div className="truncate">
                      IN: {activeModel.inputName} [{activeModel.inputShape.join('×')}]
                    </div>
                    <div className="truncate">
                      OUT: {activeModel.outputName} [{activeModel.outputShape.join('×')}] ({activeModel.outputLayout})
                    </div>
                  </div>
                )}

                {/* Custom ONNX Model Upload Form */}
                {showUploadForm && (
                  <form onSubmit={handleSubmitUpload} className="pt-2 border-t border-white/[0.12] space-y-2">
                    <input
                      ref={onnxFileInputRef}
                      type="file"
                      accept=".onnx"
                      onChange={(e) => setSelectedOnnxFile(e.target.files?.[0] || null)}
                      className="w-full text-[11px] text-white/80 file:mr-2 file:py-1 file:px-2.5 file:rounded-[7px] file:border-0 file:text-[11px] file:font-semibold file:bg-[#60b0fb] file:text-slate-950 hover:file:bg-[#4da3f5] cursor-pointer"
                    />
                    <input
                      type="text"
                      value={uploadName}
                      onChange={(e) => setUploadName(e.target.value)}
                      placeholder="Nama model (opsional, mis. Helmet YOLOv8)"
                      className="w-full rounded-[8px] bg-white/[0.1] border border-white/[0.14] px-2.5 py-1.5 text-[11.5px] text-white placeholder:text-white/45 focus:outline-none focus:border-[#67c3ff]"
                    />
                    <input
                      type="text"
                      value={uploadClasses}
                      onChange={(e) => setUploadClasses(e.target.value)}
                      placeholder="Class labels (opsional, pisah koma: person, helmet)"
                      className="w-full rounded-[8px] bg-white/[0.1] border border-white/[0.14] px-2.5 py-1.5 text-[11.5px] text-white placeholder:text-white/45 focus:outline-none focus:border-[#67c3ff]"
                    />
                    <button
                      type="submit"
                      disabled={!selectedOnnxFile || uploadingModel}
                      className="w-full rounded-[9px] bg-[#60b0fb] hover:bg-[#4da3f5] disabled:opacity-45 text-slate-950 font-semibold text-[11.5px] py-1.5 cursor-pointer transition-colors"
                    >
                      {uploadingModel ? 'Memvalidasi Struktur Input/Output...' : 'Validasi & Upload Model ONNX'}
                    </button>
                  </form>
                )}

                {uploadFeedback && (
                  <div
                    className={`rounded-[9px] p-2 text-[11px] space-y-1 border ${
                      uploadFeedback.ok
                        ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-100'
                        : 'bg-rose-500/15 border-rose-400/40 text-rose-100'
                    }`}
                  >
                    <div className="flex items-start gap-1.5 font-medium">
                      {uploadFeedback.ok ? (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5 text-emerald-300" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-300" />
                      )}
                      <span>{uploadFeedback.message}</span>
                    </div>
                    {uploadFeedback.validation && !uploadFeedback.ok && uploadFeedback.validation.errors.length > 1 && (
                      <ul className="list-disc pl-4 space-y-0.5 text-[10.5px] text-rose-200/90">
                        {uploadFeedback.validation.errors.slice(1).map((err, i) => (
                          <li key={i}>{err}</li>
                        ))}
                      </ul>
                    )}
                    {uploadFeedback.validation?.inputShape && (
                      <div className="font-mono-tech text-[10px] opacity-85">
                        Detected IN [{uploadFeedback.validation.inputShape.join('×')}]
                        {uploadFeedback.validation.outputShape
                          ? ` → OUT [${uploadFeedback.validation.outputShape.join('×')}]`
                          : ''}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Confidence Threshold */}
              <div className="flex items-center justify-between text-[11.5px] text-white/80">
                <span>Confidence Threshold</span>
                <span className="font-mono-tech tabular-nums">{thresh.toFixed(2)}</span>
              </div>
              <input
                type="range"
                min={0.2}
                max={0.95}
                step={0.01}
                value={thresh}
                onChange={(e) => updateConfig('confidenceThreshold', Number(e.target.value))}
                className="w-full accent-[#67c3ff] cursor-pointer"
              />

              {/* Live Detection Readout */}
              <div className="rounded-[10px] bg-black/20 border border-white/[0.12] p-2 space-y-1">
                <div className="flex items-center justify-between text-[10.5px] font-mono-tech text-white/70">
                  <span>LIVE DETECTIONS ({liveDetections.length})</span>
                  {yoloMs !== undefined && yoloMs > 0 && (
                    <span className="text-[#8ed4ff]">ONNX {yoloMs} ms</span>
                  )}
                </div>
                {liveDetections.length > 0 ? (
                  <div className="flex flex-wrap gap-1 max-h-16 overflow-y-auto glass-scroll">
                    {liveDetections.slice(0, 8).map((d, i) => (
                      <span
                        key={`${d.label}-${i}`}
                        className="rounded-[6px] bg-[#67c3ff]/20 border border-[#67c3ff]/40 px-1.5 py-0.5 text-[10px] font-mono-tech text-white"
                      >
                        {d.label} {(d.confidence * 100).toFixed(0)}%
                      </span>
                    ))}
                  </div>
                ) : (
                  <div className="text-[10.5px] text-white/55">
                    {latestEvent ? 'Belum ada objek di atas threshold pada frame terbaru.' : 'Menunggu frame live...'}
                  </div>
                )}
              </div>
            </div>
          );
        })()}

        {node.kind === 'opencv-filter' && (
          <div className="space-y-2 pt-1">
            <label className="block text-[11.5px] text-white/75">OpenCV.js Kernel Mode</label>
            <div className="grid grid-cols-2 gap-1.5">
              {(['canny', 'sobel', 'gaussian', 'threshold'] as OpenCvOperation[]).map((op) => (
                <button
                  key={op}
                  type="button"
                  onClick={() => updateConfig('operation', op)}
                  className={`py-1.5 px-2 rounded-[8px] text-[11.5px] capitalize transition-colors cursor-pointer ${
                    (node.config?.operation || 'canny') === op
                      ? 'bg-[#67c3ff]/35 border border-[#67c3ff] text-white font-medium'
                      : 'bg-white/[0.10] border border-white/[0.14] text-white/75 hover:text-white'
                  }`}
                >
                  {op}
                </button>
              ))}
            </div>
          </div>
        )}

        {(node.kind === 'opencv-filter' || node.kind === 'yolo-inference') && (
          <div className="rounded-[12px] bg-black/25 border border-white/[0.14] p-2.5 space-y-2">
            <div className="flex items-center justify-between text-[11px] text-white/75">
              <span>Live Frame Processor</span>
              {cvStats && (
                <span className="font-mono-tech text-[#8ed4ff]">
                  {cvStats.processingMs} ms
                </span>
              )}
            </div>
            {hasBinaryLive || latestEvent?.framePreviewData ? (
              <canvas
                ref={previewCanvasRef}
                width={260}
                height={146}
                className="w-full rounded-[8px] border border-white/15 bg-slate-950"
              />
            ) : (
              <div className="h-[88px] rounded-[8px] border border-dashed border-white/20 flex items-center justify-center text-center px-3 text-[11px] text-white/55">
                Awaiting live frames from RTSP / FFmpeg runner or /api/ingest/stream
              </div>
            )}
          </div>
        )}
      </div>

      {/* NODE ACTIONS Section */}
      <div className="space-y-2.5 mb-4">
        <div className="text-[10.5px] font-medium tracking-[0.08em] text-white/60 uppercase">
          NODE ACTIONS
        </div>

        {(node.actions || []).map((action) => (
          <div
            key={action.id}
            className="rounded-[12px] bg-white/[0.11] border border-white/[0.15] p-3 space-y-1.5 group"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <SixDotGrip className="w-3.5 h-2 text-white/45 shrink-0" />
                <span className="text-[12.5px] font-medium text-white truncate">
                  + {action.title}
                </span>
              </div>
              <button
                type="button"
                aria-label="Remove node action"
                onClick={() => handleDeleteAction(action.id)}
                className="opacity-0 group-hover:opacity-100 text-white/50 hover:text-rose-300 transition-opacity cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
            <p className="text-[11.5px] text-white/70 leading-snug">{action.detail}</p>
          </div>
        ))}

        {addingAction ? (
          <form onSubmit={handleAddAction} className="space-y-2">
            <input
              type="text"
              autoFocus
              value={newActionTitle}
              onChange={(e) => setNewActionTitle(e.target.value)}
              placeholder="e.g. Add RTSP edge sink"
              className="w-full rounded-[10px] bg-white/[0.14] border border-white/[0.2] px-3 py-1.5 text-[12px] text-white placeholder:text-white/45 focus:outline-none focus:border-[#67c3ff]"
            />
            <div className="flex gap-2">
              <button
                type="submit"
                className="flex-1 rounded-[8px] bg-[#60b0fb] text-slate-950 font-semibold text-[11.5px] py-1.5 cursor-pointer"
              >
                Save
              </button>
              <button
                type="button"
                onClick={() => setAddingAction(false)}
                className="rounded-[8px] bg-white/[0.12] text-white/85 text-[11.5px] px-3 py-1.5 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => setAddingAction(true)}
            className="flex items-center gap-1.5 text-[12.5px] font-medium text-white/85 hover:text-white py-1 px-1 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Add action</span>
          </button>
        )}
      </div>

      {/* NODE OUTPUT / GST-LAUNCH */}
      <div className="mt-auto pt-3 border-t border-white/[0.12]">
        <div className="flex items-center justify-between mb-1.5">
          <span className="text-[10.5px] font-medium tracking-[0.08em] text-white/60 uppercase flex items-center gap-1.5">
            <Terminal className="w-3 h-3" />
            <span>NODE OUTPUT</span>
          </span>
          <button
            type="button"
            onClick={() => {
              navigator.clipboard.writeText(gstLaunchCommand);
              setCopiedCmd(true);
              setTimeout(() => setCopiedCmd(false), 1500);
            }}
            className="text-[11px] text-white/70 hover:text-white flex items-center gap-1 cursor-pointer"
          >
            {copiedCmd ? <Check className="w-3 h-3 text-emerald-300" /> : <Copy className="w-3 h-3" />}
            <span>{copiedCmd ? 'Copied' : 'gst-launch'}</span>
          </button>
        </div>
        <div className="rounded-[10px] bg-black/25 border border-white/[0.12] p-2.5 font-mono-tech text-[10.5px] text-white/80 break-all max-h-24 overflow-y-auto glass-scroll">
          {gstLaunchCommand}
        </div>
      </div>
    </aside>
  );
}
