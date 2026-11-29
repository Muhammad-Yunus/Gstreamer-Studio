import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import {
  Globe,
  GitBranch,
  Cpu,
  Bot,
  ChevronDown,
  Plus,
  LogOut,
  PanelLeft,
  SlidersHorizontal,
  Play,
  Square,
  X,
} from 'lucide-react';
import { StudioLogoEmblem } from './components/IsometricIcons.tsx';
import { AuthScreen } from './components/AuthScreen.tsx';
import { LeftPalette } from './components/LeftPalette.tsx';
import { PipelineCanvas } from './components/PipelineCanvas.tsx';
import { RightInspector } from './components/RightInspector.tsx';
import { VisionMonitorView } from './components/VisionMonitorView.tsx';
import { IngestApiView } from './components/IngestApiView.tsx';
import { TopologyMatrixView } from './components/TopologyMatrixView.tsx';
import { SinkDebugWindow } from './components/SinkDebugWindow.tsx';
import { AiPipelineChat } from './components/AiPipelineChat.tsx';
import {
  clearLiveFrames,
  publishLiveBinaryFrame,
  type LiveBinaryFramePacket,
} from './lib/liveFrameBus.ts';
import type {
  ApiKeyRecord,
  NodePaletteTemplate,
  NodeRuntimeStatus,
  Pipeline,
  PipelineEdge,
  PipelineNode,
  RtspProbeResult,
  SinkDebugFrame,
  StreamIngestEvent,
  User,
  YoloDetection,
  YoloModelRecord,
  YoloModelValidationResult,
} from './types/pipeline.ts';

type RailSection = 'studio' | 'topology' | 'vision' | 'ingest-api';

function buildClientGstSummary(nodes: PipelineNode[], edges: PipelineEdge[]): string {
  if (nodes.length === 0) return 'gst-launch-1.0';
  const parts = nodes.map((n) => n.instructions || n.kind).filter(Boolean);
  if (edges.length > 0 && parts.length > 1) {
    return `gst-launch-1.0 -e ${parts.join(' ! ')}`;
  }
  return `gst-launch-1.0 -e ${parts.join(' ')}`;
}

