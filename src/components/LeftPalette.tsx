import React, { useState } from 'react';
import { ChevronDown, ChevronRight, Plus } from 'lucide-react';
import { PALETTE_CATEGORIES } from '../lib/paletteTemplates.ts';
import { IsometricNodeIcon, SixDotGrip } from './IsometricIcons.tsx';
import type { NodePaletteTemplate, PipelineNode } from '../types/pipeline.ts';

interface LeftPaletteProps {
  nodes: PipelineNode[];
  onAddTemplate: (tpl: NodePaletteTemplate) => void;
  onSelectNode: (nodeId: string) => void;
  className?: string;
}

export function LeftPalette({
  nodes,
  onAddTemplate,
  onSelectNode,
  className = '',
}: LeftPaletteProps) {
  const [activeTab, setActiveTab] = useState<'workflow' | 'resources'>('workflow');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  function toggleCategory(id: string) {
    setCollapsed((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  function handleDragStart(e: React.DragEvent, tpl: NodePaletteTemplate) {
    e.dataTransfer.setData('application/gstreamer-template', tpl.kind);
    e.dataTransfer.effectAllowed = 'copy';
  }

  const rtspSources = nodes.filter((n) => n.category === 'sources');
  const cvNodes = nodes.filter((n) => n.kind === 'yolo-inference' || n.kind === 'opencv-filter');
  const sinkNodes = nodes.filter((n) => n.category === 'sinks');

  return (
    <aside
      className={`glass-panel rounded-[18px] p-3.5 flex flex-col overflow-hidden ${className}`}
      aria-label="Pipeline nodes palette"
    >
      {/* Segmented Workflow / Resources Switch */}
      <div className="grid grid-cols-2 p-1 rounded-[14px] bg-white/[0.11] border border-white/[0.14] mb-3.5 shrink-0">
        <button
          type="button"
          onClick={() => setActiveTab('workflow')}
          className={`py-1.5 px-3 rounded-[10px] text-[13px] transition-all whitespace-nowrap cursor-pointer ${
            activeTab === 'workflow'
              ? 'bg-white/[0.72] text-slate-800 font-semibold shadow-sm'
              : 'text-white/90 hover:text-white font-medium'
          }`}
        >
          Workflow
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('resources')}
          className={`py-1.5 px-3 rounded-[10px] text-[13px] transition-all whitespace-nowrap cursor-pointer ${
            activeTab === 'resources'
              ? 'bg-white/[0.72] text-slate-800 font-semibold shadow-sm'
              : 'text-white/90 hover:text-white font-medium'
          }`}
        >
          Resources
        </button>
      </div>

      {/* Scrollable Palette Body */}
      <div className="flex-1 overflow-y-auto glass-scroll pr-0.5 space-y-3.5">
        {activeTab === 'workflow' ? (
          PALETTE_CATEGORIES.map((category) => {
            const isClosed = Boolean(collapsed[category.id]);
            return (
              <div key={category.id}>
                <button
                  type="button"
                  onClick={() => toggleCategory(category.id)}
                  className="w-full flex items-center justify-between text-[10.5px] font-medium tracking-[0.08em] text-white/65 hover:text-white/90 uppercase mb-2 px-0.5 cursor-pointer"
                >
                  <span>{category.label}</span>
                  {isClosed ? (
                    <ChevronRight className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" />
                  )}
                </button>

                {!isClosed && (
                  <div className="grid grid-cols-2 gap-2.5">
                    {category.items.map((tpl) => (
                      <button
                        key={tpl.kind}
                        type="button"
                        draggable
                        onDragStart={(e) => handleDragStart(e, tpl)}
                        onClick={() => onAddTemplate(tpl)}
                        title={`Add ${tpl.label} to canvas`}
                        className="glass-tile rounded-[14px] px-2 pt-2 pb-2.5 flex flex-col items-center justify-center gap-1 cursor-grab active:cursor-grabbing text-center group"
                      >
                        <SixDotGrip className="w-3.5 h-2 text-white/55 group-hover:text-white/85 transition-colors" />
                        <IsometricNodeIcon
                          kind={tpl.kind}
                          withGrid
                          className="w-10 h-10 text-white"
                        />
                        <span className="text-[11.5px] font-medium text-white/95 leading-tight whitespace-nowrap truncate max-w-full">
                          {tpl.label}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })
        ) : (
          <div className="space-y-4">
            <div>
              <div className="text-[10.5px] font-medium tracking-[0.08em] text-white/65 uppercase mb-2 px-0.5">
                ACTIVE RTSP SOURCES ({rtspSources.length})
              </div>
              <div className="space-y-1.5">
                {rtspSources.map((n) => (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => onSelectNode(n.id)}
                    className="w-full text-left glass-tile rounded-[12px] px-3 py-2 flex items-center gap-2.5 cursor-pointer"
                  >
                    <IsometricNodeIcon kind={n.kind} className="w-6 h-6 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div className="text-[12px] font-medium text-white truncate">{n.title}</div>
                      <div className="text-[10.5px] text-white/65 font-mono-tech truncate">
                        {String(n.config?.rtspUrl || n.subtitle)}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="text-[10.5px] font-medium tracking-[0.08em] text-white/65 uppercase mb-2 px-0.5">
                VISION &amp; INFERENCE ({cvNodes.length})
              </div>
              <div className="space-y-1.5">
                {cvNodes.map((n) => (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => onSelectNode(n.id)}
                    className="w-full text-left glass-tile rounded-[12px] px-3 py-2 flex items-center gap-2.5 cursor-pointer"
                  >
                    <IsometricNodeIcon kind={n.kind} className="w-6 h-6 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div className="text-[12px] font-medium text-white truncate">{n.title}</div>
                      <div className="text-[10.5px] text-white/65 truncate">{n.subtitle}</div>
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="text-[10.5px] font-medium tracking-[0.08em] text-white/65 uppercase mb-2 px-0.5">
                OUTPUT SINKS ({sinkNodes.length})
              </div>
              <div className="space-y-1.5">
                {sinkNodes.map((n) => (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => onSelectNode(n.id)}
                    className="w-full text-left glass-tile rounded-[12px] px-3 py-2 flex items-center gap-2.5 cursor-pointer"
                  >
                    <IsometricNodeIcon kind={n.kind} className="w-6 h-6 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div className="text-[12px] font-medium text-white truncate">{n.title}</div>
                      <div className="text-[10.5px] text-white/65 font-mono-tech truncate">
                        {String(n.config?.sinkUrl || n.subtitle)}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <button
              type="button"
              onClick={() => setActiveTab('workflow')}
              className="w-full rounded-[11px] bg-white/[0.12] hover:bg-white/[0.18] border border-white/[0.16] py-2 px-3 text-[12px] text-white/90 flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Browse All GStreamer Blocks</span>
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}
