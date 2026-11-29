import React, { useEffect, useRef, useState } from 'react';
import { Sparkles, Send, X, PlusCircle, Loader2 } from 'lucide-react';
import type { PipelineEdge, PipelineNode } from '../types/pipeline.ts';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdNodes?: PipelineNode[];
  error?: boolean;
}

interface AiPipelineChatProps {
  pipelineId: string | null;
  onSendAiMessage: (
    message: string,
    history: Array<{ role: 'user' | 'assistant'; content: string }>
  ) => Promise<{
    reply: string;
    createdNodes: PipelineNode[];
    createdEdges: PipelineEdge[];
    gstLaunchCommand?: string;
  }>;
  onSelectNode: (nodeId: string) => void;
}

const STARTER_PROMPTS = [
  'Tambahkan YOLO v8 Inference lalu sambungkan ke Multi-RTSP Sink',
  'Tambahkan OpenCV.js Vision (sobel) setelah Decodebin',
  'Tambahkan cabang Tee Splitter dan MP4 Archive recorder',
];

export function AiPipelineChat({
  pipelineId,
  onSendAiMessage,
  onSelectNode,
}: AiPipelineChatProps) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setMessages([]);
  }, [pipelineId]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, open]);

  async function submitPrompt(text: string) {
    const trimmed = text.trim();
    if (!trimmed || !pipelineId || sending) return;

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: trimmed,
    };

    const historyPayload = messages.map((m) => ({
      role: m.role,
      content: m.content,
    }));

    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setSending(true);

    try {
      const res = await onSendAiMessage(trimmed, historyPayload);
      const assistantMsg: ChatMessage = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        content: res.reply,
        createdNodes: res.createdNodes,
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err) {
      const errText = err instanceof Error ? err.message : 'Failed to contact AI assistant';
      setMessages((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}`,
          role: 'assistant',
          content: errText,
          error: true,
        },
      ]);
    } finally {
      setSending(false);
    }
  }

  function handleFormSubmit(e: React.FormEvent) {
    e.preventDefault();
    void submitPrompt(input);
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Open AI Pipeline Chat"
        className="absolute bottom-3 right-3 z-20 rounded-[12px] bg-white/[0.14] hover:bg-white/[0.22] border border-white/[0.22] backdrop-blur-md px-3 py-2 text-[12px] font-medium text-white flex items-center gap-2 shadow-lg cursor-pointer transition-colors"
      >
        <Sparkles className="w-3.5 h-3.5 text-[#8fd4ff]" />
        <span>AI Node Chat</span>
      </button>
    );
  }

  return (
    <div
      className="absolute bottom-3 right-3 z-30 w-[calc(100%-24px)] sm:w-[360px] max-h-[460px] studio-shell rounded-[18px] border border-white/[0.24] shadow-2xl flex flex-col overflow-hidden"
      role="dialog"
      aria-label="AI Pipeline Node Chat"
    >
      {/* Header */}
      <div className="px-3.5 py-2.5 border-b border-white/[0.14] flex items-center justify-between gap-2 shrink-0 bg-black/15">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-6 h-6 rounded-[8px] bg-[#60b0fb]/25 border border-[#67c3ff]/45 flex items-center justify-center shrink-0">
            <Sparkles className="w-3.5 h-3.5 text-[#8fd4ff]" />
          </div>
          <div className="min-w-0">
            <div className="text-[12.5px] font-semibold text-white truncate">
              AI Pipeline Assistant
            </div>
            <div className="text-[10px] text-white/60 truncate">
              Add &amp; wire GStreamer nodes by chat
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label="Close AI Pipeline Chat"
          className="p-1.5 rounded-[8px] bg-white/[0.10] hover:bg-white/[0.2] text-white/80 cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Messages */}
      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto overflow-x-hidden glass-scroll p-3 space-y-2.5 min-h-[210px] max-h-[320px]"
      >
        {messages.length === 0 ? (
          <div className="space-y-2.5 py-1">
            <p className="text-[11.5px] text-white/75 leading-relaxed">
              Deskripsikan node GStreamer yang ingin ditambahkan ke pipeline aktif (misal YOLO, OpenCV.js, Tee, atau Sink RTSP/HLS/MP4).
            </p>
            <div className="space-y-1.5">
              {STARTER_PROMPTS.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => void submitPrompt(p)}
                  disabled={sending || !pipelineId}
                  className="w-full text-left rounded-[10px] bg-white/[0.09] hover:bg-white/[0.16] border border-white/[0.14] px-2.5 py-2 text-[11px] text-white/90 transition-colors cursor-pointer break-words [overflow-wrap:anywhere]"
                >
                  {p}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex flex-col min-w-0 w-full ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
            >
              <div
                className={`max-w-[90%] min-w-0 rounded-[12px] px-3 py-2 text-[12px] leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere] ${
                  msg.role === 'user'
                    ? 'bg-[#60b0fb]/30 border border-[#67c3ff]/45 text-white'
                    : msg.error
                    ? 'bg-rose-500/20 border border-rose-300/35 text-rose-100'
                    : 'bg-white/[0.11] border border-white/[0.16] text-white/95'
                }`}
              >
                {msg.content}
              </div>
              {msg.createdNodes && msg.createdNodes.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1.5 max-w-[95%]">
                  {msg.createdNodes.map((n) => (
                    <button
                      key={n.id}
                      type="button"
                      onClick={() => onSelectNode(n.id)}
                      className="rounded-[8px] bg-emerald-400/20 hover:bg-emerald-400/30 border border-emerald-300/35 px-2 py-1 text-[10.5px] text-emerald-100 flex items-center gap-1 cursor-pointer transition-colors"
                    >
                      <PlusCircle className="w-3 h-3 shrink-0" />
                      <span className="truncate max-w-[160px]">{n.title}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))
        )}

        {sending && (
          <div className="flex items-center gap-2 text-[11.5px] text-white/75 px-1 py-1">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#8fd4ff]" />
            <span>Designing GStreamer nodes...</span>
          </div>
        )}
      </div>

      {/* Composer */}
      <form
        onSubmit={handleFormSubmit}
        className="p-2.5 border-t border-white/[0.14] bg-black/20 flex items-end gap-2 shrink-0"
      >
        <textarea
          rows={2}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void submitPrompt(input);
            }
          }}
          disabled={sending || !pipelineId}
          placeholder="Contoh: Tambah YOLO + OpenCV canny..."
          className="flex-1 min-w-0 rounded-[10px] bg-white/[0.12] border border-white/[0.16] px-3 py-1.5 text-[12px] leading-snug text-white placeholder:text-white/45 focus:outline-none focus:border-[#67c3ff] resize-none break-words [overflow-wrap:anywhere] glass-scroll"
        />
        <button
          type="submit"
          disabled={sending || !input.trim() || !pipelineId}
          aria-label="Send AI prompt"
          className="rounded-[10px] bg-[#60b0fb] hover:bg-[#4da3f5] disabled:opacity-45 text-slate-950 p-2 cursor-pointer transition-colors shrink-0"
        >
          <Send className="w-3.5 h-3.5" />
        </button>
      </form>
    </div>
  );
}
