interface GraphNode {
  id: string;
  kind: string;
  title: string;
  instructions: string;
  toggleEnabled: boolean;
  config: Record<string, unknown>;
}

interface GraphEdge {
  sourceNodeId: string;
  targetNodeId: string;
}

function sanitizeGstArg(val: unknown, fallback: string): string {
  if (typeof val !== 'string' || !val.trim()) return fallback;
  return val.replace(/["`$;|&<>]/g, '').trim();
}

function nodeToGstElement(node: GraphNode): string {
  const cfg = node.config || {};
  switch (node.kind) {
    case 'rtsp-source': {
      const uri = sanitizeGstArg(
        cfg.rtspUrl,
        'rtsp://9627b0bf2a7b.entrypoint.cloud.wowza.com:1935/app-p5260J38/66abe4b9_stream1'
      );
      const latency = Number(cfg.latencyMs ?? 100);
      return `rtspsrc location=${uri} latency=${Number.isFinite(latency) ? latency : 100} ! rtph264depay ! h264parse`;
    }
    case 'file-source': {
      const path = sanitizeGstArg(cfg.uri, '/media/streams/input.mp4');
      return `filesrc location=${path} ! qtdemux ! h264parse`;
    }
    case 'webrtc-source': {
      const room = sanitizeGstArg(cfg.signalingUrl, 'wss://edge-webrtc.local/stream');
      return `webrtcsrc signaller::uri=${room} ! videoconvert`;
    }
    case 'test-source':
      return `videotestsrc is-live=true pattern=ball ! video/x-raw,width=1920,height=1080,framerate=30/1`;
    case 'decodebin':
      return node.toggleEnabled
        ? `nvv4l2decoder ! nvvideoconvert ! video/x-raw(memory:NVMM),format=NV12`
        : `decodebin ! videoconvert ! video/x-raw,format=BGR`;
    case 'yolo-inference': {
      const model = sanitizeGstArg(cfg.model, 'yolov8s-rtsp.onnx');
      const conf = Number(cfg.confidenceThreshold ?? 0.72);
      return `nvinfer config-file-path=${model} threshold=${Number.isFinite(conf) ? conf : 0.72} ! nvdsosd`;
    }
    case 'opencv-filter': {
      const op = sanitizeGstArg(cfg.operation, 'canny');
      return `opencvfilter op=${op} kernel=${Number(cfg.kernelSize ?? 5)} ! videoconvert`;
    }
    case 'tee-splitter':
      return `tee name=stream_tee`;
    case 'caps-scale': {
      const fps = Number(cfg.minFps ?? 30);
      const bitrate = Number(cfg.bitrateKbps ?? 4500);
      return `videorate ! video/x-raw,framerate=${fps}/1 ! x264enc tune=zerolatency bitrate=${bitrate}`;
    }
    case 'rtsp-sink': {
      const sinkUrl = sanitizeGstArg(cfg.sinkUrl, 'rtsp://10.20.1.100:8554/live/annotated');
      return `rtspclientsink location=${sinkUrl} protocols=tcp`;
    }
    case 'hls-sink': {
      const playlist = sanitizeGstArg(cfg.playlistPath, '/var/www/hls/master.m3u8');
      return `hlssink2 playlist-location=${playlist} target-duration=2`;
    }
    case 'mp4-sink': {
      const outPath = sanitizeGstArg(cfg.outputPath, '/recordings/cam_%05d.mp4');
      return `splitmuxsink location=${outPath} max-size-time=60000000000`;
    }
    case 'webhook-sink':
      return `appsink name=telemetry_sink emit-signals=true max-buffers=4 drop=true`;
    default:
      return sanitizeGstArg(node.instructions, 'identity');
  }
}

export function buildGstLaunchCommand(nodes: GraphNode[], edges: GraphEdge[]): string {
  if (nodes.length === 0) return 'gst-launch-1.0';

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const adj = new Map<string, string[]>();
  const inDegree = new Map<string, number>();

  for (const n of nodes) {
    adj.set(n.id, []);
    inDegree.set(n.id, 0);
  }
  for (const e of edges) {
    if (nodeMap.has(e.sourceNodeId) && nodeMap.has(e.targetNodeId)) {
      adj.get(e.sourceNodeId)!.push(e.targetNodeId);
      inDegree.set(e.targetNodeId, (inDegree.get(e.targetNodeId) || 0) + 1);
    }
  }

  const roots = nodes.filter((n) => (inDegree.get(n.id) || 0) === 0);
  const startNodes = roots.length > 0 ? roots : [nodes[0]];
  const visited = new Set<string>();
  const segments: string[] = [];

  function walk(nodeId: string, branchPrefix = ''): void {
    if (visited.has(nodeId)) return;
    visited.add(nodeId);
    const node = nodeMap.get(nodeId);
    if (!node) return;

    const el = nodeToGstElement(node);
    const children = adj.get(nodeId) || [];

    if (children.length > 1) {
      const teeName = `t_${nodeId.slice(0, 4)}`;
      segments.push(`${branchPrefix}${el} ! tee name=${teeName}`);
      children.forEach((childId) => {
        walk(childId, `${teeName}. ! queue ! `);
      });
    } else if (children.length === 1) {
      segments.push(`${branchPrefix}${el}`);
      walk(children[0], '! ');
    } else {
      segments.push(`${branchPrefix}${el}`);
    }
  }

  for (const root of startNodes) {
    walk(root.id);
  }

  return `gst-launch-1.0 -e ${segments.join(' ')}`;
}
