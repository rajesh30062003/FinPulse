import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Lock,
  Mail,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { BrandMark } from '../components/BrandMark';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import type {
  AdminFeedbackMetrics,
  FeedbackPriority,
  FeedbackStatus,
  IImprovementRequest,
} from '../types/support';

export const AdminFeedbackView: React.FC = () => {
  const { user } = useAuth();
  const [metrics, setMetrics] = useState<AdminFeedbackMetrics | null>(null);
  const [items, setItems] = useState<IImprovementRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [priorityFilter, setPriorityFilter] = useState('all');
  const [sortBy, setSortBy] = useState('date_desc');

  const [selected, setSelected] = useState<IImprovementRequest | null>(null);
  const [editStatus, setEditStatus] = useState<FeedbackStatus>('new');
  const [editPriority, setEditPriority] = useState<FeedbackPriority>('medium');
  const [editNotes, setEditNotes] = useState('');
  const [editResponse, setEditResponse] = useState('');
  const [notifyUser, setNotifyUser] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  const [testingEmail, setTestingEmail] = useState(false);
  const [emailTestBanner, setEmailTestBanner] = useState<{ ok: boolean; msg: string } | null>(null);

  const loadFeedback = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await api.getAdminFeedback({
        search: search || undefined,
        status: statusFilter,
        category: categoryFilter,
        priority: priorityFilter,
        sortBy,
      });
      setMetrics(res.metrics);
      setItems(res.items || []);
      if (selected) {
        const updated = (res.items || []).find((i) => i.id === selected.id);
        if (updated) setSelected(updated);
      }
    } catch (err: any) {
      setError(err?.message || 'Access denied or failed to load feedback dashboard.');
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter, categoryFilter, priorityFilter, sortBy, selected?.id]);

  useEffect(() => {
    if (user?.isAdmin) {
      void loadFeedback();
    } else {
      setLoading(false);
      setError('Administrator authorization required to access User Feedback & Improvements.');
    }
  }, [user?.isAdmin, loadFeedback]);

  const selectItem = (item: IImprovementRequest) => {
    setSelected(item);
    setEditStatus(item.status);
    setEditPriority(item.priority);
    setEditNotes(item.adminNotes || '');
    setEditResponse(item.adminResponse || '');
    setSaveMessage(null);
  };

  const applyUpdate = async (overrideStatus?: FeedbackStatus) => {
    if (!selected || saving) return;
    const nextStatus = overrideStatus ?? editStatus;
    try {
      setSaving(true);
      setSaveMessage(null);
      const res = await api.updateAdminFeedback(selected.id, {
        status: nextStatus,
        priority: editPriority,
        adminNotes: editNotes,
        adminResponse: editResponse,
        notifyUser,
      });
      setSelected(res.request);
      setEditStatus(res.request.status);
      setItems((prev) => prev.map((x) => (x.id === res.request.id ? res.request : x)));
      setSaveMessage(
        `Updated ${res.request.requestNumber} to ${res.request.status}.` +
          (res.userEmailResult?.sent ? ' Submitter notified via email.' : '')
      );
      void loadFeedback();
    } catch (err: any) {
      setSaveMessage(err?.message || 'Update failed.');
    } finally {
      setSaving(false);
    }
  };

  const handleTestSupportEmail = async () => {
    try {
      setTestingEmail(true);
      setEmailTestBanner(null);
      const res = await api.testAdminSupportEmail();
      setEmailTestBanner({
        ok: true,
        msg: `Test email sent via ${res.provider.toUpperCase()} to ${res.recipientMasked || 'support inbox'} (ID: ${res.messageId})`,
      });
    } catch (err: any) {
      setEmailTestBanner({
        ok: false,
        msg: err?.message || 'Support email test delivery failed.',
      });
    } finally {
      setTestingEmail(false);
    }
  };

  if (!user?.isAdmin) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-16 text-center space-y-3">
        <Lock className="w-10 h-10 text-red-500 mx-auto" />
        <h1 className="font-display text-xl font-bold text-slate-900 dark:text-white">
          Administrator Access Required
        </h1>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          This dashboard is restricted to authorized FinPulse administrators.
        </p>
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto px-4 lg:px-8 py-6 space-y-6">
      {/* Header */}
      <div className="rounded-2xl bg-gradient-to-br from-slate-900 via-[#081437] to-slate-900 border border-slate-800 p-6 text-white flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-start gap-4">
          <BrandMark size="lg" />
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-display text-xl font-bold">
                User Feedback &amp; Improvements
              </h1>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/30 text-[11px] font-semibold text-emerald-300">
                <ShieldCheck className="w-3 h-3" />
                Admin Only
              </span>
            </div>
            <p className="text-xs text-slate-300">
              Review AI-detected product suggestions, manage statuses/priorities, audit changes, and test support inbox email delivery.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap gap-2 shrink-0">
          <button
            type="button"
            disabled={testingEmail}
            onClick={() => void handleTestSupportEmail()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 disabled:opacity-50 text-xs font-semibold cursor-pointer"
          >
            <Mail className="w-3.5 h-3.5" />
            <span>{testingEmail ? 'Sending Test...' : 'Test Support Email'}</span>
          </button>
          <button
            type="button"
            onClick={() => void api.exportAdminFeedbackCsv().catch((e) => alert(e.message))}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export CSV</span>
          </button>
          <button
            type="button"
            onClick={() => void loadFeedback()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {emailTestBanner && (
        <div
          className={`p-3.5 rounded-xl border text-xs flex items-center gap-2 ${
            emailTestBanner.ok
              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
              : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-800 text-red-700 dark:text-red-300'
          }`}
        >
          {emailTestBanner.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <ShieldAlert className="w-4 h-4 shrink-0" />}
          <span>{emailTestBanner.msg}</span>
        </div>
      )}

      {error && (
        <div className="p-4 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {/* Metrics Grid */}
      {metrics && (
        <div className="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-9 gap-2.5 text-center">
          {[
            { label: 'Total', val: metrics.total },
            { label: 'New', val: metrics.new },
            { label: 'Under Review', val: metrics.underReview },
            { label: 'Planned', val: metrics.planned },
            { label: 'In Progress', val: metrics.inProgress },
            { label: 'Completed', val: metrics.completed },
            { label: 'Rejected', val: metrics.rejected },
            { label: 'Bugs', val: metrics.bugs },
            { label: 'Features', val: metrics.features },
          ].map((m) => (
            <div
              key={m.label}
              className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
            >
              <div className="font-mono text-lg font-extrabold text-slate-900 dark:text-white">
                {m.val}
              </div>
              <div className="text-[10px] font-semibold text-slate-500 uppercase mt-0.5">
                {m.label}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Filters */}
      <div className="grid grid-cols-1 sm:grid-cols-5 gap-3 bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800 text-xs">
        <div className="sm:col-span-2 relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search title, ID, user, module..."
            className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
        >
          <option value="all">All Statuses</option>
          <option value="new">New</option>
          <option value="under_review">Under Review</option>
          <option value="planned">Planned</option>
          <option value="in_progress">In Progress</option>
          <option value="completed">Completed</option>
          <option value="rejected">Rejected</option>
        </select>
        <select
          value={priorityFilter}
          onChange={(e) => setPriorityFilter(e.target.value)}
          className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
        >
          <option value="all">All Priorities</option>
          <option value="critical">Critical</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
        </select>
        <select
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value)}
          className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
        >
          <option value="date_desc">Newest First</option>
          <option value="date_asc">Oldest First</option>
          <option value="priority">Highest Priority</option>
          <option value="status">By Status</option>
          <option value="supporters">Most Supported</option>
        </select>
      </div>

      {/* Category Filter Pills */}
      <div className="flex flex-wrap gap-2 text-xs">
        {[
          'all',
          'feature_request',
          'bug',
          'ui_ux',
          'android',
          'performance',
          'calculation',
          'security',
        ].map((cat) => (
          <button
            key={cat}
            type="button"
            onClick={() => setCategoryFilter(cat)}
            className={`px-3 py-1 rounded-full font-medium capitalize cursor-pointer ${
              categoryFilter === cat
                ? 'bg-blue-600 text-white'
                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
            }`}
          >
            {cat.replace('_', ' ')}
          </button>
        ))}
      </div>

      {/* Split Table & Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 space-y-3">
          {items.length === 0 ? (
            <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-10 text-center text-xs text-slate-500">
              No improvement requests match current filters.
            </div>
          ) : (
            items.map((req) => (
              <button
                key={req.id}
                type="button"
                onClick={() => selectItem(req)}
                className={`w-full text-left p-4 rounded-2xl border transition-colors cursor-pointer space-y-2 ${
                  selected?.id === req.id
                    ? 'bg-blue-50/60 dark:bg-blue-950/30 border-blue-500'
                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-blue-400/50'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-bold text-blue-600 dark:text-blue-400">
                      {req.requestNumber}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 font-semibold uppercase">
                      {req.status.replace('_', ' ')}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 font-semibold uppercase">
                      {req.priority}
                    </span>
                  </div>
                  <span className="inline-flex items-center gap-1 font-mono text-slate-500">
                    <Users className="w-3 h-3" />
                    {req.supporterCount}
                  </span>
                </div>
                <h3 className="font-display font-bold text-sm text-slate-900 dark:text-white">
                  {req.title}
                </h3>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                  <span>
                    {req.userDisplayName} (<code className="font-mono">{req.userId}</code>) · {req.affectedModule}
                  </span>
                  <span className="font-mono uppercase">{req.source} · {req.createdAt.slice(0, 10)}</span>
                </div>
              </button>
            ))
          )}
        </div>

        {/* Admin Inspector Panel */}
        <div className="lg:col-span-5">
          {selected ? (
            <div className="sticky top-20 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-mono font-bold text-blue-600 dark:text-blue-400">
                  {selected.requestNumber} · {selected.id}
                </span>
                <span className="font-mono uppercase text-[11px] text-slate-400">
                  {selected.source}
                </span>
              </div>

              <div>
                <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
                  {selected.title}
                </h2>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  By {selected.userDisplayName} (Internal User ID: <code>{selected.userId}</code>) · Module: {selected.affectedModule} · Supporters: {selected.supporterCount}
                </p>
              </div>

              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 whitespace-pre-wrap leading-relaxed text-slate-700 dark:text-slate-300">
                {selected.description}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1">Status</label>
                  <select
                    value={editStatus}
                    onChange={(e) => setEditStatus(e.target.value as FeedbackStatus)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                  >
                    <option value="new">New</option>
                    <option value="under_review">Under Review</option>
                    <option value="planned">Planned</option>
                    <option value="in_progress">In Progress</option>
                    <option value="completed">Completed</option>
                    <option value="rejected">Rejected</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">Priority</label>
                  <select
                    value={editPriority}
                    onChange={(e) => setEditPriority(e.target.value as FeedbackPriority)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                  >
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                    <option value="critical">Critical</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-semibold mb-1">Internal Admin Notes (Private)</label>
                <textarea
                  rows={2}
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                />
              </div>

              <div>
                <label className="block font-semibold mb-1">
                  User-Facing Response / Rejection Explanation
                </label>
                <textarea
                  rows={2}
                  value={editResponse}
                  onChange={(e) => setEditResponse(e.target.value)}
                  placeholder="Visible to submitter (required when rejecting)..."
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                />
              </div>

              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={notifyUser}
                  onChange={(e) => setNotifyUser(e.target.checked)}
                />
                <span>Email submitter on status update (if verified &amp; consented)</span>
              </label>

              {saveMessage && (
                <div className="p-2.5 rounded-lg bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-200">
                  {saveMessage}
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void applyUpdate()}
                  className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold cursor-pointer"
                >
                  Save Changes
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void applyUpdate('planned')}
                  className="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold cursor-pointer"
                >
                  Mark Planned
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void applyUpdate('completed')}
                  className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer"
                >
                  Mark Completed
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void applyUpdate('rejected')}
                  className="px-3 py-2 rounded-xl bg-red-600 hover:bg-red-500 text-white font-semibold cursor-pointer"
                >
                  Reject
                </button>
              </div>

              {selected.auditTrail && selected.auditTrail.length > 0 && (
                <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-1">
                  <div className="font-semibold text-slate-500 uppercase text-[10px]">
                    Audit Trail
                  </div>
                  <div className="max-h-28 overflow-y-auto space-y-1 text-[11px] text-slate-500">
                    {selected.auditTrail.map((a, idx) => (
                      <div key={idx}>
                        <span className="font-mono">{a.timestamp.slice(0, 16)}</span> · {a.actorName}: {a.action}
                        {a.toStatus ? ` → ${a.toStatus}` : ''}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-8 text-center text-xs text-slate-500">
              Select any submission on the left to review details, update status/priority, or export CSV.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
