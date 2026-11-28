import React, { useState } from 'react';
import { Copy, Check, GitBranch, Play, Pause } from 'lucide-react';
import { IsometricNodeIcon } from './IsometricIcons.tsx';
import type { Pipeline, PipelineEdge, PipelineNode } from '../types/pipeline.ts';

interface TopologyMatrixViewProps {
  pipeline: Pipeline | null;
  nodes: PipelineNode[];
  edges: PipelineEdge[];
  gstLaunchCommand: string;
  onTogglePipelineRun: () => void;
  onSelectNodeAndOpenStudio: (nodeId: string) => void;
}

export function TopologyMatrixView({
  pipeline,
  nodes,
  edges,
  gstLaunchCommand,
  onTogglePipelineRun,
  onSelectNodeAndOpenStudio,
}: TopologyMatrixViewProps) {
  const [copied, setCopied] = useState(false);

  const sources = nodes.filter((n) => n.category === 'sources');
  const processors = nodes.filter((n) => n.category === 'processing');
  const sinks = nodes.filter((n) => n.category === 'sinks');

  return (
    <div className="flex-1 glass-panel rounded-[18px] p-5 flex flex-col overflow-y-auto glass-scroll space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-white/[0.14]">
        <div>
          <div className="flex items-center gap-2 text-white font-semibold text-[16px]">
            <GitBranch className="w-4 h-4 text-[#7ec9ff]" />
            <h2>{pipeline?.name || 'GStreamer Pipeline'} — Graph Matrix &amp; CLI Export</h2>
          </div>
          <p className="text-[12.5px] text-white/70 mt-0.5">
            {sources.length} source(s) · {processors.length} processing/CV stage(s) · {sinks.length} sink(s) · {edges.length} active pad links
          </p>
        </div>

        <button
          type="button"
          onClick={onTogglePipelineRun}
          className={`rounded-[10px] px-3.5 py-2 text-[12.5px] font-semibold flex items-center gap-2 cursor-pointer transition-colors ${
            pipeline?.isRunning
              ? 'bg-emerald-400/25 border border-emerald-300/40 text-emerald-100'
              : 'bg-[#60b0fb] text-slate-950'
          }`}
        >
          {pipeline?.isRunning ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
          <span>{pipeline?.isRunning ? 'Pipeline Active' : 'Activate Pipeline'}</span>
        </button>
      </div>

      <div>
        <div className="flex items-center justify-between mb-2">
          <span className="text-[10.5px] font-medium tracking-[0.08em] text-white/65 uppercase">
            COMPILED GST-LAUNCH-1.0 COMMAND
          </span>
          <button
            type="button"
            onClick={() => {
              navigator.clipboard.writeText(gstLaunchCommand);
              setCopied(true);
              setTimeout(() => setCopied(false), 1600);
            }}
            className="text-[12px] text-white/80 hover:text-white flex items-center gap-1.5 cursor-pointer"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-300" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copied ? 'Copied command' : 'Copy CLI command'}</span>
          </button>
        </div>
        <div className="rounded-[14px] bg-black/30 border border-white/[0.15] p-4 font-mono-tech text-[12px] text-[#a7dcff] leading-relaxed break-all">
          {gstLaunchCommand}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
        {[
          { label: 'INGEST SOURCES', list: sources },
          { label: 'DECODE, YOLO & OPENCV.JS', list: processors },
          { label: 'RTSP & RECORDING SINKS', list: sinks },
        ].map((col) => (
          <div
            key={col.label}
            className="rounded-[14px] bg-white/[0.08] border border-white/[0.14] p-3.5 space-y-2.5"
          >
            <div className="text-[10.5px] font-medium tracking-[0.08em] text-white/60 uppercase">
              {col.label} ({col.list.length})
            </div>
            {col.list.map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => onSelectNodeAndOpenStudio(n.id)}
                className="w-full text-left glass-tile rounded-[12px] p-3 flex items-start gap-2.5 cursor-pointer"
              >
                <IsometricNodeIcon kind={n.kind} className="w-7 h-7 shrink-0 mt-0.5" />
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium text-white truncate">{n.title}</div>
                  <div className="text-[11px] text-white/70 truncate">{n.subtitle}</div>
                  <div className="text-[10.5px] font-mono-tech text-white/55 truncate mt-1">
                    {n.instructions}
                  </div>
                </div>
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
