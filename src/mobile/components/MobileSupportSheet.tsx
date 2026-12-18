import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardList,
  HelpCircle,
  MessageSquarePlus,
  RefreshCw,
  Send,
  ShieldAlert,
  Sparkles,
  ThumbsUp,
} from 'lucide-react';
import { BrandMark } from '../../components/BrandMark';
import { mobileFinancialService } from '../services/mobileFinancialService';
import type {
  DuplicateCandidateSummary,
  FeedbackCategory,
  FeedbackPriority,
  IImprovementRequest,
  ISupportMessage,
  SuggestedFeedbackDraft,
} from '../../types/support';
import { MobileBottomSheet, MobileFeedbackBanner } from './MobileFormFields';

const MOBILE_SUPPORT_TOPICS = [
  'OTP code issue',
  'App Lock & Notifications',
  'Check Android APK Updates',
  'FD & Investment calculations',
  'Add PDF transaction export',
];

interface MobileSupportSheetProps {
  isOpen: boolean;
  onClose: () => void;
}

export const MobileSupportSheet: React.FC<MobileSupportSheetProps> = ({ isOpen, onClose }) => {
  const [tab, setTab] = useState<'chat' | 'requests'>('chat');
  const [messages, setMessages] = useState<ISupportMessage[]>([]);
  const [requests, setRequests] = useState<IImprovementRequest[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastFailedInput, setLastFailedInput] = useState<string | null>(null);

  const [draft, setDraft] = useState<SuggestedFeedbackDraft | null>(null);
  const [duplicate, setDuplicate] = useState<DuplicateCandidateSummary | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const [detailDrafts, setDetailDrafts] = useState<Record<string, string>>({});
  const [detailBusyId, setDetailBusyId] = useState<string | null>(null);

  const loadSupportData = useCallback(async () => {
    try {
      const [conv, mine] = await Promise.all([
        mobileFinancialService.getSupportConversation().catch(() => ({ messages: [] })),
        mobileFinancialService.getMyFeedback().catch(() => ({ items: [] })),
      ]);
      setMessages(conv.messages || []);
      setRequests(mine.items || []);
    } catch {
      // Ignore transient initial load failures
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      setError(null);
      setNotice(null);
      void loadSupportData();
    }
  }, [isOpen, loadSupportData]);

  const handleSend = async (preset?: string) => {
    const q = (preset ?? input).trim();
    if (!q || sending) return;
    if (!preset) setInput('');
    setError(null);
    setNotice(null);
    setLastFailedInput(null);
    setSending(true);

    try {
      const res = await mobileFinancialService.sendSupportChat(q);
      setMessages(res.conversation);
      if (res.suggestionDraft) {
        setDraft(res.suggestionDraft);
        setDuplicate(res.duplicateCandidate);
      } else {
        setDraft(null);
        setDuplicate(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach FinPulse AI Support.');
      setLastFailedInput(q);
    } finally {
      setSending(false);
    }
  };

  const handleConfirmFeedback = async (linkToExistingId?: string) => {
    if (!draft || submitting) return;
    try {
      setSubmitting(true);
      const res = await mobileFinancialService.submitFeedback({
        title: draft.title,
        description: draft.description,
        originalMessage: draft.originalMessage,
        category: draft.category,
        priority: draft.priority,
        affectedModule: draft.affectedModule,
        linkToExistingId,
      });
      setDraft(null);
      setDuplicate(null);
      setNotice(
        res.linkedToDuplicate
          ? `Linked support to ${res.request.requestNumber}.`
          : `Submitted ${res.request.requestNumber}. Review does not guarantee implementation.`
      );
      const mine = await mobileFinancialService.getMyFeedback();
      setRequests(mine.items || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit feedback.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddDetail = async (id: string) => {
    const msg = (detailDrafts[id] || '').trim();
    if (!msg || detailBusyId) return;
    try {
      setDetailBusyId(id);
      const res = await mobileFinancialService.addFeedbackDetails(id, msg);
      setRequests((prev) => prev.map((r) => (r.id === id ? res.request : r)));
      setDetailDrafts((prev) => ({ ...prev, [id]: '' }));
    } finally {
      setDetailBusyId(null);
    }
  };

  return (
    <MobileBottomSheet
      isOpen={isOpen}
      title="FinPulse AI Support"
      subtitle="Grounded app help, OTP troubleshooting & feedback"
      icon={<BrandMark size="sm" decorative />}
      isDirty={Boolean(draft)}
      onClose={onClose}
    >
      <div className="space-y-3.5 text-xs">
        <div className="rounded-2xl bg-amber-950/35 border border-amber-500/30 p-3 flex items-start gap-2 text-[11px] text-amber-200/90">
          <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <span>
            Relevant support messages are processed by Google&apos;s Gemini API (stored encrypted via AES-256-GCM &amp; TLS; not end-to-end encrypted). Never share OTPs, passwords, emails, phones, or card/account numbers. Suggestions logged do not guarantee implementation.
          </span>
        </div>

        <div className="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-slate-950 border border-slate-800">
          <button
            type="button"
            onClick={() => setTab('chat')}
            className={`py-2 rounded-xl font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
              tab === 'chat' ? 'bg-indigo-600 text-white' : 'text-slate-400'
            }`}
          >
            <HelpCircle className="w-3.5 h-3.5" />
            <span>Support Chat</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('requests')}
            className={`py-2 rounded-xl font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
              tab === 'requests' ? 'bg-indigo-600 text-white' : 'text-slate-400'
            }`}
          >
            <ClipboardList className="w-3.5 h-3.5" />
            <span>My Requests ({requests.length})</span>
          </button>
        </div>

        {notice && <MobileFeedbackBanner type="success" message={notice} onDismiss={() => setNotice(null)} />}
        {error && (
          <div className="rounded-2xl bg-rose-950/40 border border-rose-500/35 p-3 text-rose-200 space-y-2">
            <p>{error}</p>
            <div className="flex items-center gap-3 text-[11px]">
              {lastFailedInput && (
                <button
                  type="button"
                  onClick={() => void handleSend(lastFailedInput)}
                  className="inline-flex items-center gap-1 font-semibold underline cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Retry</span>
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  setDraft({
                    title: '',
                    description: lastFailedInput || '',
                    originalMessage: lastFailedInput || '',
                    category: 'android',
                    priority: 'medium',
                    affectedModule: 'Android App',
                    isAmbiguous: false,
                  })
                }
                className="font-semibold underline cursor-pointer"
              >
                Submit Ticket Manually
              </button>
            </div>
          </div>
        )}

        {tab === 'chat' && (
          <div className="space-y-3">
            <div className="flex gap-2 overflow-x-auto pb-1 no-scrollbar">
              {MOBILE_SUPPORT_TOPICS.map((t) => (
                <button
                  key={t}
                  type="button"
                  disabled={sending}
                  onClick={() => void handleSend(t)}
                  className="shrink-0 px-3 py-1.5 rounded-full bg-slate-900 border border-slate-800 text-[11px] text-indigo-300 font-medium cursor-pointer"
                >
                  {t}
                </button>
              ))}
            </div>

            <div className="rounded-2xl bg-slate-950/90 border border-slate-800 p-3 space-y-2.5 min-h-[180px] max-h-[260px] overflow-y-auto">
              {messages.length === 0 ? (
                <div className="py-8 text-center space-y-1 text-slate-400">
                  <Sparkles className="w-5 h-5 text-indigo-400 mx-auto" />
                  <p className="font-semibold text-white">FinPulse AI Support</p>
                  <p className="text-[11px] text-slate-500">
                    Ask how FinPulse works or share feedback to improve the Android app.
                  </p>
                </div>
              ) : (
                messages.map((m) => (
                  <div key={m.id} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                    <div
                      className={`max-w-[90%] rounded-2xl px-3.5 py-2.5 leading-relaxed ${
                        m.role === 'user'
                          ? 'bg-indigo-600 text-white'
                          : 'bg-slate-900 border border-slate-800 text-slate-100'
                      }`}
                    >
                      <p className="whitespace-pre-wrap">{m.content}</p>
                    </div>
                  </div>
                ))
              )}
              {sending && <p className="text-indigo-300 animate-pulse">FinPulse AI Support is typing...</p>}
            </div>

            {draft && (
              <div className="rounded-2xl bg-slate-900 border border-indigo-500/40 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-white flex items-center gap-1.5">
                    <MessageSquarePlus className="w-3.5 h-3.5 text-indigo-400" />
                    Confirm Feedback Submission
                  </span>
                  <button
                    type="button"
                    onClick={() => setDraft(null)}
                    className="text-[11px] text-slate-400 cursor-pointer"
                  >
                    Dismiss
                  </button>
                </div>

                {duplicate && (
                  <div className="p-2.5 rounded-xl bg-amber-950/40 border border-amber-500/35 space-y-1.5 text-[11px] text-amber-200">
                    <div className="font-semibold flex items-center gap-1">
                      <AlertCircle className="w-3 h-3" />
                      Similar request: {duplicate.requestNumber} ({duplicate.title})
                    </div>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleConfirmFeedback(duplicate.id)}
                      className="w-full py-2 rounded-lg bg-amber-500 text-slate-950 font-bold flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <ThumbsUp className="w-3 h-3" />
                      <span>+1 Support Existing ({duplicate.supporterCount})</span>
                    </button>
                  </div>
                )}

                <input
                  type="text"
                  value={draft.title}
                  onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                  placeholder="Title"
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                />
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={draft.category}
                    onChange={(e) =>
                      setDraft({ ...draft, category: e.target.value as FeedbackCategory })
                    }
                    className="px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  >
                    <option value="feature_request">Feature</option>
                    <option value="bug">Bug</option>
                    <option value="android">Android</option>
                    <option value="ui_ux">UI / UX</option>
                    <option value="performance">Performance</option>
                  </select>
                  <select
                    value={draft.priority}
                    onChange={(e) =>
                      setDraft({ ...draft, priority: e.target.value as FeedbackPriority })
                    }
                    className="px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  >
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                    <option value="critical">Critical</option>
                  </select>
                </div>
                <textarea
                  rows={2}
                  value={draft.description}
                  onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                  placeholder="Describe details..."
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                />
                <button
                  type="button"
                  disabled={submitting || draft.title.trim().length < 4}
                  onClick={() => void handleConfirmFeedback()}
                  className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-bold cursor-pointer"
                >
                  {submitting ? 'Submitting...' : 'Confirm & Submit'}
                </button>
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSend();
              }}
              className="flex items-center gap-2"
            >
              <input
                type="text"
                maxLength={1200}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Ask FinPulse AI Support..."
                className="flex-1 px-3.5 py-2.5 rounded-2xl bg-slate-950 border border-slate-800 text-white placeholder-slate-500 focus:outline-hidden focus:border-indigo-500"
              />
              <button
                type="submit"
                disabled={sending || !input.trim()}
                aria-label="Send support message"
                className="w-11 h-11 rounded-2xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white flex items-center justify-center shrink-0 cursor-pointer"
              >
                <Send className="w-4 h-4" />
              </button>
            </form>
          </div>
        )}

        {tab === 'requests' && (
          <div className="space-y-3">
            {requests.length === 0 ? (
              <div className="p-6 rounded-2xl bg-slate-900 border border-slate-800 text-center text-slate-400">
                No suggestions or bug tickets submitted yet.
              </div>
            ) : (
              requests.map((r) => (
                <div
                  key={r.id}
                  className="rounded-2xl bg-slate-900 border border-slate-800 p-3.5 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-bold text-indigo-400">{r.requestNumber}</span>
                    <span className="px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 text-[10px] font-bold uppercase">
                      {r.status.replace('_', ' ')}
                    </span>
                  </div>
                  <p className="font-semibold text-white">{r.title}</p>
                  <p className="text-[11px] text-slate-400">{r.description}</p>
                  {r.adminResponse && (
                    <div className="p-2.5 rounded-xl bg-slate-950 border border-indigo-500/30 text-[11px] text-indigo-200 flex items-start gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5 text-indigo-400 shrink-0 mt-0.5" />
                      <span>{r.adminResponse}</span>
                    </div>
                  )}
                  <div className="flex gap-1.5 pt-1">
                    <input
                      type="text"
                      value={detailDrafts[r.id] || ''}
                      onChange={(e) =>
                        setDetailDrafts((prev) => ({ ...prev, [r.id]: e.target.value }))
                      }
                      placeholder="Add more details..."
                      className="flex-1 px-3 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-[11px] text-white"
                    />
                    <button
                      type="button"
                      disabled={detailBusyId === r.id || !(detailDrafts[r.id] || '').trim()}
                      onClick={() => void handleAddDetail(r.id)}
                      className="px-3 py-1.5 rounded-xl bg-slate-800 text-white text-[11px] font-semibold cursor-pointer"
                    >
                      Add
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </MobileBottomSheet>
  );
};
