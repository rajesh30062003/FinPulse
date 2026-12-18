import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardList,
  HelpCircle,
  LifeBuoy,
  MessageSquarePlus,
  RefreshCw,
  Send,
  ShieldAlert,
  Sparkles,
  ThumbsUp,
  Trash2,
} from 'lucide-react';
import { BrandMark } from '../components/BrandMark';
import { api } from '../services/api';
import type {
  DuplicateCandidateSummary,
  FeedbackCategory,
  FeedbackPriority,
  FeedbackStatus,
  IImprovementRequest,
  ISupportMessage,
  SuggestedFeedbackDraft,
  SupportStatusResponse,
} from '../types/support';

const HELP_TOPICS = [
  'Why is my email OTP verification failing?',
  'How do bank transfers and cash wallet adjustments work?',
  'How are Fixed Deposit maturity & compounding calculated?',
  'How do I pay a Credit Card bill?',
  'How do I update the FinPulse Android app and enable notifications?',
  'Please add PDF transaction export.',
];

const STATUS_BADGE: Record<FeedbackStatus, { label: string; cls: string }> = {
  new: { label: 'New', cls: 'bg-blue-500/15 text-blue-600 dark:text-blue-300 border-blue-500/30' },
  under_review: { label: 'Under Review', cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30' },
  planned: { label: 'Planned', cls: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30' },
  in_progress: { label: 'In Progress', cls: 'bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/30' },
  completed: { label: 'Completed', cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30' },
  rejected: { label: 'Closed / Not Planned', cls: 'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30' },
};

export const SupportView: React.FC = () => {
  const [subTab, setSubTab] = useState<'chat' | 'my-requests'>('chat');
  const [statusInfo, setStatusInfo] = useState<SupportStatusResponse | null>(null);
  const [messages, setMessages] = useState<ISupportMessage[]>([]);
  const [myRequests, setMyRequests] = useState<IImprovementRequest[]>([]);
  const [loadingInit, setLoadingInit] = useState(true);

  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [lastFailedInput, setLastFailedInput] = useState<string | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);

  // Explicit user confirmation draft for detected suggestions / manual ticket submission
  const [draft, setDraft] = useState<SuggestedFeedbackDraft | null>(null);
  const [duplicate, setDuplicate] = useState<DuplicateCandidateSummary | null>(null);
  const [submittingFeedback, setSubmittingFeedback] = useState(false);
  const [feedbackNotice, setFeedbackNotice] = useState<string | null>(null);

  // Appending details to own request
  const [detailDrafts, setDetailDrafts] = useState<Record<string, string>>({});
  const [detailBusyId, setDetailBusyId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      setLoadingInit(true);
      const [st, conv, mine] = await Promise.all([
        api.getSupportStatus().catch(() => null),
        api.getSupportConversation().catch(() => ({ messages: [] })),
        api.getMyFeedback().catch(() => ({ items: [] })),
      ]);
      if (st) setStatusInfo(st);
      setMessages(conv.messages || []);
      setMyRequests(mine.items || []);
    } finally {
      setLoadingInit(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSend = async (preset?: string) => {
    const q = (preset ?? input).trim();
    if (!q || sending) return;

    if (!preset) setInput('');
    setChatError(null);
    setLastFailedInput(null);
    setFeedbackNotice(null);
    setSending(true);

    try {
      const res = await api.sendSupportChat(q);
      setMessages(res.conversation);
      if (res.suggestionDraft) {
        setDraft(res.suggestionDraft);
        setDuplicate(res.duplicateCandidate);
      } else {
        setDraft(null);
        setDuplicate(null);
      }
    } catch (err: any) {
      setChatError(err?.message || 'Unable to reach FinPulse AI Support right now.');
      setLastFailedInput(q);
    } finally {
      setSending(false);
    }
  };

  const handleConfirmFeedback = async (linkToExistingId?: string) => {
    if (!draft || submittingFeedback) return;
    try {
      setSubmittingFeedback(true);
      const res = await api.submitFeedback({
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
      setFeedbackNotice(
        res.linkedToDuplicate
          ? `Linked your support to existing request ${res.request.requestNumber} ("${res.request.title}").`
          : `Feedback submitted cleanly as ${res.request.requestNumber} ("${res.request.title}"). Note: submitting feedback logs it for review and does not guarantee implementation.`
      );
      const mine = await api.getMyFeedback();
      setMyRequests(mine.items || []);
    } catch (err: any) {
      setChatError(err?.message || 'Failed to submit feedback.');
    } finally {
      setSubmittingFeedback(false);
    }
  };

  const openManualTicketForm = () => {
    setDraft({
      title: '',
      description: lastFailedInput || '',
      originalMessage: lastFailedInput || '',
      category: 'feature_request',
      priority: 'medium',
      affectedModule: 'General',
      isAmbiguous: false,
    });
    setDuplicate(null);
  };

  const handleAddDetails = async (reqId: string) => {
    const text = (detailDrafts[reqId] || '').trim();
    if (!text || detailBusyId) return;
    try {
      setDetailBusyId(reqId);
      const res = await api.addFeedbackDetails(reqId, text);
      setMyRequests((prev) => prev.map((r) => (r.id === reqId ? res.request : r)));
      setDetailDrafts((prev) => ({ ...prev, [reqId]: '' }));
    } catch (err: any) {
      alert(err?.message || 'Failed to add additional details');
    } finally {
      setDetailBusyId(null);
    }
  };

  return (
    <div className="max-w-6xl mx-auto px-4 lg:px-8 py-6 space-y-6">
      {/* Hero Header */}
      <div className="rounded-2xl bg-gradient-to-br from-slate-900 via-[#081437] to-slate-900 border border-slate-800 p-6 text-white flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-xl">
        <div className="flex items-start gap-4">
          <BrandMark size="lg" />
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-display text-xl font-bold tracking-tight">
                FinPulse AI Support
              </h1>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-blue-500/20 border border-blue-400/30 text-[11px] font-semibold text-blue-300">
                <LifeBuoy className="w-3 h-3" />
                Help &amp; Product Feedback
              </span>
              {statusInfo?.model && (
                <span className="px-2 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-[10px] font-mono text-slate-300">
                  {statusInfo.model}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-300 max-w-2xl leading-relaxed">
              Ask grounded questions about FinPulse accounts, OTP login, transfers, FDs, budgets, or Android updates — or confirm improvement suggestions straight to our engineering queue.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            setSubTab('chat');
            openManualTicketForm();
          }}
          className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shrink-0 cursor-pointer transition-colors"
        >
          <MessageSquarePlus className="w-4 h-4" />
          <span>Submit Ticket / Suggestion</span>
        </button>
      </div>

      {/* Safety Notice */}
      <div className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 px-4 py-3 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
        <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
        <span>
          {statusInfo?.disclaimer ||
            "FinPulse AI Support answers using verified FinPulse documentation. Relevant support messages are processed by Google's Gemini API (encrypted in transit via TLS and stored with AES-256-GCM; this chat is not end-to-end encrypted). Do not share OTPs, passwords, emails, phones, or card/account numbers. Submitting a suggestion does not guarantee implementation."}
        </span>
      </div>

      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setSubTab('chat')}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer transition-colors ${
              subTab === 'chat'
                ? 'bg-blue-600 text-white'
                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
            }`}
          >
            <HelpCircle className="w-3.5 h-3.5" />
            <span>AI Help &amp; Support Chat</span>
          </button>
          <button
            type="button"
            onClick={() => setSubTab('my-requests')}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer transition-colors ${
              subTab === 'my-requests'
                ? 'bg-blue-600 text-white'
                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
            }`}
          >
            <ClipboardList className="w-3.5 h-3.5" />
            <span>My Submitted Suggestions ({myRequests.length})</span>
          </button>
        </div>

        {subTab === 'chat' && messages.length > 0 && (
          <button
            type="button"
            onClick={() => void api.clearSupportConversation().then(() => setMessages([]))}
            className="inline-flex items-center gap-1.5 text-xs text-slate-500 hover:text-red-500 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Clear Chat History</span>
          </button>
        )}
      </div>

      {feedbackNotice && (
        <div className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-800 dark:text-emerald-200 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
          <span>{feedbackNotice}</span>
        </div>
      )}

      {/* TAB 1: SUPPORT CHAT */}
      {subTab === 'chat' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-8 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden flex flex-col">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 flex flex-wrap gap-2">
              {HELP_TOPICS.map((topic) => (
                <button
                  key={topic}
                  type="button"
                  disabled={sending}
                  onClick={() => void handleSend(topic)}
                  className="px-3 py-1 rounded-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-blue-500 text-[11px] font-medium text-slate-700 dark:text-slate-300 cursor-pointer transition-colors"
                >
                  {topic}
                </button>
              ))}
            </div>

            <div className="p-4 space-y-3 min-h-[280px] max-h-[460px] overflow-y-auto">
              {loadingInit ? (
                <div className="text-xs text-slate-500 animate-pulse">Loading support session...</div>
              ) : messages.length === 0 ? (
                <div className="py-12 text-center space-y-2 text-xs text-slate-500">
                  <Sparkles className="w-6 h-6 text-blue-500 mx-auto" />
                  <p className="font-semibold text-slate-700 dark:text-slate-200">
                    Welcome to FinPulse AI Support
                  </p>
                  <p className="max-w-md mx-auto">
                    Ask how to use any FinPulse feature, troubleshoot Android/OTP issues, or describe an improvement you would like added.
                  </p>
                </div>
              ) : (
                messages.map((m) => (
                  <div
                    key={m.id}
                    className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      className={`max-w-[85%] rounded-2xl px-4 py-3 text-xs leading-relaxed space-y-1.5 ${
                        m.role === 'user'
                          ? 'bg-blue-600 text-white'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      <p className="whitespace-pre-wrap">{m.content}</p>
                      {m.role === 'assistant' && m.escalateToHuman && (
                        <div className="pt-1.5 border-t border-slate-200/70 dark:border-slate-700 flex flex-wrap items-center gap-2 text-[11px]">
                          <span className="text-amber-600 dark:text-amber-300 font-semibold">
                            Human escalation: rjrajeshpal30@gmail.com
                          </span>
                          <button
                            type="button"
                            onClick={openManualTicketForm}
                            className="underline text-blue-600 dark:text-blue-400 font-semibold cursor-pointer"
                          >
                            Submit Support Ticket
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                ))
              )}

              {sending && (
                <div className="text-xs text-blue-500 animate-pulse">
                  FinPulse AI Support is checking FinPulse docs...
                </div>
              )}
            </div>

            {chatError && (
              <div className="mx-4 mb-3 p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-xs text-red-700 dark:text-red-300 flex flex-wrap items-center justify-between gap-2">
                <span>{chatError}</span>
                <div className="flex items-center gap-2">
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
                    onClick={openManualTicketForm}
                    className="font-semibold underline cursor-pointer"
                  >
                    Submit Ticket Without AI
                  </button>
                </div>
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSend();
              }}
              className="p-4 border-t border-slate-200 dark:border-slate-800 flex items-center gap-2"
            >
              <input
                type="text"
                maxLength={1200}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Ask a support question or describe an improvement idea..."
                className="flex-1 px-4 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-white focus:outline-hidden focus:border-blue-500"
              />
              <button
                type="submit"
                disabled={sending || !input.trim()}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Send</span>
              </button>
            </form>
          </div>

          {/* Right Panel: Explicit Improvement Request Confirmation / Ticket Form */}
          <div className="lg:col-span-4 space-y-4">
            {draft ? (
              <div className="rounded-2xl bg-white dark:bg-slate-900 border-2 border-indigo-500/40 p-5 space-y-3 shadow-lg">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-display text-sm font-bold text-slate-900 dark:text-white">
                    {draft.isAmbiguous
                      ? 'Confirm Improvement Suggestion?'
                      : 'Ready to Submit Feedback'}
                  </h2>
                  <button
                    type="button"
                    onClick={() => {
                      setDraft(null);
                      setDuplicate(null);
                    }}
                    className="text-[11px] text-slate-400 hover:text-slate-200 cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>

                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  {draft.isAmbiguous
                    ? 'Your message sounded like feedback or an issue. Review the extracted details and confirm if you want us to log it.'
                    : 'Review the classified suggestion below before saving it to the FinPulse product queue.'}
                </p>

                {duplicate && (
                  <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800 space-y-2 text-xs">
                    <div className="font-bold text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5" />
                      <span>Similar Request Found ({duplicate.requestNumber})</span>
                    </div>
                    <p className="text-[11px] text-amber-900 dark:text-amber-200">
                      &ldquo;{duplicate.title}&rdquo; · Status: <strong>{duplicate.status}</strong> ·{' '}
                      {duplicate.supporterCount} supporter(s)
                    </p>
                    <button
                      type="button"
                      disabled={submittingFeedback}
                      onClick={() => void handleConfirmFeedback(duplicate.id)}
                      className="w-full py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-semibold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <ThumbsUp className="w-3.5 h-3.5" />
                      <span>+1 Support Existing Request</span>
                    </button>
                  </div>
                )}

                <div className="space-y-2.5 text-xs">
                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Title
                    </label>
                    <input
                      type="text"
                      value={draft.title}
                      onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                      placeholder="Concise suggestion or bug title"
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Category
                      </label>
                      <select
                        value={draft.category}
                        onChange={(e) =>
                          setDraft({ ...draft, category: e.target.value as FeedbackCategory })
                        }
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                      >
                        <option value="feature_request">Feature Request</option>
                        <option value="ui_ux">UI / UX</option>
                        <option value="missing_functionality">Missing Feature</option>
                        <option value="bug">Bug / Error</option>
                        <option value="performance">Performance</option>
                        <option value="android">Android Issue</option>
                        <option value="security">Security</option>
                        <option value="calculation">Calculation</option>
                        <option value="other">Other</option>
                      </select>
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Priority
                      </label>
                      <select
                        value={draft.priority}
                        onChange={(e) =>
                          setDraft({ ...draft, priority: e.target.value as FeedbackPriority })
                        }
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                      >
                        <option value="low">Low</option>
                        <option value="medium">Medium</option>
                        <option value="high">High</option>
                        <option value="critical">Critical</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Affected Module
                    </label>
                    <input
                      type="text"
                      value={draft.affectedModule}
                      onChange={(e) => setDraft({ ...draft, affectedModule: e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Description
                    </label>
                    <textarea
                      rows={3}
                      value={draft.description}
                      onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                      placeholder="Describe the improvement or steps to reproduce..."
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
                    />
                  </div>

                  <button
                    type="button"
                    disabled={submittingFeedback || draft.title.trim().length < 4 || draft.description.trim().length < 8}
                    onClick={() => void handleConfirmFeedback()}
                    className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-semibold cursor-pointer"
                  >
                    {submittingFeedback ? 'Submitting...' : 'Confirm & Submit Feedback'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs">
                <h3 className="font-display font-bold text-sm text-slate-900 dark:text-white">
                  Automatic Suggestion Detection
                </h3>
                <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                  Mention a feature idea, bug, or UI friction in chat (e.g., <em>&ldquo;I want PDF transaction export&rdquo;</em> or <em>&ldquo;FD withdrawal screen is confusing&rdquo;</em>). FinPulse AI Support will extract a draft for your explicit confirmation before submitting.
                </p>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-[11px] text-slate-500">
                  Direct escalation email: <strong className="font-mono text-slate-700 dark:text-slate-300">rjrajeshpal30@gmail.com</strong>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: MY SUBMITTED SUGGESTIONS */}
      {subTab === 'my-requests' && (
        <div className="space-y-4">
          <div className="rounded-xl bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-4 py-3 text-xs text-slate-600 dark:text-slate-400">
            Track status updates on your own submitted suggestions. Note: Logged suggestions are evaluated by the FinPulse product team and are not guaranteed to be implemented.
          </div>

          {myRequests.length === 0 ? (
            <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-10 text-center text-xs text-slate-500">
              You have not submitted any improvement requests or bug reports yet.
            </div>
          ) : (
            myRequests.map((req) => {
              const badge = STATUS_BADGE[req.status] || STATUS_BADGE.new;
              return (
                <div
                  key={req.id}
                  className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-bold text-blue-600 dark:text-blue-400">
                          {req.requestNumber}
                        </span>
                        <span className={`px-2.5 py-0.5 rounded-full border text-[11px] font-semibold ${badge.cls}`}>
                          {badge.label}
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-[10px] font-mono uppercase text-slate-500">
                          {req.category.replace('_', ' ')} · {req.priority}
                        </span>
                      </div>
                      <h3 className="font-display font-bold text-sm text-slate-900 dark:text-white mt-1.5">
                        {req.title}
                      </h3>
                    </div>
                    <span className="text-[11px] font-mono text-slate-400">
                      {new Date(req.createdAt).toLocaleDateString('en-IN')} · {req.supporterCount} supporter(s)
                    </span>
                  </div>

                  <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    {req.description}
                  </p>

                  {req.adminResponse && (
                    <div className="p-3 rounded-xl bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900/50 text-xs text-blue-900 dark:text-blue-200">
                      <strong>Team Response:</strong> {req.adminResponse}
                    </div>
                  )}

                  {req.additionalDetails && req.additionalDetails.length > 0 && (
                    <div className="space-y-1 text-[11px] text-slate-500 border-t border-slate-100 dark:border-slate-800 pt-2">
                      {req.additionalDetails.map((d) => (
                        <p key={d.id}>
                          <span className="font-mono text-slate-400">
                            [{new Date(d.addedAt).toLocaleDateString('en-IN')}]
                          </span>{' '}
                          {d.message}
                        </p>
                      ))}
                    </div>
                  )}

                  <div className="flex items-center gap-2 pt-1">
                    <input
                      type="text"
                      value={detailDrafts[req.id] || ''}
                      onChange={(e) =>
                        setDetailDrafts((prev) => ({ ...prev, [req.id]: e.target.value }))
                      }
                      placeholder="Add additional details or steps..."
                      className="flex-1 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                    />
                    <button
                      type="button"
                      disabled={detailBusyId === req.id || !(detailDrafts[req.id] || '').trim()}
                      onClick={() => void handleAddDetails(req.id)}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-white text-xs font-semibold cursor-pointer"
                    >
                      {detailBusyId === req.id ? 'Saving...' : 'Add Details'}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
};