export default function App() {
  const [authChecked, setAuthChecked] = useState(false);
  const [hasExistingUsers, setHasExistingUsers] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const tokenRef = useRef<string | null>(null);

  const [activeSection, setActiveSection] = useState<RailSection>('studio');
  const [pipelines, setPipelines] = useState<Pipeline[]>([]);
  const [activePipelineId, setActivePipelineId] = useState<string | null>(null);
  const [nodes, setNodes] = useState<PipelineNode[]>([]);
  const [edges, setEdges] = useState<PipelineEdge[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [gstLaunchCommand, setGstLaunchCommand] = useState('gst-launch-1.0');
  const [events, setEvents] = useState<StreamIngestEvent[]>([]);
  const [nodeStatuses, setNodeStatuses] = useState<Record<string, NodeRuntimeStatus>>({});
  const [apiKeys, setApiKeys] = useState<ApiKeyRecord[]>([]);
  const [yoloModels, setYoloModels] = useState<YoloModelRecord[]>([]);
  const [socketConnected, setSocketConnected] = useState(false);

  // Dropdown & Responsive Drawer States
  const [pipelineMenuOpen, setPipelineMenuOpen] = useState(false);
  const [newPipelineName, setNewPipelineName] = useState('');
  const [mobilePaletteOpen, setMobilePaletteOpen] = useState(false);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);
  const [debugSinkNodeId, setDebugSinkNodeId] = useState<string | null>(null);
  const [debugFrame, setDebugFrame] = useState<SinkDebugFrame | null>(null);
  const [debugFeedActive, setDebugFeedActive] = useState(false);

  const socketRef = useRef<Socket | null>(null);

  const authFetch = useCallback(async (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers || {});
    headers.set('X-Requested-With', 'GstremerStudio');
    if (tokenRef.current) {
      headers.set('Authorization', `Bearer ${tokenRef.current}`);
    }
    if (init.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    return fetch(url, { ...init, headers });
  }, []);

  // Check initial session / bootstrap status
  useEffect(() => {
    let active = true;
    async function init() {
      try {
        const meRes = await fetch('/api/auth/me');
        if (meRes.ok) {
          const data = await meRes.json();
          if (active && data.user) {
            tokenRef.current = data.token;
            setUser(data.user);
            setAuthChecked(true);
            return;
          }
        }
        const statusRes = await fetch('/api/auth/bootstrap-status');
        if (statusRes.ok) {
          const s = await statusRes.json();
          if (active) setHasExistingUsers(Boolean(s.hasUsers));
        }
      } finally {
        if (active) setAuthChecked(true);
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, []);

  const loadPipelineDetail = useCallback(
    async (pipelineId: string) => {
      const res = await authFetch(`/api/pipelines/${pipelineId}`);
      if (!res.ok) return;
      const data = await res.json();
      setNodes(data.nodes || []);
      setEdges(data.edges || []);
      setGstLaunchCommand(data.gstLaunchCommand || 'gst-launch-1.0');
      if (Array.isArray(data.events)) {
        setEvents(data.events);
      }
      // Pre-select the Sink node or Multi-Stream Tee so user sees live output immediately
      const sinkOrTee =
        (data.nodes || []).find((n: PipelineNode) => n.kind === 'tee-splitter') ||
        (data.nodes || []).find((n: PipelineNode) => n.category === 'sinks');
      setSelectedNodeId(sinkOrTee?.id || data.nodes?.[0]?.id || null);
      if (data.pipeline?.isRunning) {
        void authFetch(`/api/pipelines/${pipelineId}/execute`, { method: 'POST' });
      }
    },
    [authFetch]
  );

  // Load pipelines and API keys once logged in
  useEffect(() => {
    if (!user) return;
    let active = true;
    async function loadWorkspace() {
      const [pRes, kRes, mRes] = await Promise.all([
        authFetch('/api/pipelines'),
        authFetch('/api/api-keys'),
        authFetch('/api/yolo-models'),
      ]);
      if (!active) return;
      if (pRes.ok) {
        const pData = await pRes.json();
        const list: Pipeline[] = pData.pipelines || [];
        setPipelines(list);
        if (list.length > 0) {
          setActivePipelineId(list[0].id);
          await loadPipelineDetail(list[0].id);
        }
      }
      if (kRes.ok) {
        const kData = await kRes.json();
        setApiKeys(kData.apiKeys || []);
      }
      if (mRes.ok) {
        const mData = await mRes.json();
        setYoloModels(mData.models || []);
      }
    }
    void loadWorkspace();
    return () => {
      active = false;
    };
  }, [user, authFetch, loadPipelineDetail]);

  // Socket.IO Real-Time Connection
  useEffect(() => {
    if (!user || !tokenRef.current) return;

    const socket = io({
      path: '/socket.io',
      auth: { token: tokenRef.current },
      transports: ['websocket', 'polling'],
    });
    socketRef.current = socket;

    socket.on('connect', () => {
      setSocketConnected(true);
      if (activePipelineId) {
        socket.emit('pipeline:join', activePipelineId);
      }
    });
    socket.on('disconnect', () => setSocketConnected(false));

    socket.on('pipeline:updated', (updated: Pipeline) => {
      setPipelines((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    });

    socket.on('node:created', (node: PipelineNode) => {
      setNodes((prev) => (prev.some((n) => n.id === node.id) ? prev : [...prev, node]));
    });

    socket.on('node:updated', (updated: PipelineNode) => {
      setNodes((prev) => prev.map((n) => (n.id === updated.id ? updated : n)));
    });

    socket.on('node:deleted', ({ id }: { id: string }) => {
      setNodes((prev) => prev.filter((n) => n.id !== id));
      setEdges((prev) => prev.filter((e) => e.sourceNodeId !== id && e.targetNodeId !== id));
      setSelectedNodeId((cur) => (cur === id ? null : cur));
    });

    socket.on('edge:created', (edge: PipelineEdge) => {
      setEdges((prev) => (prev.some((e) => e.id === edge.id) ? prev : [...prev, edge]));
    });

    socket.on('edge:deleted', ({ id }: { id: string }) => {
      setEdges((prev) => prev.filter((e) => e.id !== id));
    });

    socket.on('ingest:stream', (ev: StreamIngestEvent) => {
      setEvents((prev) => {
        if (prev.some((p) => p.id === ev.id)) return prev;
        return [ev, ...prev].slice(0, 60);
      });
    });

    socket.on('ingest:cleared', () => {
      setEvents([]);
    });

    socket.on(
      'pipeline:node-statuses',
      ({ statuses }: { pipelineId: string; statuses: NodeRuntimeStatus[] }) => {
        setNodeStatuses((prev) => {
          const next = { ...prev };
          for (const st of statuses) {
            next[st.nodeId] = st;
          }
          return next;
        });
      }
    );

    socket.on('pipeline:frame', (packet: LiveBinaryFramePacket) => {
      publishLiveBinaryFrame(packet);
    });

    socket.on('pipeline:stopped', ({ pipelineId }: { pipelineId?: string } = {}) => {
      setNodeStatuses({});
      if (pipelineId) {
        clearLiveFrames(pipelineId);
      }
    });

    socket.on('sink:debug-frame', (frame: SinkDebugFrame) => {
      setDebugFrame(frame);
      setDebugFeedActive(true);
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
      setSocketConnected(false);
    };
  }, [user]);

  // Join active pipeline room whenever activePipelineId changes
  useEffect(() => {
    const sock = socketRef.current;
    if (!sock || !activePipelineId) return;
    sock.emit('pipeline:join', activePipelineId);
    return () => {
      sock.emit('pipeline:leave', activePipelineId);
    };
  }, [activePipelineId]);

  const activePipeline = useMemo(
    () => pipelines.find((p) => p.id === activePipelineId) || null,
    [pipelines, activePipelineId]
  );

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedNodeId) || null,
    [nodes, selectedNodeId]
  );

  const debugSinkNode = useMemo(
    () => nodes.find((n) => n.id === debugSinkNodeId && n.category === 'sinks') || null,
    [nodes, debugSinkNodeId]
  );

  // Handlers
  async function handleLogout() {
    if (activePipelineId && debugFeedActive) {
      void authFetch(`/api/pipelines/${activePipelineId}/debug-feed/stop`, { method: 'POST' });
    }
    await authFetch('/api/auth/logout', { method: 'POST' });
    tokenRef.current = null;
    setUser(null);
    setPipelines([]);
    setNodes([]);
    setEdges([]);
    setEvents([]);
    setDebugFrame(null);
    setDebugFeedActive(false);
    setDebugSinkNodeId(null);
  }

  const handleStartDebugFeed = useCallback(
    async (width = 864, height = 480) => {
      if (!activePipelineId) return;
      const res = await authFetch(`/api/pipelines/${activePipelineId}/debug-feed/start`, {
        method: 'POST',
        body: JSON.stringify({ width, height }),
      });
      if (res.ok) {
        setDebugFeedActive(true);
      }
    },
    [activePipelineId, authFetch]
  );

  const handleStopDebugFeed = useCallback(async () => {
    setDebugFeedActive(false);
    setDebugFrame(null);
    if (!activePipelineId) return;
    await authFetch(`/api/pipelines/${activePipelineId}/debug-feed/stop`, {
      method: 'POST',
    });
  }, [activePipelineId, authFetch]);

  async function handleCreatePipeline(e: React.FormEvent) {
    e.preventDefault();
    if (!newPipelineName.trim()) return;
    const res = await authFetch('/api/pipelines', {
      method: 'POST',
      body: JSON.stringify({ name: newPipelineName.trim(), seedDefault: true }),
    });
    if (res.ok) {
      const data = await res.json();
      setPipelines((prev) => [data.pipeline, ...prev]);
      setActivePipelineId(data.pipeline.id);
      setNodes(data.nodes || []);
      setEdges(data.edges || []);
      setGstLaunchCommand(data.gstLaunchCommand || 'gst-launch-1.0');
      setNewPipelineName('');
      setPipelineMenuOpen(false);
    }
  }

  async function handleTogglePipelineRun() {
    if (!activePipeline) return;
    const res = await authFetch(`/api/pipelines/${activePipeline.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isRunning: !activePipeline.isRunning }),
    });
    if (res.ok) {
      const { pipeline } = await res.json();
      setPipelines((prev) => prev.map((p) => (p.id === pipeline.id ? pipeline : p)));
    }
  }

  async function handleProbeRtsp(rtspUrl: string): Promise<RtspProbeResult | null> {
    const res = await authFetch('/api/rtsp/probe', {
      method: 'POST',
      body: JSON.stringify({ rtspUrl }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data.probe || null;
  }

  async function handleAddTemplate(tpl: NodePaletteTemplate, customX?: number, customY?: number) {
    if (!activePipelineId) return;
    const x = customX ?? 240 + Math.round((Math.random() - 0.5) * 90);
    const y = customY ?? 180 + (nodes.length % 5) * 85;
    const res = await authFetch(`/api/pipelines/${activePipelineId}/nodes`, {
      method: 'POST',
      body: JSON.stringify({
        kind: tpl.kind,
        category: tpl.category,
        title: tpl.defaultTitle,
        subtitle: tpl.defaultSubtitle,
        instructions: tpl.defaultInstructions,
        x,
        y,
        width: tpl.variant === 'toggle-card' ? 240 : 224,
        toggleLabel: tpl.toggleLabel ?? null,
        toggleEnabled: true,
        variant: tpl.variant,
        config: tpl.defaultConfig,
        actions: tpl.defaultActions,
      }),
    });
    if (res.ok) {
      const { node } = await res.json();
      setNodes((prev) => (prev.some((n) => n.id === node.id) ? prev : [...prev, node]));
      setSelectedNodeId(node.id);
      setMobilePaletteOpen(false);
    }
  }

  async function handleSpawnChildNode(parent: PipelineNode) {
    if (!activePipelineId) return;
    const res = await authFetch(`/api/pipelines/${activePipelineId}/nodes`, {
      method: 'POST',
      body: JSON.stringify({
        kind: parent.category === 'sources' ? 'yolo-inference' : 'rtsp-sink',
        category: parent.category === 'sources' ? 'processing' : 'sinks',
        title: parent.category === 'sources' ? 'YOLO v8 Inference' : 'RTSP Stream Sink',
        subtitle: parent.category === 'sources' ? 'YOLOv8n COCO · 0.45' : 'rtspclientsink · TCP',
        instructions:
          parent.category === 'sources'
            ? 'nvinfer config-file-path=yolov8n.onnx threshold=0.45 ! nvdsosd'
            : 'rtspclientsink location=rtsp://10.20.1.105:8554/live/out protocols=tcp',
        x: parent.x + 20,
        y: parent.y + 135,
        width: 224,
        variant: parent.category === 'sources' ? 'branch-card' : 'sink-card',
        config:
          parent.category === 'sources'
            ? { model: 'YOLOv8n Default (COCO 80)', confidenceThreshold: 0.45 }
            : {},
        actions: [],
        connectFromNodeId: parent.id,
      }),
    });
    if (res.ok) {
      const { node, edge } = await res.json();
      setNodes((prev) => (prev.some((n) => n.id === node.id) ? prev : [...prev, node]));
      if (edge) {
        setEdges((prev) => (prev.some((e) => e.id === edge.id) ? prev : [...prev, edge]));
      }
      setSelectedNodeId(node.id);
    }
  }

  function handleMoveNode(nodeId: string, x: number, y: number, commit: boolean) {
    setNodes((prev) => prev.map((n) => (n.id === nodeId ? { ...n, x, y } : n)));
    if (commit && activePipelineId) {
      void authFetch(`/api/pipelines/${activePipelineId}/nodes/${nodeId}`, {
        method: 'PATCH',
        body: JSON.stringify({ x, y }),
      });
    }
  }

  const handleEnsurePipelineRunning = useCallback(async () => {
    if (!activePipelineId) return;
    const res = await authFetch(`/api/pipelines/${activePipelineId}/execute`, {
      method: 'POST',
    });
    if (res.ok) {
      const data = await res.json();
      if (data.pipeline) {
        setPipelines((prev) => prev.map((p) => (p.id === data.pipeline.id ? data.pipeline : p)));
      }
    }
  }, [activePipelineId, authFetch]);

  async function handleUpdateNode(nodeId: string, patch: Partial<PipelineNode>) {
    if (!activePipelineId) return;
    const prevNode = nodes.find((n) => n.id === nodeId);
    const nextRtspUrl =
      patch.config && typeof patch.config.rtspUrl === 'string'
        ? patch.config.rtspUrl.trim()
        : null;
    if (nextRtspUrl && nextRtspUrl !== String(prevNode?.config?.rtspUrl || '').trim()) {
      setEvents((prev) => prev.filter((ev) => ev.sourceUrl === nextRtspUrl));
    }
    setNodes((prev) => prev.map((n) => (n.id === nodeId ? { ...n, ...patch } : n)));
    const res = await authFetch(`/api/pipelines/${activePipelineId}/nodes/${nodeId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      setGstLaunchCommand(
        buildClientGstSummary(
          nodes.map((n) => (n.id === nodeId ? { ...n, ...patch } : n)),
          edges
        )
      );
    }
  }

  async function handleDeleteNode(nodeId: string) {
    if (!activePipelineId) return;
    const res = await authFetch(`/api/pipelines/${activePipelineId}/nodes/${nodeId}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      setNodes((prev) => prev.filter((n) => n.id !== nodeId));
      setEdges((prev) => prev.filter((e) => e.sourceNodeId !== nodeId && e.targetNodeId !== nodeId));
      if (selectedNodeId === nodeId) setSelectedNodeId(null);
    }
  }

  async function handleCreateEdge(sourceNodeId: string, targetNodeId: string) {
    if (!activePipelineId) return;
    const res = await authFetch(`/api/pipelines/${activePipelineId}/edges`, {
      method: 'POST',
      body: JSON.stringify({ sourceNodeId, targetNodeId }),
    });
    if (res.ok) {
      const { edge } = await res.json();
      setEdges((prev) => (prev.some((e) => e.id === edge.id) ? prev : [...prev, edge]));
    }
  }

  async function handleDeleteEdge(edgeId: string) {
    if (!activePipelineId) return;
    const res = await authFetch(`/api/pipelines/${activePipelineId}/edges/${edgeId}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      setEdges((prev) => prev.filter((e) => e.id !== edgeId));
    }
  }

  async function handleCreateApiKey(name: string): Promise<string | null> {
    const res = await authFetch('/api/api-keys', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    setApiKeys((prev) => [data.apiKey, ...prev]);
    return data.rawKey || null;
  }

  async function handleToggleApiKey(id: string, isActive: boolean) {
    const res = await authFetch(`/api/api-keys/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isActive }),
    });
    if (res.ok) {
      const { apiKey } = await res.json();
      setApiKeys((prev) => prev.map((k) => (k.id === id ? apiKey : k)));
    }
  }

  async function handleDeleteApiKey(id: string) {
    const res = await authFetch(`/api/api-keys/${id}`, { method: 'DELETE' });
    if (res.ok) {
      setApiKeys((prev) => prev.filter((k) => k.id !== id));
    }
  }

  async function handleClearEvents() {
    const res = await authFetch('/api/ingest/events', { method: 'DELETE' });
    if (res.ok) setEvents([]);
  }

  const handleUploadYoloModel = useCallback(
    async (
      file: File,
      name: string,
      classNames: string
    ): Promise<{
      ok: boolean;
      model?: YoloModelRecord;
      validation?: YoloModelValidationResult;
      error?: string;
    }> => {
      const formData = new FormData();
      formData.append('model', file);
      if (name.trim()) formData.append('name', name.trim());
      if (classNames.trim()) formData.append('classNames', classNames.trim());

      const headers = new Headers();
      headers.set('X-Requested-With', 'GstremerStudio');
      if (tokenRef.current) {
        headers.set('Authorization', `Bearer ${tokenRef.current}`);
      }

      const res = await fetch('/api/yolo-models/upload', {
        method: 'POST',
        headers,
        body: formData,
      });
      const data = await res.json();
      if (res.ok && data.model) {
        setYoloModels((prev) => {
          const filtered = prev.filter((m) => m.id !== data.model.id);
          const defaults = filtered.filter((m) => m.isDefault);
          const customs = filtered.filter((m) => !m.isDefault);
          return [...defaults, data.model, ...customs];
        });
        return { ok: true, model: data.model, validation: data.validation };
      }
      return {
        ok: false,
        validation: data.validation,
        error: data.error || 'Upload model gagal',
      };
    },
    []
  );

  const handleDeleteYoloModel = useCallback(
    async (modelId: string) => {
      const res = await authFetch(`/api/yolo-models/${modelId}`, { method: 'DELETE' });
      if (res.ok) {
        setYoloModels((prev) => prev.filter((m) => m.id !== modelId));
      }
    },
    [authFetch]
  );

  const handleInferYoloFrame = useCallback(
    async (
      frameData: string,
      modelId: string | null,
      threshold: number
    ): Promise<{ detections: YoloDetection[]; inferenceMs: number } | null> => {
      const res = await authFetch('/api/yolo-models/infer', {
        method: 'POST',
        body: JSON.stringify({ frameData, modelId, threshold }),
      });
      if (!res.ok) return null;
      return res.json();
    },
    [authFetch]
  );

  const handleSendAiMessage = useCallback(
    async (
      message: string,
      history: Array<{ role: 'user' | 'assistant'; content: string }>
    ) => {
      if (!activePipelineId) {
        throw new Error('No active pipeline selected.');
      }
      const res = await authFetch(`/api/pipelines/${activePipelineId}/ai-chat`, {
        method: 'POST',
        body: JSON.stringify({ message, history }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'AI assistant failed');
      }
      const createdNodes: PipelineNode[] = data.createdNodes || [];
      const createdEdges: PipelineEdge[] = data.createdEdges || [];
      const removedEdgeIds = new Set<string>(data.removedEdgeIds || []);
      if (createdNodes.length > 0) {
        setNodes((prev) => {
          const existingIds = new Set(prev.map((n) => n.id));
          return [...prev, ...createdNodes.filter((n) => !existingIds.has(n.id))];
        });
        setSelectedNodeId(createdNodes[createdNodes.length - 1].id);
      }
      if (createdEdges.length > 0 || removedEdgeIds.size > 0) {
        setEdges((prev) => {
          const filtered = removedEdgeIds.size > 0 ? prev.filter((e) => !removedEdgeIds.has(e.id)) : prev;
          const existingIds = new Set(filtered.map((e) => e.id));
          return [...filtered, ...createdEdges.filter((e) => !existingIds.has(e.id))];
        });
      }
      if (data.gstLaunchCommand) {
        setGstLaunchCommand(data.gstLaunchCommand);
      }
      return {
        reply: data.reply || 'Done.',
        createdNodes,
        createdEdges,
        gstLaunchCommand: data.gstLaunchCommand,
      };
    },
    [activePipelineId, authFetch]
  );

  if (!authChecked) {
    return (
      <div className="min-h-screen w-full studio-backdrop flex items-center justify-center">
        <div className="studio-shell rounded-[18px] px-6 py-4 border border-white/20 text-[13.5px] text-white/85">
          Initializing GstremerStudio...
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <AuthScreen
        hasExistingUsers={hasExistingUsers}
        onAuthenticated={(loggedUser, token) => {
          tokenRef.current = token;
          setUser(loggedUser);
        }}
      />
    );
  }

  const railItems: Array<{ id: RailSection; label: string; icon: React.ReactNode }> = [
    { id: 'studio', label: 'Visual Pipeline Studio', icon: <Globe className="w-[18px] h-[18px]" strokeWidth={1.5} /> },
    { id: 'topology', label: 'GStreamer CLI & Matrix', icon: <GitBranch className="w-[18px] h-[18px]" strokeWidth={1.5} /> },
    { id: 'vision', label: 'YOLO & OpenCV.js Monitor', icon: <Cpu className="w-[18px] h-[18px]" strokeWidth={1.5} /> },
    { id: 'ingest-api', label: 'Ingest API & Keys', icon: <Bot className="w-[18px] h-[18px]" strokeWidth={1.5} /> },
  ];

  return (
    <div className="h-screen w-screen overflow-hidden studio-backdrop p-0 sm:p-2 md:p-3 flex flex-col">
      <div className="flex-1 studio-shell sm:rounded-[22px] border-0 sm:border border-white/[0.22] flex flex-col overflow-hidden relative">
        {/* Top Header Bar matching reference image */}
        <header className="h-[54px] px-4 md:px-5 flex items-center justify-between gap-4 shrink-0 relative z-30">
          {/* Left: Circular White Emblem + Responsive Palette Trigger */}
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setActiveSection('studio')}
              aria-label="GstremerStudio Home"
              className="cursor-pointer hover:opacity-90 transition-opacity"
            >
              <StudioLogoEmblem className="w-[34px] h-[34px]" />
            </button>
            {activeSection === 'studio' && (
              <button
                type="button"
                onClick={() => setMobilePaletteOpen(true)}
                className="md:hidden p-2 rounded-[10px] bg-white/[0.12] border border-white/[0.16] text-white/90"
                aria-label="Open pipeline nodes palette"
              >
                <PanelLeft className="w-4 h-4" />
              </button>
            )}
          </div>

          {/* Center: Breadcrumb Title + Pipeline Switcher */}
          <div className="relative flex items-center justify-center min-w-0">
            <button
              type="button"
              onClick={() => setPipelineMenuOpen((v) => !v)}
              className="flex items-center gap-1.5 text-[14px] md:text-[15px] tracking-[-0.01em] hover:opacity-90 transition-opacity cursor-pointer truncate max-w-[260px] sm:max-w-md"
            >
              <span className="text-white/65 font-normal truncate hidden sm:inline">
                {activePipeline?.folder || 'GStreamer pipeline'} /
              </span>
              <span className="text-white font-medium truncate">
                {activePipeline?.name || 'Live RTSP workflow'}
              </span>
              <ChevronDown className="w-3.5 h-3.5 text-white/80 shrink-0 mt-0.5" />
            </button>

            {pipelineMenuOpen && (
              <div className="absolute top-full mt-2 w-72 rounded-[16px] bg-slate-900/92 border border-white/20 backdrop-blur-xl shadow-2xl p-2.5 z-50">
                <div className="text-[10.5px] font-medium tracking-[0.08em] text-white/55 uppercase px-2 py-1">
                  PIPELINES
                </div>
                <div className="max-h-48 overflow-y-auto glass-scroll space-y-1 mb-2">
                  {pipelines.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        setActivePipelineId(p.id);
                        void loadPipelineDetail(p.id);
                        setPipelineMenuOpen(false);
                      }}
                      className={`w-full text-left px-2.5 py-2 rounded-[10px] text-[12.5px] flex items-center justify-between cursor-pointer ${
                        p.id === activePipelineId
                          ? 'bg-[#67c3ff]/25 text-white font-medium'
                          : 'text-white/80 hover:bg-white/10'
                      }`}
                    >
                      <span className="truncate">{p.name}</span>
                      <span className="text-[10.5px] font-mono-tech text-white/55">
                        {p.isRunning ? 'LIVE' : 'IDLE'}
                      </span>
                    </button>
                  ))}
                </div>
                <form onSubmit={handleCreatePipeline} className="pt-2 border-t border-white/15 flex gap-1.5">
                  <input
                    type="text"
                    value={newPipelineName}
                    onChange={(e) => setNewPipelineName(e.target.value)}
                    placeholder="New pipeline name..."
                    className="flex-1 rounded-[9px] bg-white/10 border border-white/15 px-2.5 py-1.5 text-[12px] text-white placeholder:text-white/45 focus:outline-none focus:border-[#67c3ff]"
                  />
                  <button
                    type="submit"
                    className="rounded-[9px] bg-[#60b0fb] text-slate-950 font-semibold px-2.5 py-1.5 text-[12px] flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </form>
              </div>
            )}
          </div>

          {/* Right: Compact Action Controls */}
          <div className="flex items-center gap-2 shrink-0">
            {/* Live Socket.IO connection indicator */}
            <div
              title={socketConnected ? 'Socket.IO real-time sync connected' : 'Socket.IO connecting'}
              className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-[10px] bg-white/[0.09] border border-white/[0.14] text-[11px] text-white/85 whitespace-nowrap"
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  socketConnected ? 'bg-emerald-400' : 'bg-amber-300'
                }`}
              />
              <span>{socketConnected ? 'WS Sync' : 'Syncing'}</span>
            </div>

            <button
              type="button"
              onClick={handleTogglePipelineRun}
              className={`rounded-[10px] px-2.5 py-1.5 text-[11.5px] font-medium flex items-center gap-1.5 border whitespace-nowrap cursor-pointer transition-colors ${
                activePipeline?.isRunning
                  ? 'bg-emerald-400/20 border-emerald-300/40 text-emerald-100'
                  : 'bg-white/[0.12] border-white/[0.18] text-white hover:bg-white/[0.2]'
              }`}
            >
              {activePipeline?.isRunning ? (
                <Square className="w-3 h-3 fill-current" />
              ) : (
                <Play className="w-3 h-3 fill-current" />
              )}
              <span className="hidden sm:inline">
                {activePipeline?.isRunning ? 'Running' : 'Start'}
              </span>
            </button>

            {activeSection === 'studio' && (
              <button
                type="button"
                onClick={() => setMobileInspectorOpen(true)}
                className="lg:hidden p-2 rounded-[10px] bg-white/[0.12] border border-white/[0.16] text-white/90"
                aria-label="Open node inspector"
              >
                <SlidersHorizontal className="w-4 h-4" />
              </button>
            )}

            <button
              type="button"
              onClick={handleLogout}
              title={`Sign out (${user.email})`}
              className="rounded-[10px] bg-white/[0.10] hover:bg-white/[0.18] border border-white/[0.15] px-2.5 py-1.5 text-[11.5px] text-white/85 flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <span className="hidden md:inline max-w-[100px] truncate">{user.name}</span>
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        </header>

        {/* Main Workspace Body */}
        <div className="flex-1 flex gap-3.5 px-3 md:px-4 pb-14 md:pb-4 overflow-hidden relative">
          {/* Far-Left Vertical Icon Rail (Desktop/Tablet) */}
          <nav
            aria-label="Studio workspace views"
            className="hidden md:flex flex-col items-center gap-2.5 pt-1.5 w-[44px] shrink-0"
          >
            {railItems.map((item) => {
              const isActive = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  title={item.label}
                  onClick={() => setActiveSection(item.id)}
                  className={`w-[40px] h-[40px] rounded-[12px] flex items-center justify-center text-white cursor-pointer transition-all ${
                    isActive ? 'rail-btn-active' : 'rail-btn text-white/85'
                  }`}
                >
                  {item.icon}
                </button>
              );
            })}
          </nav>

          {/* Active Workspace Content */}
          {activeSection === 'studio' && (
            <>
              <LeftPalette
                nodes={nodes}
                onAddTemplate={(tpl) => void handleAddTemplate(tpl)}
                onSelectNode={(id) => setSelectedNodeId(id)}
                className="hidden md:flex w-[248px] lg:w-[266px] shrink-0"
              />

              <div className="relative flex-1 h-full flex overflow-hidden">
                <PipelineCanvas
                  pipelineId={activePipelineId}
                  nodes={nodes}
                  edges={edges}
                  selectedNodeId={selectedNodeId}
                  latestEvents={events}
                  nodeStatuses={nodeStatuses}
                  onSelectNode={(id) => {
                    setSelectedNodeId(id);
                    if (id && window.innerWidth < 1024) {
                      setMobileInspectorOpen(true);
                    }
                  }}
                  onMoveNode={handleMoveNode}
                  onToggleNodeSwitch={(id, enabled) =>
                    void handleUpdateNode(id, { toggleEnabled: enabled })
                  }
                  onToggleNodeLock={(id, locked) =>
                    void handleUpdateNode(id, { isLocked: locked })
                  }
                  onDeleteNode={(id) => void handleDeleteNode(id)}
                  onSpawnChildNode={(parent) => void handleSpawnChildNode(parent)}
                  onDropTemplate={(tpl, x, y) => void handleAddTemplate(tpl, x, y)}
                  onCreateEdge={(src, tgt) => void handleCreateEdge(src, tgt)}
                  onDeleteEdge={(edgeId) => void handleDeleteEdge(edgeId)}
                  onOpenSinkDebug={(nodeId) => setDebugSinkNodeId(nodeId)}
                />
                <AiPipelineChat
                  pipelineId={activePipelineId}
                  onSendAiMessage={handleSendAiMessage}
                  onSelectNode={(id) => setSelectedNodeId(id)}
                />
              </div>

              <RightInspector
                pipelineId={activePipelineId}
                node={selectedNode}
                allNodes={nodes}
                edges={edges}
                gstLaunchCommand={gstLaunchCommand}
                latestEvent={events[0] || null}
                nodeStatuses={nodeStatuses}
                yoloModels={yoloModels}
                onUpdateNode={(id, patch) => void handleUpdateNode(id, patch)}
                onProbeRtsp={handleProbeRtsp}
                onOpenSinkDebug={(nodeId) => setDebugSinkNodeId(nodeId)}
                onUploadYoloModel={handleUploadYoloModel}
                onDeleteYoloModel={handleDeleteYoloModel}
                className="hidden lg:flex w-[292px] xl:w-[314px] shrink-0"
              />
            </>
          )}

          {activeSection === 'topology' && (
            <TopologyMatrixView
              pipeline={activePipeline}
              nodes={nodes}
              edges={edges}
              gstLaunchCommand={gstLaunchCommand}
              onTogglePipelineRun={() => void handleTogglePipelineRun()}
              onSelectNodeAndOpenStudio={(nodeId) => {
                setSelectedNodeId(nodeId);
                setActiveSection('studio');
              }}
            />
          )}

          {activeSection === 'vision' && (
            <VisionMonitorView
              pipelineId={activePipelineId}
              events={events}
              onClearEvents={() => void handleClearEvents()}
              onNavigateToIngestApi={() => setActiveSection('ingest-api')}
            />
          )}

          {activeSection === 'ingest-api' && (
            <IngestApiView
              apiKeys={apiKeys}
              activePipelineId={activePipelineId}
              recentEvents={events}
              onCreateKey={handleCreateApiKey}
              onToggleKey={handleToggleApiKey}
              onDeleteKey={handleDeleteApiKey}
            />
          )}
        </div>

        {/* Mobile Bottom Rail Navigation (< md) */}
        <nav
          aria-label="Mobile navigation"
          className="md:hidden absolute bottom-2 left-3 right-3 h-12 rounded-[16px] glass-panel flex items-center justify-around px-2 z-30"
        >
          {railItems.map((item) => {
            const isActive = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveSection(item.id)}
                className={`w-10 h-9 rounded-[10px] flex items-center justify-center text-white ${
                  isActive ? 'rail-btn-active' : 'text-white/75'
                }`}
                aria-label={item.label}
              >
                {item.icon}
              </button>
            );
          })}
        </nav>

        {/* Responsive Mobile Drawer: Left Palette */}
        {mobilePaletteOpen && (
          <div className="md:hidden fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex">
            <div className="w-[290px] h-full p-3 flex flex-col studio-backdrop">
              <div className="flex justify-end mb-2">
                <button
                  type="button"
                  onClick={() => setMobilePaletteOpen(false)}
                  className="p-1.5 rounded-lg bg-white/15 text-white"
                  aria-label="Close palette"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <LeftPalette
                nodes={nodes}
                onAddTemplate={(tpl) => void handleAddTemplate(tpl)}
                onSelectNode={(id) => {
                  setSelectedNodeId(id);
                  setMobilePaletteOpen(false);
                }}
                className="flex-1"
              />
            </div>
            <div className="flex-1" onClick={() => setMobilePaletteOpen(false)} />
          </div>
        )}

        {/* Responsive Tablet/Mobile Drawer: Right Inspector */}
        {mobileInspectorOpen && (
          <div className="lg:hidden fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex justify-end">
            <div className="flex-1" onClick={() => setMobileInspectorOpen(false)} />
            <div className="w-[320px] max-w-[90vw] h-full p-3 flex flex-col studio-backdrop">
              <div className="flex justify-between items-center mb-2 px-1">
                <span className="text-[12px] font-medium text-white/80">Node Inspector</span>
                <button
                  type="button"
                  onClick={() => setMobileInspectorOpen(false)}
                  className="p-1.5 rounded-lg bg-white/15 text-white"
                  aria-label="Close inspector"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <RightInspector
                pipelineId={activePipelineId}
                node={selectedNode}
                allNodes={nodes}
                edges={edges}
                gstLaunchCommand={gstLaunchCommand}
                latestEvent={events[0] || null}
                nodeStatuses={nodeStatuses}
                yoloModels={yoloModels}
                onUpdateNode={(id, patch) => void handleUpdateNode(id, patch)}
                onProbeRtsp={handleProbeRtsp}
                onOpenSinkDebug={(nodeId) => {
                  setMobileInspectorOpen(false);
                  setDebugSinkNodeId(nodeId);
                }}
                onUploadYoloModel={handleUploadYoloModel}
                onDeleteYoloModel={handleDeleteYoloModel}
                className="flex-1"
              />
            </div>
          </div>
        )}

        {/* Sink Node Debug Video Preview Window (Debug Purpose Only) */}
        {debugSinkNode && activePipelineId && (
          <SinkDebugWindow
            pipelineId={activePipelineId}
            pipelineIsRunning={Boolean(activePipeline?.isRunning)}
            sinkNode={debugSinkNode}
            allNodes={nodes}
            edges={edges}
            latestEvent={events[0] || null}
            debugFrame={debugFrame}
            debugFeedActive={debugFeedActive}
            nodeStatuses={nodeStatuses}
            onEnsurePipelineRunning={handleEnsurePipelineRunning}
            onStartDebugFeed={handleStartDebugFeed}
            onStopDebugFeed={handleStopDebugFeed}
            onInferFrame={handleInferYoloFrame}
            onClose={() => {
              void handleStopDebugFeed();
              setDebugSinkNodeId(null);
            }}
          />
        )}
      </div>
    </div>
  );
}
