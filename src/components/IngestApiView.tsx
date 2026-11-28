import React, { useState } from 'react';
import { Key, Plus, Copy, Check, Trash2, ShieldCheck, Terminal } from 'lucide-react';
import type { ApiKeyRecord, StreamIngestEvent } from '../types/pipeline.ts';

interface IngestApiViewProps {
  apiKeys: ApiKeyRecord[];
  activePipelineId: string | null;
  recentEvents: StreamIngestEvent[];
  onCreateKey: (name: string) => Promise<string | null>;
  onToggleKey: (id: string, isActive: boolean) => Promise<void>;
  onDeleteKey: (id: string) => Promise<void>;
}

export function IngestApiView({
  apiKeys,
  activePipelineId,
  recentEvents,
  onCreateKey,
  onToggleKey,
  onDeleteKey,
}: IngestApiViewProps) {
  const [keyName, setKeyName] = useState('');
  const [creating, setCreating] = useState(false);
  const [newlyCreatedKey, setNewlyCreatedKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedCurl, setCopiedCurl] = useState(false);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!keyName.trim()) return;
    setCreating(true);
    try {
      const raw = await onCreateKey(keyName.trim());
      if (raw) {
        setNewlyCreatedKey(raw);
        setKeyName('');
      }
    } finally {
      setCreating(false);
    }
  }

  const sampleKey = newlyCreatedKey || 'gs_live_YOUR_API_KEY';
  const curlSnippet = `curl -X POST ${origin}/api/ingest/stream \\
  -H "Content-Type: application/json" \\
  -H "x-api-key: ${sampleKey}" \\
  -d '{
    "pipelineId": "${activePipelineId || 'YOUR_PIPELINE_UUID'}",
    "streamKey": "cam-entrance-01",
    "sourceUrl": "rtsp://10.20.1.45:554/stream1",
    "targetSinkUrl": "rtsp://10.20.1.100:8554/live/annotated",
    "fps": 29.97,
    "bitrateKbps": 4420,
    "latencyMs": 41.2,
    "codec": "H.264",
    "yoloDetections": [{"label":"person","confidence":0.91,"bbox":[0.22,0.28,0.12,0.38]}],
    "opencvMetrics": {"operation":"canny","edgeDensity":0.18,"kernelSize":5,"processingMs":4.6}
  }'`;

  const scriptSnippet = `npx tsx scripts/simulate-ingest.ts --api-key=${sampleKey} --url=${origin}`;

  return (
    <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-3.5 overflow-hidden">
      {/* Left Column: API Key Provisioning */}
      <div className="lg:col-span-5 glass-panel rounded-[18px] p-4 flex flex-col overflow-y-auto glass-scroll space-y-4">
        <div>
          <div className="flex items-center gap-2 text-white font-semibold text-[15px]">
            <Key className="w-4 h-4 text-[#7ec9ff]" />
            <h2>Ingest API Keys</h2>
          </div>
          <p className="text-[12px] text-white/70 mt-1 leading-relaxed">
            Separated from user session login. External GStreamer workers authenticate exclusively via the{' '}
            <span className="font-mono-tech text-white">x-api-key</span> header.
          </p>
        </div>

        <form onSubmit={handleCreate} className="flex gap-2">
          <input
            type="text"
            required
            minLength={2}
            value={keyName}
            onChange={(e) => setKeyName(e.target.value)}
            placeholder="e.g. DeepStream Edge Node 01"
            className="flex-1 rounded-[10px] bg-white/[0.13] border border-white/[0.16] px-3 py-2 text-[12.5px] text-white placeholder:text-white/45 focus:outline-none focus:border-[#67c3ff]"
          />
          <button
            type="submit"
            disabled={creating}
            className="rounded-[10px] bg-[#60b0fb] hover:bg-[#4da3f5] text-slate-950 font-semibold text-[12.5px] px-3.5 py-2 flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Create Key</span>
          </button>
        </form>

        {newlyCreatedKey && (
          <div className="rounded-[12px] bg-emerald-400/15 border border-emerald-300/35 p-3 space-y-2">
            <div className="flex items-center justify-between text-[12px] text-emerald-100 font-medium">
              <span className="flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4" />
                Copy your new API key now (shown once)
              </span>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(newlyCreatedKey);
                  setCopiedKey(true);
                  setTimeout(() => setCopiedKey(false), 1800);
                }}
                className="flex items-center gap-1 text-white hover:underline cursor-pointer"
              >
                {copiedKey ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedKey ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
            <div className="font-mono-tech text-[11.5px] text-white break-all bg-black/30 rounded-[8px] px-2.5 py-2">
              {newlyCreatedKey}
            </div>
          </div>
        )}

        <div className="space-y-2">
          <div className="text-[10.5px] font-medium tracking-[0.08em] text-white/60 uppercase">
            REGISTERED KEYS ({apiKeys.length})
          </div>
          {apiKeys.length === 0 ? (
            <div className="rounded-[12px] bg-white/[0.08] border border-white/[0.12] p-3.5 text-[12px] text-white/65">
              No ingest API keys created yet. Generate one above to connect external GStreamer pipelines.
            </div>
          ) : (
            apiKeys.map((k) => (
              <div
                key={k.id}
                className="rounded-[12px] bg-white/[0.10] border border-white/[0.15] p-3 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-white truncate">{k.name}</div>
                  <div className="text-[11px] font-mono-tech text-white/65 mt-0.5">
                    {k.keyPrefix}•••••••• · {k.isActive ? 'Active' : 'Revoked'}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onToggleKey(k.id, !k.isActive)}
                    className={`px-2.5 py-1 rounded-[8px] text-[11px] font-medium cursor-pointer ${
                      k.isActive
                        ? 'bg-white/[0.16] text-white hover:bg-white/[0.24]'
                        : 'bg-amber-400/25 text-amber-100'
                    }`}
                  >
                    {k.isActive ? 'Revoke' : 'Enable'}
                  </button>
                  <button
                    type="button"
                    aria-label="Delete API key"
                    onClick={() => onDeleteKey(k.id)}
                    className="p-1.5 rounded-[8px] text-white/55 hover:text-rose-300 hover:bg-white/[0.1] cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Right Column: Integration Contract & Live Socket.IO Ingest Log */}
      <div className="lg:col-span-7 glass-panel rounded-[18px] p-4 flex flex-col overflow-y-auto glass-scroll space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-white font-semibold text-[15px]">
            <Terminal className="w-4 h-4 text-[#7ec9ff]" />
            <h2>External System Ingest Endpoint</h2>
          </div>
          <button
            type="button"
            onClick={() => {
              navigator.clipboard.writeText(curlSnippet);
              setCopiedCurl(true);
              setTimeout(() => setCopiedCurl(false), 1600);
            }}
            className="rounded-[9px] bg-white/[0.13] hover:bg-white/[0.2] border border-white/[0.16] px-3 py-1.5 text-[11.5px] text-white flex items-center gap-1.5 cursor-pointer"
          >
            {copiedCurl ? <Check className="w-3.5 h-3.5 text-emerald-300" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copiedCurl ? 'Copied cURL' : 'Copy cURL'}</span>
          </button>
        </div>

        <pre className="rounded-[12px] bg-black/30 border border-white/[0.12] p-3 font-mono-tech text-[11px] text-white/85 overflow-x-auto leading-relaxed">
          {curlSnippet}
        </pre>

        <div className="rounded-[12px] bg-white/[0.09] border border-white/[0.14] p-3 space-y-1.5">
          <div className="text-[11px] font-medium tracking-[0.06em] text-white/65 uppercase">
            CLI Simulator Script (External HTTP Push)
          </div>
          <div className="font-mono-tech text-[11.5px] text-[#92d7ff] break-all">
            {scriptSnippet}
          </div>
        </div>

        <div className="flex-1 flex flex-col min-h-[160px]">
          <div className="text-[10.5px] font-medium tracking-[0.08em] text-white/60 uppercase mb-2">
            REAL-TIME SOCKET.IO INGEST STREAM ({recentEvents.length} recent)
          </div>
          <div className="flex-1 overflow-y-auto glass-scroll space-y-1.5 max-h-[240px]">
            {recentEvents.length === 0 ? (
              <div className="rounded-[12px] bg-white/[0.07] border border-dashed border-white/[0.16] p-4 text-[12px] text-white/60 text-center">
                No external ingest packets received yet. Post to <span className="font-mono-tech text-white">/api/ingest/stream</span> to watch real-time Socket.IO sync.
              </div>
            ) : (
              recentEvents.slice(0, 15).map((ev) => (
                <div
                  key={ev.id}
                  className="rounded-[10px] bg-white/[0.08] border border-white/[0.12] px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px] font-mono-tech"
                >
                  <span className="text-white font-semibold">{ev.streamKey}</span>
                  <span className="text-white/75">{ev.fps.toFixed(1)} fps · {ev.bitrateKbps} kbps</span>
                  <span className="text-[#87d3ff]">{ev.yoloDetections.length} YOLO · {ev.opencvMetrics?.operation || 'cv'}</span>
                  <span className="text-white/55">
                    {new Date(ev.ingestedAt).toLocaleTimeString()}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
