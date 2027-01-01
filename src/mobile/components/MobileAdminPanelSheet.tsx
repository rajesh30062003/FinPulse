import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Mail,
  RefreshCw,
  Rocket,
  ShieldCheck,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { useMobileAuth } from '../context/MobileAuthContext';
import { mobileFinancialService } from '../services/mobileFinancialService';
import type {
  AdminOverviewStats,
  AdminUserSummary,
  BroadcastAudienceGroup,
  IBroadcastEmailCampaign,
  IReleaseAnnouncementDraft,
} from '../../types';

interface MobileAdminPanelSheetProps {
  isOpen: boolean;
  onClose: () => void;
}

export const MobileAdminPanelSheet: React.FC<MobileAdminPanelSheetProps> = ({
  isOpen,
  onClose,
}) => {
  const { user } = useMobileAuth();
  const [tab, setTab] = useState<'users' | 'broadcast' | 'releases'>('users');
  const [overview, setOverview] = useState<AdminOverviewStats | null>(null);
  const [users, setUsers] = useState<AdminUserSummary[]>([]);
  const [campaigns, setCampaigns] = useState<IBroadcastEmailCampaign[]>([]);
  const [drafts, setDrafts] = useState<IReleaseAnnouncementDraft[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<AdminUserSummary | null>(null);
  const [deleteOtp, setDeleteOtp] = useState('');
  const [deleteConfirm, setDeleteConfirm] = useState('');

  const [subject, setSubject] = useState('');
  const [bodyText, setBodyText] = useState('');
  const [audienceGroup, setAudienceGroup] = useState<BroadcastAudienceGroup>('all_verified');

  const loadAdminData = useCallback(async () => {
    if (!isOpen || !user?.isAdmin) return;
    setError(null);
    try {
      const [ov, usrRes, campRes, draftRes] = await Promise.all([
        mobileFinancialService.getAdminOverview(),
        mobileFinancialService.getAdminUsers(),
        mobileFinancialService.getAdminBroadcastCampaigns(),
        mobileFinancialService.getAdminReleaseDrafts(),
      ]);
      setOverview(ov);
      setUsers(usrRes.users || []);
      setCampaigns(campRes.campaigns || []);
      setDrafts(draftRes.drafts || []);
    } catch (err: any) {
      setError(err?.message || 'Admin access required.');
    }
  }, [isOpen, user?.isAdmin]);

  useEffect(() => {
    void loadAdminData();
  }, [loadAdminData]);

  if (!isOpen || !user?.isAdmin) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-end justify-center">
      <div className="w-full max-w-lg max-h-[92vh] rounded-t-3xl bg-[#0F172A] border-t border-slate-800 flex flex-col overflow-hidden text-slate-100">
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-indigo-400" />
            <div>
              <h2 className="font-display font-bold text-base text-white">Admin Control &amp; Email</h2>
              <p className="text-[11px] text-slate-400">Protected RBAC &amp; OTP Governance</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="p-2 rounded-xl bg-slate-800 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3 overflow-y-auto text-xs">
          {error && <div role="alert" className="p-3 rounded-xl bg-rose-950/60 border border-rose-500/35 text-rose-200">{error}</div>}
          {notice && (
            <div className="p-3 rounded-xl bg-emerald-950/60 border border-emerald-500/35 text-emerald-200 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{notice}</span>
            </div>
          )}

          <div className="grid grid-cols-3 gap-2">
            <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800 text-center">
              <p className="text-[10px] text-slate-400">Total Users</p>
              <p className="font-bold text-white font-mono">{overview?.totalUsers ?? 0}</p>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800 text-center">
              <p className="text-[10px] text-slate-400">Public</p>
              <p className="font-bold text-white font-mono">{overview?.publicUsers ?? 0}</p>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800 text-center">
              <p className="text-[10px] text-slate-400">Admins</p>
              <p className="font-bold text-white font-mono">{overview?.adminUsers ?? 0}</p>
            </div>
          </div>

          <div className="flex gap-1.5">
            {(
              [
                { id: 'users', label: 'Users', icon: Users },
                { id: 'broadcast', label: 'Broadcast', icon: Mail },
                { id: 'releases', label: 'Releases', icon: Rocket },
              ] as const
            ).map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`flex-1 py-2 rounded-xl font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
                  tab === id ? 'bg-indigo-600 text-white' : 'bg-slate-900 border border-slate-800 text-slate-400'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{label}</span>
              </button>
            ))}
          </div>

          {tab === 'users' && (
            <div className="space-y-2">
              {deleteTarget && (
                <div className="p-3 rounded-2xl bg-rose-950/40 border border-rose-500/40 space-y-2">
                  <p className="font-semibold text-rose-200">
                    Delete {deleteTarget.name} ({deleteTarget.email})
                  </p>
                  <input
                    type="text"
                    maxLength={6}
                    value={deleteOtp}
                    onChange={(e) => setDeleteOtp(e.target.value.replace(/\D/g, ''))}
                    placeholder="6-digit OTP"
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 font-mono"
                  />
                  <input
                    type="text"
                    value={deleteConfirm}
                    onChange={(e) => setDeleteConfirm(e.target.value)}
                    placeholder="Type DELETE_USER"
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 font-mono"
                  />
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        void mobileFinancialService
                          .confirmAdminUserDeletion(deleteTarget.id, { otp: deleteOtp, confirmation: deleteConfirm.trim() })
                          .then((res) => {
                            setNotice(res.message);
                            setDeleteTarget(null);
                            return loadAdminData();
                          })
                          .catch((e) => setError(e?.message || 'Delete failed'))
                      }
                      className="flex-1 py-2 rounded-xl bg-rose-600 text-white font-semibold cursor-pointer"
                    >
                      Verify &amp; Soft-Delete
                    </button>
                    <button type="button" onClick={() => setDeleteTarget(null)} className="px-3 py-2 rounded-xl bg-slate-800 cursor-pointer">
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {users.map((u) => (
                <div key={u.id} className="p-3 rounded-2xl bg-slate-900 border border-slate-800 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-bold text-white truncate">{u.name}</p>
                    <p className="text-[11px] text-slate-400 font-mono truncate">{u.email}</p>
                    <p className="text-[10px] text-slate-500 capitalize">{u.role} · {u.accountStatus}</p>
                  </div>
                  {u.role !== 'admin' && u.accountStatus !== 'deleted' && (
                    <button
                      type="button"
                      disabled={Boolean(overview?.dailyDeletionUsed)}
                      onClick={() =>
                        void mobileFinancialService
                          .requestAdminUserDeletionOtp(u.id)
                          .then((r) => {
                            setDeleteTarget(u);
                            setNotice(r.message);
                          })
                          .catch((e) => setError(e?.message || 'OTP request failed'))
                      }
                      className="p-2 rounded-xl bg-rose-600/80 disabled:opacity-40 text-white cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {tab === 'broadcast' && (
            <div className="space-y-3">
              <div className="p-3 rounded-2xl bg-slate-900 border border-slate-800 space-y-2">
                <select
                  value={audienceGroup}
                  onChange={(e) => setAudienceGroup(e.target.value as BroadcastAudienceGroup)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800"
                >
                  <option value="all_verified">All Verified Users</option>
                  <option value="verified_notifications_enabled">Notifications Enabled</option>
                  <option value="non_admin_verified">Public Users Only</option>
                  <option value="admins_only">Admins Only</option>
                </select>
                <input
                  type="text"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder="Broadcast subject"
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800"
                />
                <textarea
                  rows={4}
                  value={bodyText}
                  onChange={(e) => setBodyText(e.target.value)}
                  placeholder="Email message body..."
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800"
                />
                <button
                  type="button"
                  onClick={() =>
                    void mobileFinancialService
                      .sendAdminBroadcastEmail({ subject, bodyText, audienceGroup })
                      .then((res) => {
                        setNotice(`Sent ${res.campaign.counts.sent}, Failed ${res.campaign.counts.failed}`);
                        return loadAdminData();
                      })
                      .catch((e) => setError(e?.message || 'Broadcast failed'))
                  }
                  className="w-full py-2.5 rounded-xl bg-indigo-600 text-white font-semibold cursor-pointer"
                >
                  Send Broadcast Email
                </button>
              </div>
              {campaigns.map((c) => (
                <div key={c.id} className="p-3 rounded-2xl bg-slate-900 border border-slate-800 flex items-center justify-between gap-2">
                  <div>
                    <p className="font-semibold text-white">{c.subject}</p>
                    <p className="text-[10px] text-slate-400">
                      Sent: {c.counts.sent} · Failed: {c.counts.failed}
                    </p>
                  </div>
                  {c.counts.failed > 0 && (
                    <button
                      type="button"
                      onClick={() => void mobileFinancialService.retryAdminBroadcastCampaign(c.id).then(() => loadAdminData())}
                      className="px-2.5 py-1 rounded-lg bg-amber-500 text-slate-950 font-semibold cursor-pointer"
                    >
                      Retry
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {tab === 'releases' && (
            <div className="space-y-2.5">
              {drafts.map((d) => (
                <div key={d.id} className="p-3 rounded-2xl bg-slate-900 border border-slate-800 space-y-2">
                  <p className="text-[10px] font-semibold text-indigo-400 uppercase">
                    {d.platform} v{d.version} · {d.status}
                  </p>
                  <p className="font-bold text-white">{d.subject}</p>
                  <p className="text-[11px] text-slate-400 whitespace-pre-wrap">{d.bodyText}</p>
                  {d.status === 'pending_approval' && (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          void mobileFinancialService
                            .approveAdminReleaseDraft(d.id, { confirmed: true })
                            .then(() => {
                              setNotice(`Release ${d.platform} v${d.version} approved & sent.`);
                              return loadAdminData();
                            })
                        }
                        className="flex-1 py-2 rounded-xl bg-emerald-600 text-white font-semibold cursor-pointer"
                      >
                        Approve &amp; Send
                      </button>
                      <button
                        type="button"
                        onClick={() => void mobileFinancialService.rejectAdminReleaseDraft(d.id).then(() => loadAdminData())}
                        className="px-3 py-2 rounded-xl bg-slate-800 cursor-pointer"
                      >
                        Reject
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          <button
            type="button"
            onClick={() => void loadAdminData()}
            className="w-full py-2 rounded-xl bg-slate-900 border border-slate-800 flex items-center justify-center gap-1.5 text-slate-300 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh Admin Data</span>
          </button>
        </div>
      </div>
    </div>
  );
};
