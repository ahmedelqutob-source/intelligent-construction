import { useState, useRef, useEffect } from 'react';
import { MessageSquare, X, Send, Bot, RotateCcw, RefreshCw, CheckCircle2, ArrowUpRight } from 'lucide-react';
import type { ChatExecutedAction, PlatformState } from '../types/pmo.ts';
import { formatClockTime, resolveEffectiveTimeZone } from '../utils/timeZone.ts';

interface ChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  agentName?: string;
  timestamp: string;
  executedActions?: ChatExecutedAction[];
}

interface PMOChatbotDrawerProps {
  state: PlatformState;
  onSendChatMessage: (payload: {
    message: string;
    history: { role: 'user' | 'model'; text: string }[];
    agentId: string;
  }) => Promise<{
    reply: string;
    agentName: string;
    timestamp: string;
    executedActions?: ChatExecutedAction[];
  }>;
  onNavigateFromAction: (action: ChatExecutedAction) => void;
}

const CHAT_STORAGE_KEY = 'pmo-digital-twin-chat-v1';

const STARTER_PROMPTS = [
  'Who approved or rejected KB documents and when was site progress collected?',
  'Summarize top critical schedule, cost, and safety variances right now.',
  'Log a new high risk for delayed HVAC duct delivery in Zone B2 with $180k exposure.',
  'Create a high-priority task for Vanguard MEP to inspect pump plinths due in 2 days.',
];

function loadSavedChat(): { agentId: string; messages: ChatMessage[] } {
  try {
    const raw = window.localStorage.getItem(CHAT_STORAGE_KEY);
    if (!raw) return { agentId: 'agt-director', messages: [] };
    const parsed = JSON.parse(raw) as { agentId?: unknown; messages?: unknown };
    const agentId = typeof parsed.agentId === 'string' && parsed.agentId ? parsed.agentId : 'agt-director';
    const messages = Array.isArray(parsed.messages) ? (parsed.messages as ChatMessage[]).slice(-40) : [];
    return { agentId, messages };
  } catch {
    return { agentId: 'agt-director', messages: [] };
  }
}

