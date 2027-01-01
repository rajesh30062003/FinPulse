import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  Lock,
  Mail,
  RefreshCw,
  Rocket,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  Users,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import type {
  AdminOverviewStats,
  AdminUserSummary,
  BroadcastAudienceGroup,
  IBroadcastEmailCampaign,
  IReleaseAnnouncementDraft,
} from '../types';

type AdminSectionTab = 'users' | 'broadcast' | 'releases';

export const AdminPanelView: React.FC = () => {
  const { user } = useAuth();
  const [section, setSection] = useState<AdminSectionTab>('users');
  const [overview, setOverview] = useState<AdminOverviewStats | null>(null);
  const [users, setUsers] = useState<AdminUserSummary[]>([]);
  const [campaigns, setCampaigns] = useState<IBroadcastEmailCampaign[]>([]);
  const [drafts, setDrafts] = useState<IReleaseAnnouncementDraft[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // OTP Account Deletion Modal
  const [deleteTarget, setDeleteTarget] = useState<AdminUserSummary | null>(null);
  const [deleteOtpSentTo, setDeleteOtpSentTo] = useState<string | null>(null);
  const [deleteOtp, setDeleteOtp] = useState('');
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deleting, setDeleting] = useState(false);

  // Broadcast Compose
  const [subject, setSubject] = useState('');
  const [bodyText, setBodyText] = useState('');
  const [audienceGroup, setAudienceGroup] = useState<BroadcastAudienceGroup>('all_verified');
  const [preview, setPreview] = useState<{
    subject: string;
    bodyHtml: string;
    recipientCount: number;
    sampleRecipients: Array<{ name: string; emailMasked: string }>;
  } | null>(null);
  const [sendingBroadcast, setSendingBroadcast] = useState(false);

  const loadAll = useCallback(async () => {
    if (!user?.isAdmin) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [ov, usrRes, campRes, draftRes] = await Promise.all([
        api.getAdminOverview(),
        api.getAdminUsers({ search: search || undefined }),
        api.getAdminBroadcastCampaigns(),
        api.getAdminReleaseDrafts(),
      ]);
      setOverview(ov);
      setUsers(usrRes.users || []);
      setCampaigns(campRes.campaigns || []);
      setDrafts(draftRes.drafts || []);
    } catch (err: any) {
      setError(err?.message || 'Administrator access required.');
    } finally {
      setLoading(false);
    }
  }, [user?.isAdmin, search]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  if (!user?.isAdmin) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-12 text-center space-y-3">
        <Lock className="w-10 h-10 text-rose-500 mx-auto" />
        <h1 className="text-lg font-bold text-slate-900 dark:text-white">
          Administrator Authorization Required
        </h1>
        <p className="text-xs text-slate-500">
          This protected administrative workspace is restricted to server-verified FinPulse administrators.
        </p>
      </div>
    );
  }

  const handleRequestDeletionOtp = async (target: AdminUserSummary) => {
    setDeleteTarget(target);
    setDeleteOtp('');
    setDeleteConfirmText('');
    setDeleteOtpSentTo(null);
    setError(null);
    try {
      setDeleting(true);
      const res = await api.requestAdminUserDeletionOtp(target.id);
      setDeleteOtpSentTo(res.otpRecipientMasked);
      setNotice(res.message);
    } catch (err: any) {
      setError(err?.message || 'Unable to send deletion OTP.');
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  };

  const handleConfirmDeletion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deleteTarget) return;
    try {
      setDeleting(true);
      setError(null);
      const res = await api.confirmAdminUserDeletion(deleteTarget.id, {
        otp: deleteOtp,
        confirmation: deleteConfirmText.trim(),
      });
      setNotice(res.message);
      setDeleteTarget(null);
      await loadAll();
    } catch (err: any) {
      setError(err?.message || 'Deletion confirmation failed.');
    } finally {
      setDeleting(false);
    }
  };

  const handlePreviewBroadcast = async () => {
    setError(null);
    try {
      const res = await api.previewAdminBroadcastEmail({ subject, bodyText, audienceGroup });
      setPreview(res);
    } catch (err: any) {
      setError(err?.message || 'Preview generation failed.');
    }
  };

  const handleSendBroadcast = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      setSendingBroadcast(true);
      const res = await api.sendAdminBroadcastEmail({ subject, bodyText, audienceGroup });
      setNotice(
        `Broadcast sent: ${res.campaign.counts.sent} delivered/sent, ${res.campaign.counts.failed} failed.`
      );
      setPreview(null);
      await loadAll();
    } catch (err: any) {
      setError(err?.message || 'Broadcast failed.');
    } finally {
      setSendingBroadcast(false);
    }
  };

  const handleRetryCampaign = async (campaignId: string) => {
    try {
      const res = await api.retryAdminBroadcastCampaign(campaignId);
      setNotice(
        `Retry completed: ${res.campaign.counts.sent} sent, ${res.campaign.counts.failed} failed.`
      );
      await loadAll();
    } catch (err: any) {
      setError(err?.message || 'Retry failed.');
    }
  };

  const handleApproveReleaseDraft = async (draft: IReleaseAnnouncementDraft) => {
    try {
      setError(null);
      await api.approveAdminReleaseDraft(draft.id, {
        confirmed: true,
        audienceGroup: 'verified_notifications_enabled',
      });
      setNotice(`Approved & broadcasted ${draft.platform} v${draft.version} release announcement.`);
      await loadAll();
    } catch (err: any) {
      setError(err?.message || 'Failed to approve release draft.');
    }
  };

  const handleRejectReleaseDraft = async (draftId: string) => {
    try {
      await api.rejectAdminReleaseDraft(draftId);
      setNotice('Release announcement draft rejected.');
      await loadAll();
    } catch (err: any) {
      setError(err?.message || 'Failed to reject release draft.');
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-6 h-6 text-blue-600" />
            <h1 className="font-display font-bold text-2xl text-slate-900 dark:text-white">
              FinPulse Admin Security &amp; Email Center
            </h1>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Strict RBAC &amp; OTP-protected operations · Personal financial records are never exposed.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadAll()}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {error && (
        <div role="alert" className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-300 dark:border-rose-700 text-xs text-rose-700 dark:text-rose-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div role="status" className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-300 dark:border-emerald-700 text-xs text-emerald-700 dark:text-emerald-200 flex items-center justify-between">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            {notice}
          </span>
          <button type="button" onClick={() => setNotice(null)} className="text-[11px] underline cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      {/* Aggregate Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {[
          { label: 'Total Users', value: overview?.totalUsers ?? 0 },
          { label: 'Public Users', value: overview?.publicUsers ?? 0 },
          { label: 'Admin Accounts', value: overview?.adminUsers ?? 0 },
          { label: 'Verified Accounts', value: overview?.verifiedUsers ?? 0 },
          { label: 'Locked / Suspended', value: overview?.lockedOrSuspendedUsers ?? 0 },
          { label: 'Soft-Deleted', value: overview?.deletedUsers ?? 0 },
        ].map((card) => (
          <div key={card.label} className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <span className="text-[11px] text-slate-500">{card.label}</span>
            <p className="text-xl font-bold font-mono text-slate-900 dark:text-white mt-1">{card.value}</p>
          </div>
        ))}
      </div>

      {/* Section Tabs */}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setSection('users')}
          className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer ${
            section === 'users'
              ? 'bg-blue-600 text-white'
              : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800'
          }`}
        >
          <Users className="w-4 h-4" />
          <span>Users &amp; Account Deletion</span>
        </button>
        <button
          type="button"
          onClick={() => setSection('broadcast')}
          className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer ${
            section === 'broadcast'
              ? 'bg-blue-600 text-white'
              : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800'
          }`}
        >
          <Mail className="w-4 h-4" />
          <span>Broadcast Email Center</span>
        </button>
        <button
          type="button"
          onClick={() => setSection('releases')}
          className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer ${
            section === 'releases'
              ? 'bg-blue-600 text-white'
              : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800'
          }`}
        >
          <Rocket className="w-4 h-4" />
          <span>
            Release Announcements (
            {drafts.filter((d) => d.status === 'pending_approval').length} pending)
          </span>
        </button>
      </div>

      {/* 1. Users Directory & OTP Deletion */}
      {section === 'users' && (
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search user name or email..."
                className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
              />
            </div>
            <span className="text-xs font-medium text-slate-500">
              Daily Deletion Quota ({overview?.dailyDeletionDateKey}):{' '}
              <strong className={overview?.dailyDeletionUsed ? 'text-rose-500' : 'text-emerald-600'}>
                {overview?.dailyDeletionUsed ? '1 / 1 Used Today' : '0 / 1 Available'}
              </strong>
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-slate-500">
                  <th className="py-2.5 px-3">Name</th>
                  <th className="py-2.5 px-3">Email</th>
                  <th className="py-2.5 px-3">Role</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                {users.map((u) => (
                  <tr key={u.id}>
                    <td className="py-2.5 px-3 font-semibold text-slate-900 dark:text-white">{u.name}</td>
                    <td className="py-2.5 px-3 font-mono text-slate-600 dark:text-slate-300">{u.email}</td>
                    <td className="py-2.5 px-3 capitalize">{u.role}</td>
                    <td className="py-2.5 px-3 capitalize">
                      {u.accountStatus} {u.isVerified ? '· Verified' : '· Unverified'}
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      {u.role !== 'admin' && u.accountStatus !== 'deleted' && (
                        <button
                          type="button"
                          disabled={Boolean(overview?.dailyDeletionUsed) || deleting}
                          onClick={() => void handleRequestDeletionOtp(u)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-40 text-white font-semibold cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Delete via OTP</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 2. Broadcast Email Center */}
      {section === 'broadcast' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <form
            onSubmit={handleSendBroadcast}
            className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 text-xs"
          >
            <h2 className="font-bold text-base text-slate-900 dark:text-white">Compose Broadcast Email</h2>
            <div>
              <label className="block font-semibold mb-1">Eligible Recipient Group</label>
              <select
                value={audienceGroup}
                onChange={(e) => setAudienceGroup(e.target.value as BroadcastAudienceGroup)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
              >
                <option value="all_verified">All Verified Active Users</option>
                <option value="verified_notifications_enabled">Verified + Email Notifications Enabled</option>
                <option value="non_admin_verified">Verified Public Users Only</option>
                <option value="admins_only">Administrators Only</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold mb-1">Email Subject</label>
              <input
                type="text"
                required
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Important FinPulse Security & Feature Update"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">Email Message Body</label>
              <textarea
                rows={6}
                required
                value={bodyText}
                onChange={(e) => setBodyText(e.target.value)}
                placeholder="Write announcement details..."
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
              />
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handlePreviewBroadcast()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 font-semibold cursor-pointer"
              >
                <Eye className="w-3.5 h-3.5" />
                <span>Preview Email</span>
              </button>
              <button
                type="submit"
                disabled={sendingBroadcast}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{sendingBroadcast ? 'Sending...' : 'Send Broadcast'}</span>
              </button>
            </div>
            {preview && (
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 space-y-2">
                <p className="font-semibold">
                  Preview Ready · {preview.recipientCount} eligible recipient(s)
                </p>
                <div
                  className="rounded-lg bg-white p-3 text-slate-900 border border-slate-200 text-xs"
                  dangerouslySetInnerHTML={{ __html: preview.bodyHtml }}
                />
              </div>
            )}
          </form>

          <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs">
            <h2 className="font-bold text-base text-slate-900 dark:text-white">Campaign Delivery History</h2>
            {campaigns.length === 0 ? (
              <p className="text-slate-500">No broadcasts sent yet.</p>
            ) : (
              <div className="space-y-3 max-h-[460px] overflow-y-auto">
                {campaigns.map((c) => (
                  <div key={c.id} className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-bold text-slate-900 dark:text-white">{c.subject}</p>
                        <p className="text-[11px] text-slate-500">
                          {c.createdAt.slice(0, 16).replace('T', ' ')} · {c.audienceGroup}
                        </p>
                      </div>
                      {c.counts.failed > 0 && (
                        <button
                          type="button"
                          onClick={() => void handleRetryCampaign(c.id)}
                          className="px-2.5 py-1 rounded-lg bg-amber-500 text-slate-950 font-semibold cursor-pointer"
                        >
                          Retry Failed ({c.counts.failed})
                        </button>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2 text-[11px]">
                      <span>Queued: {c.counts.queued}</span>
                      <span className="text-emerald-600 font-semibold">Sent: {c.counts.sent}</span>
                      <span className="text-blue-600">Delivered: {c.counts.delivered}</span>
                      <span className="text-rose-600 font-semibold">Failed: {c.counts.failed}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 3. Release Announcement Drafts */}
      {section === 'releases' && (
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 text-xs">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="font-bold text-base text-slate-900 dark:text-white">
                Release Announcement Drafts (Admin Approval Required)
              </h2>
              <p className="text-slate-500">
                Drafts never broadcast automatically until explicitly approved by an administrator.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void api.detectAdminReleaseDrafts().then(() => loadAll())}
              className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-semibold cursor-pointer"
            >
              Scan Latest Releases
            </button>
          </div>
          {drafts.length === 0 ? (
            <p className="text-slate-500">No release drafts detected.</p>
          ) : (
            <div className="space-y-3">
              {drafts.map((d) => (
                <div key={d.id} className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="px-2 py-0.5 rounded bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 font-semibold uppercase text-[10px]">
                        {d.platform} v{d.version} · {d.status.replace(/_/g, ' ')}
                      </span>
                      <h3 className="font-bold text-sm text-slate-900 dark:text-white mt-1">{d.subject}</h3>
                    </div>
                    {d.status === 'pending_approval' && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleApproveReleaseDraft(d)}
                          className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer"
                        >
                          Approve &amp; Broadcast
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRejectReleaseDraft(d.id)}
                          className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 cursor-pointer"
                        >
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                  <pre className="whitespace-pre-wrap font-sans text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/60 p-3 rounded-lg">
                    {d.bodyText}
                  </pre>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Account Deletion OTP Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/75 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-rose-500/40 p-5 shadow-2xl space-y-4 text-xs">
            <h2 className="font-bold text-base text-rose-600 dark:text-rose-400">
              Confirm Account Soft-Delete &amp; Anonymization
            </h2>
            <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
              Target: <strong>{deleteTarget.name}</strong> ({deleteTarget.email}).{' '}
              {deleteOtpSentTo
                ? `6-digit confirmation OTP dispatched to ${deleteOtpSentTo}.`
                : 'Sending verification OTP to administrator email...'}
            </p>
            <form onSubmit={handleConfirmDeletion} className="space-y-3">
              <div>
                <label className="block font-semibold mb-1">6-Digit Admin Confirmation OTP</label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  value={deleteOtp}
                  onChange={(e) => setDeleteOtp(e.target.value.replace(/\D/g, ''))}
                  placeholder="123456"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono text-sm tracking-widest"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Type DELETE_USER to confirm</label>
                <input
                  type="text"
                  required
                  value={deleteConfirmText}
                  onChange={(e) => setDeleteConfirmText(e.target.value)}
                  placeholder="DELETE_USER"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setDeleteTarget(null)}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={deleting}
                  className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-semibold cursor-pointer"
                >
                  {deleting ? 'Processing...' : 'Verify OTP & Soft-Delete'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