export function PMOChatbotDrawer({
  state,
  onSendChatMessage,
  onNavigateFromAction,
}: PMOChatbotDrawerProps) {
  const [open, setOpen] = useState(false);
  const [selectedAgentId, setSelectedAgentId] = useState<string>(() => loadSavedChat().agentId);
  const [messages, setMessages] = useState<ChatMessage[]>(() => loadSavedChat().messages);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastFailedPrompt, setLastFailedPrompt] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  const selectedAgent = state.agents.find((a) => a.id === selectedAgentId) ?? state.agents[0];

  useEffect(() => {
    try {
      window.localStorage.setItem(
        CHAT_STORAGE_KEY,
        JSON.stringify({
          agentId: selectedAgentId,
          messages: messages.slice(-40),
        })
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [selectedAgentId, messages]);

  useEffect(() => {
    if (open) {
      endRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, open, sending]);

  const sendPrompt = async (promptText: string, appendUserMessage = true) => {
    const trimmed = promptText.trim();
    if (!trimmed || sending) return;

    const historyForApi = messages.map((m) => ({ role: m.role, text: m.text }));
    const nowTime = formatClockTime(new Date(), resolveEffectiveTimeZone(state));

    if (appendUserMessage) {
      setMessages((prev) => [
        ...prev,
        {
          id: `usr-${Date.now()}`,
          role: 'user',
          text: trimmed,
          timestamp: nowTime,
        },
      ]);
      setInput('');
    }

    setSending(true);
    setErrorMsg(null);
    setLastFailedPrompt(null);

    try {
      const result = await onSendChatMessage({
        message: trimmed,
        history: historyForApi,
        agentId: selectedAgentId,
      });

      setMessages((prev) => [
        ...prev,
        {
          id: `mdl-${Date.now()}`,
          role: 'model',
          text: result.reply,
          agentName: result.agentName,
          timestamp: result.timestamp.slice(-5) || nowTime,
          executedActions: result.executedActions,
        },
      ]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to reach PMO assistant.');
      setLastFailedPrompt(trimmed);
    } finally {
      setSending(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await sendPrompt(input, true);
  };

  const handleRetry = async () => {
    if (!lastFailedPrompt) return;
    await sendPrompt(lastFailedPrompt, false);
  };

  const actionTargetLabel = (action: ChatExecutedAction) => {
    if (action.targetSection === 'agents') return 'Open Workspace';
    if (action.targetSection === 'knowledge') return 'Open Knowledge Base';
    return 'Open PMO Control';
  };

  return (
    <>
      {/* Bottom-right launcher button */}
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Open PMO Chatbot"
          className="fixed bottom-5 right-5 z-40 inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-blue-700 rounded-lg shadow-lg hover:bg-blue-800 transition-colors"
        >
          <MessageSquare className="w-4 h-4" />
          <span>PMO Chatbot</span>
        </button>
      )}

      {/* Slide-over Chatbot Panel */}
      {open && (
        <div className="fixed inset-y-0 right-0 z-50 w-full sm:w-[440px] bg-white border-l border-slate-200 shadow-2xl flex flex-col">
          {/* Header */}
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-md bg-blue-50 border border-blue-200 flex items-center justify-center shrink-0">
                <Bot className="w-4 h-4 text-blue-700" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-slate-900 truncate">PMO-Digital Twin Chatbot</div>
                <div className="text-[11px] font-mono text-slate-500 truncate">
                  Direct Workspace Write · Grounded in Live Twin
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setMessages([]);
                    setErrorMsg(null);
                    setLastFailedPrompt(null);
                    try {
                      window.localStorage.removeItem(CHAT_STORAGE_KEY);
                    } catch {
                      // Ignore
                    }
                  }}
                  title="Reset conversation"
                  aria-label="Reset conversation"
                  className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md hover:bg-slate-100"
                >
                  <RotateCcw className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close PMO Chatbot"
                className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Agent Persona Selector */}
          <div className="px-5 py-2.5 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between gap-3 shrink-0">
            <label htmlFor="chatbot-agent-select" className="text-xs font-medium text-slate-600 shrink-0">
              Consult Agent
            </label>
            <select
              id="chatbot-agent-select"
              value={selectedAgentId}
              onChange={(e) => setSelectedAgentId(e.target.value)}
              className="flex-1 min-w-0 px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
            >
              {state.agents.map((agt) => (
                <option key={agt.id} value={agt.id}>
                  {agt.name} ({agt.layer})
                </option>
              ))}
            </select>
          </div>

          {/* Messages Stream */}
          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
            {messages.length === 0 ? (
              <div className="space-y-4 py-2">
                <div className="p-3.5 rounded-md bg-slate-50 border border-slate-200 text-xs text-slate-700 leading-relaxed">
                  <div className="font-semibold text-slate-900">{selectedAgent?.name}</div>
                  <p className="mt-1">{selectedAgent?.roleSummary}</p>
                  <div className="mt-2 font-mono text-[11px] text-slate-500">
                    Can query {state.transactionLog?.length ?? 0} Configuration Agent audit transactions, evaluate {state.kbDocuments.length} KB docs, &amp; write directly to {state.agentWorkspaces.length} agent workspaces.
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="text-[11px] font-mono text-slate-500">Quick Prompts & Actions</div>
                  {STARTER_PROMPTS.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => sendPrompt(q, true)}
                      className="w-full text-left px-3 py-2 text-xs text-slate-700 bg-white border border-slate-200 rounded-md hover:border-blue-400 hover:bg-blue-50/40 transition-colors"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((msg) => (
                <div key={msg.id} className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}>
                  <div className="text-[11px] font-mono text-slate-400 mb-1 tabular-nums">
                    {msg.role === 'user' ? 'Project Lead' : msg.agentName || 'PMO Agent'} · {msg.timestamp}
                  </div>
                  <div
                    className={`max-w-[92%] rounded-lg px-3.5 py-2.5 text-xs leading-relaxed ${
                      msg.role === 'user'
                        ? 'bg-blue-700 text-white whitespace-pre-wrap'
                        : 'bg-slate-100 text-slate-900 border border-slate-200'
                    }`}
                  >
                    <div className="whitespace-pre-wrap">{msg.text}</div>
                    {msg.role === 'model' && msg.executedActions && msg.executedActions.length > 0 && (
                      <div className="mt-2.5 pt-2 border-t border-slate-200 space-y-1.5">
                        {msg.executedActions.map((act, idx) => (
                          <div key={`${msg.id}-act-${idx}`} className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="inline-flex items-center gap-1.5 text-emerald-800 font-medium min-w-0">
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                              <span className="truncate">{act.summary}</span>
                            </span>
                            <button
                              type="button"
                              onClick={() => onNavigateFromAction(act)}
                              className="inline-flex items-center gap-0.5 font-medium text-blue-700 hover:underline whitespace-nowrap shrink-0"
                            >
                              {actionTargetLabel(act)}
                              <ArrowUpRight className="w-3 h-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ))
            )}

            {sending && (
              <div className="flex flex-col items-start">
                <div className="text-[11px] font-mono text-slate-400 mb-1">
                  {selectedAgent?.name || 'PMO Agent'} · Syncing with Digital Twin...
                </div>
                <div className="w-4/5 h-14 rounded-lg bg-slate-100 border border-slate-200 animate-pulse" />
              </div>
            )}

            {errorMsg && (
              <div className="p-3 rounded-md bg-amber-50 border border-amber-200 flex items-center justify-between gap-2 text-xs text-amber-900">
                <span>{errorMsg}</span>
                {lastFailedPrompt && (
                  <button
                    type="button"
                    disabled={sending}
                    onClick={handleRetry}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-white border border-amber-300 rounded hover:bg-amber-100/60 shrink-0"
                  >
                    <RefreshCw className="w-3 h-3" />
                    Retry
                  </button>
                )}
              </div>
            )}

            <div ref={endRef} />
          </div>

          {/* Composer */}
          <form onSubmit={handleSubmit} className="p-4 border-t border-slate-200 bg-white shrink-0">
            <div className="flex items-end gap-2">
              <textarea
                rows={2}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    sendPrompt(input, true);
                  }
                }}
                placeholder={`Ask ${selectedAgent?.name || 'PMO Director Agent'} to query or record directly in workspace...`}
                className="flex-1 px-3 py-2 text-xs bg-white border border-slate-300 rounded-md resize-none focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
              />
              <button
                type="submit"
                disabled={sending || !input.trim()}
                aria-label="Send message"
                className="px-3.5 py-2.5 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 transition-colors shrink-0"
              >
                <Send className="w-4 h-4" />
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}

