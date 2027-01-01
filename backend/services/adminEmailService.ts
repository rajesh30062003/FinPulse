import fs from 'fs';
import path from 'path';
import type {
  BroadcastAudienceGroup,
  IBroadcastEmailCampaign,
  IBroadcastRecipientDelivery,
  IReleaseAnnouncementDraft,
  IUser,
} from '../types.js';
import {
  FinancialValidationError,
  findBroadcastCampaignById,
  findReleaseDraftById,
  generateSecureId,
  persistAdminAuditLog,
  persistBroadcastCampaign,
  persistReleaseDraft,
  queryAllUsersForAdmin,
  queryBroadcastCampaigns,
  queryReleaseDrafts,
} from '../db.js';
import { EmailService, maskEmail } from './emailService.js';

function escapeHtml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function buildStyledEmailHtml(subject: string, bodyText: string): string {
  const safeParagraphs = bodyText
    .split(/\n{2,}/)
    .map((p) => `<p style="margin: 0 0 12px 0; line-height: 1.6;">${escapeHtml(p).replace(/\n/g, '<br/>')}</p>`)
    .join('');

  return `
    <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 14px; color: #0f172a;">
      <div style="border-bottom: 1px solid #e2e8f0; padding-bottom: 12px; margin-bottom: 16px;">
        <span style="font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 1px; color: #2563eb;">FinPulse Official</span>
        <h2 style="margin: 6px 0 0 0; font-size: 18px; color: #0f172a;">${escapeHtml(subject)}</h2>
      </div>
      <div>${safeParagraphs}</div>
      <div style="margin-top: 20px; padding-top: 12px; border-top: 1px solid #f1f5f9; font-size: 11px; color: #64748b;">
        Sent securely by FinPulse Admin Communication Center.
      </div>
    </div>
  `.trim();
}

export function filterEligibleBroadcastRecipients(
  users: IUser[],
  group: BroadcastAudienceGroup
): IUser[] {
  return users.filter((u) => {
    if (u.accountStatus === 'deleted' || u.accountStatus === 'suspended') return false;
    if (u.isVerified !== true) return false;
    if (!u.email || u.email.endsWith('.finpulse.local')) return false;
    switch (group) {
      case 'admins_only':
        return u.role === 'admin';
      case 'non_admin_verified':
        return u.role !== 'admin';
      case 'verified_notifications_enabled':
        return u.emailNotificationsEnabled !== false;
      case 'all_verified':
      default:
        return true;
    }
  });
}

function summarizeCampaignCounts(deliveries: IBroadcastRecipientDelivery[]) {
  const counts = {
    total: deliveries.length,
    queued: 0,
    sent: 0,
    delivered: 0,
    failed: 0,
  };
  for (const d of deliveries) {
    if (d.status === 'queued') counts.queued += 1;
    else if (d.status === 'sent') counts.sent += 1;
    else if (d.status === 'delivered') counts.delivered += 1;
    else if (d.status === 'failed') counts.failed += 1;
  }
  let status: IBroadcastEmailCampaign['status'] = 'completed';
  if (counts.total === 0) status = 'completed';
  else if (counts.failed === counts.total) status = 'failed';
  else if (counts.failed > 0) status = 'partial_failure';
  else if (counts.queued > 0) status = 'sending';
  return { counts, status };
}

export async function previewBroadcastEmail(params: {
  subject: string;
  bodyText: string;
  audienceGroup: BroadcastAudienceGroup;
}) {
  const subject = String(params.subject || '').trim();
  const bodyText = String(params.bodyText || '').trim();
  if (!subject || subject.length < 3 || subject.length > 180) {
    throw new FinancialValidationError('Subject must be between 3 and 180 characters.', 400);
  }
  if (!bodyText || bodyText.length < 10 || bodyText.length > 10000) {
    throw new FinancialValidationError('Email body must be between 10 and 10,000 characters.', 400);
  }

  const allUsers = await queryAllUsersForAdmin();
  const eligible = filterEligibleBroadcastRecipients(allUsers, params.audienceGroup);
  const bodyHtml = buildStyledEmailHtml(subject, bodyText);

  return {
    subject,
    bodyText,
    bodyHtml,
    audienceGroup: params.audienceGroup,
    recipientCount: eligible.length,
    sampleRecipients: eligible.slice(0, 8).map((u) => ({
      name: u.name,
      emailMasked: maskEmail(u.email),
    })),
  };
}

export async function sendBroadcastEmailCampaign(params: {
  adminUser: IUser;
  subject: string;
  bodyText: string;
  audienceGroup: BroadcastAudienceGroup;
  kind?: 'broadcast' | 'release_announcement';
  releaseDraftId?: string;
}): Promise<IBroadcastEmailCampaign> {
  const preview = await previewBroadcastEmail({
    subject: params.subject,
    bodyText: params.bodyText,
    audienceGroup: params.audienceGroup,
  });

  if (preview.recipientCount === 0) {
    throw new FinancialValidationError('No eligible verified recipients match the selected audience group.', 400);
  }

  const allUsers = await queryAllUsersForAdmin();
  const eligible = filterEligibleBroadcastRecipients(allUsers, params.audienceGroup);
  const campaignId = generateSecureId('camp');
  const nowIso = new Date().toISOString();

  const deliveries: IBroadcastRecipientDelivery[] = eligible.map((u) => ({
    userId: u.id,
    email: u.email,
    emailMasked: maskEmail(u.email),
    name: u.name,
    status: 'queued',
    retryCount: 0,
    updatedAt: nowIso,
  }));

  const campaign: IBroadcastEmailCampaign = {
    id: campaignId,
    subject: preview.subject,
    bodyText: preview.bodyText,
    bodyHtml: preview.bodyHtml,
    audienceGroup: params.audienceGroup,
    createdByAdminId: params.adminUser.id,
    createdByEmailMasked: maskEmail(params.adminUser.email),
    kind: params.kind || 'broadcast',
    releaseDraftId: params.releaseDraftId,
    status: 'sending',
    counts: { total: deliveries.length, queued: deliveries.length, sent: 0, delivered: 0, failed: 0 },
    deliveries,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  await persistBroadcastCampaign(campaign);

  for (const d of campaign.deliveries) {
    const res = await EmailService.sendIdempotentOutboxEmail({
      to: d.email,
      subject: campaign.subject,
      text: campaign.bodyText,
      html: campaign.bodyHtml,
      eventKey: `broadcast:${campaignId}:${d.userId}`,
      templateName: campaign.kind === 'release_announcement' ? 'release_announcement' : 'admin_broadcast',
      recipientUserId: d.userId,
    });
    d.updatedAt = new Date().toISOString();
    if (res.delivered) {
      d.status = 'sent';
      d.messageId = res.messageId;
      d.error = undefined;
    } else {
      d.status = 'failed';
      d.error = res.error || 'Email delivery failed';
    }
  }

  const nextSummary = summarizeCampaignCounts(campaign.deliveries);
  campaign.counts = nextSummary.counts;
  campaign.status = nextSummary.status;
  campaign.updatedAt = new Date().toISOString();
  await persistBroadcastCampaign(campaign);

  await persistAdminAuditLog({
    id: generateSecureId('audit'),
    actorId: params.adminUser.id,
    actorEmailMasked: maskEmail(params.adminUser.email),
    action: campaign.kind === 'release_announcement' ? 'admin_release_broadcast' : 'admin_email_broadcast',
    targetType: 'email_campaign',
    targetId: campaign.id,
    status: campaign.status === 'failed' ? 'error' : 'success',
    summary: `Broadcast "${campaign.subject}" -> sent=${campaign.counts.sent}, failed=${campaign.counts.failed}, group=${campaign.audienceGroup}`,
    createdAt: campaign.updatedAt,
  }).catch(() => {});

  return campaign;
}

export async function retryFailedCampaignDeliveries(params: {
  adminUser: IUser;
  campaignId: string;
}): Promise<IBroadcastEmailCampaign> {
  const campaign = await findBroadcastCampaignById(params.campaignId);
  if (!campaign) {
    throw new FinancialValidationError('Broadcast campaign not found.', 404);
  }

  let retried = 0;
  for (const d of campaign.deliveries) {
    if (d.status !== 'failed') continue;
    retried += 1;
    const res = await EmailService.sendIdempotentOutboxEmail({
      to: d.email,
      subject: campaign.subject,
      text: campaign.bodyText,
      html: campaign.bodyHtml,
      eventKey: `broadcast:${campaign.id}:${d.userId}`,
      templateName: campaign.kind === 'release_announcement' ? 'release_announcement' : 'admin_broadcast',
      recipientUserId: d.userId,
    });
    d.retryCount = (d.retryCount || 0) + 1;
    d.updatedAt = new Date().toISOString();
    if (res.delivered) {
      d.status = 'sent';
      d.messageId = res.messageId;
      d.error = undefined;
    } else {
      d.status = 'failed';
      d.error = res.error || 'Retry failed';
    }
  }

  if (retried === 0) {
    return campaign;
  }

  const nextSummary = summarizeCampaignCounts(campaign.deliveries);
  campaign.counts = nextSummary.counts;
  campaign.status = nextSummary.status;
  campaign.updatedAt = new Date().toISOString();
  await persistBroadcastCampaign(campaign);

  await persistAdminAuditLog({
    id: generateSecureId('audit'),
    actorId: params.adminUser.id,
    actorEmailMasked: maskEmail(params.adminUser.email),
    action: 'admin_email_broadcast_retry',
    targetType: 'email_campaign',
    targetId: campaign.id,
    status: campaign.counts.failed > 0 ? 'error' : 'success',
    summary: `Retried ${retried} failed deliveries -> sent=${campaign.counts.sent}, remainingFailed=${campaign.counts.failed}`,
    createdAt: campaign.updatedAt,
  }).catch(() => {});

  return campaign;
}

export function sanitizeCampaignForAdmin(c: IBroadcastEmailCampaign) {
  return {
    ...c,
    deliveries: (c.deliveries || []).map((d) => ({
      userId: d.userId,
      name: d.name,
      emailMasked: d.emailMasked,
      status: d.status,
      messageId: d.messageId,
      error: d.error,
      retryCount: d.retryCount,
      updatedAt: d.updatedAt,
    })),
  };
}

export async function listBroadcastCampaignsSafe() {
  const campaigns = await queryBroadcastCampaigns(30);
  return campaigns.map((c) => sanitizeCampaignForAdmin(c));
}

function buildReleaseDraftBody(params: {
  platform: 'android' | 'web';
  version: string;
  releaseNotes: string[];
  updateInstructions: string;
}): { subject: string; bodyText: string } {
  const label = params.platform === 'android' ? 'FinPulse Android App' : 'FinPulse Web Platform';
  const subject = `${label} v${params.version} Released — What's New & Update Guide`;
  const bullets =
    params.releaseNotes.length > 0
      ? params.releaseNotes.map((n) => `• ${n}`).join('\n')
      : '• Security, stability, and performance enhancements.';
  const bodyText = `Hello FinPulse User,\n\nWe have published ${label} v${params.version}.\n\nHighlights & Release Notes:\n${bullets}\n\nHow to Update:\n${params.updateInstructions}\n\nThank you for managing your finances securely with FinPulse.`;
  return { subject, bodyText };
}

export async function detectAndGenerateReleaseDrafts(customRelease?: {
  platform: 'android' | 'web';
  version: string;
  releaseDate?: string;
  releaseNotes?: string[];
  updateInstructions?: string;
}): Promise<IReleaseAnnouncementDraft[]> {
  const existing = await queryReleaseDrafts();
  const existingKeys = new Set(existing.map((d) => d.releaseKey));
  const candidates: Array<{
    platform: 'android' | 'web';
    version: string;
    releaseDate: string;
    releaseNotes: string[];
    updateInstructions: string;
  }> = [];

  if (customRelease) {
    candidates.push({
      platform: customRelease.platform,
      version: String(customRelease.version || '').trim(),
      releaseDate: customRelease.releaseDate || new Date().toISOString().slice(0, 10),
      releaseNotes: Array.isArray(customRelease.releaseNotes) ? customRelease.releaseNotes : [],
      updateInstructions:
        customRelease.updateInstructions ||
        (customRelease.platform === 'android'
          ? 'Open FinPulse Android -> More -> App Updates (or download the latest signed APK from Release Center).'
          : 'Refresh your browser tab to load the latest FinPulse Web release automatically.'),
    });
  } else {
    const appManifestPath = path.resolve(process.cwd(), 'public/releases/app-releases.json');
    if (fs.existsSync(appManifestPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(appManifestPath, 'utf8'));
        const latest = Array.isArray(parsed?.releases)
          ? parsed.releases.find((r: any) => r?.isLatest) || parsed.releases[0]
          : parsed?.latest;
        if (latest?.version) {
          candidates.push({
            platform: 'android',
            version: String(latest.version),
            releaseDate: String(latest.releasedAt || latest.releaseDate || new Date().toISOString().slice(0, 10)),
            releaseNotes: Array.isArray(latest.releaseNotes) ? latest.releaseNotes : [],
            updateInstructions:
              'Open FinPulse Android -> More -> App Updates, or download the signed APK from FinPulse Release Center.',
          });
        }
      } catch {
        // ignore malformed local manifest read
      }
    }

    const webManifestPath = path.resolve(process.cwd(), 'public/releases/website-releases.json');
    if (fs.existsSync(webManifestPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(webManifestPath, 'utf8'));
        const latest = Array.isArray(parsed?.releases)
          ? parsed.releases.find((r: any) => r?.status === 'current') || parsed.releases[0]
          : parsed?.latest;
        if (latest?.version) {
          candidates.push({
            platform: 'web',
            version: String(latest.version),
            releaseDate: String(latest.releasedAt || latest.releaseDate || new Date().toISOString().slice(0, 10)),
            releaseNotes: Array.isArray(latest.releaseNotes) ? latest.releaseNotes : [],
            updateInstructions:
              'Visit FinPulse Web and refresh the page to receive the latest version.',
          });
        }
      } catch {
        // ignore
      }
    }
  }

  for (const c of candidates) {
    if (!c.version) continue;
    const releaseKey = `${c.platform}:${c.version}`;
    if (existingKeys.has(releaseKey)) continue;
    const { subject, bodyText } = buildReleaseDraftBody(c);
    const nowIso = new Date().toISOString();
    const draft: IReleaseAnnouncementDraft = {
      id: generateSecureId('reldraft'),
      platform: c.platform,
      version: c.version,
      releaseKey,
      releaseDate: c.releaseDate,
      releaseNotes: c.releaseNotes,
      updateInstructions: c.updateInstructions,
      subject,
      bodyText,
      bodyHtml: buildStyledEmailHtml(subject, bodyText),
      status: 'pending_approval',
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    await persistReleaseDraft(draft);
    existingKeys.add(releaseKey);
  }

  return queryReleaseDrafts();
}

export async function approveAndBroadcastReleaseDraft(params: {
  adminUser: IUser;
  draftId: string;
  confirmed: boolean;
  subject?: string;
  bodyText?: string;
  audienceGroup?: BroadcastAudienceGroup;
}) {
  if (params.confirmed !== true) {
    throw new FinancialValidationError(
      'Explicit admin approval confirmation is required before broadcasting a release announcement.',
      400,
      'APPROVAL_REQUIRED'
    );
  }

  const draft = await findReleaseDraftById(params.draftId);
  if (!draft) {
    throw new FinancialValidationError('Release announcement draft not found.', 404);
  }
  if (draft.status === 'approved_and_sent') {
    throw new FinancialValidationError('This release announcement has already been approved and sent.', 409);
  }

  const finalSubject = String(params.subject || draft.subject).trim();
  const finalBody = String(params.bodyText || draft.bodyText).trim();
  const campaign = await sendBroadcastEmailCampaign({
    adminUser: params.adminUser,
    subject: finalSubject,
    bodyText: finalBody,
    audienceGroup: params.audienceGroup || 'verified_notifications_enabled',
    kind: 'release_announcement',
    releaseDraftId: draft.id,
  });

  const nowIso = new Date().toISOString();
  const updated: IReleaseAnnouncementDraft = {
    ...draft,
    subject: finalSubject,
    bodyText: finalBody,
    bodyHtml: buildStyledEmailHtml(finalSubject, finalBody),
    status: 'approved_and_sent',
    campaignId: campaign.id,
    approvedByAdminId: params.adminUser.id,
    approvedAt: nowIso,
    updatedAt: nowIso,
  };
  await persistReleaseDraft(updated);
  return { draft: updated, campaign };
}

export async function rejectReleaseDraft(params: { adminUser: IUser; draftId: string }) {
  const draft = await findReleaseDraftById(params.draftId);
  if (!draft) {
    throw new FinancialValidationError('Release announcement draft not found.', 404);
  }
  const nowIso = new Date().toISOString();
  const updated: IReleaseAnnouncementDraft = {
    ...draft,
    status: 'rejected',
    updatedAt: nowIso,
  };
  await persistReleaseDraft(updated);
  await persistAdminAuditLog({
    id: generateSecureId('audit'),
    actorId: params.adminUser.id,
    actorEmailMasked: maskEmail(params.adminUser.email),
    action: 'admin_release_draft_rejected',
    targetType: 'release_draft',
    targetId: draft.id,
    status: 'success',
    summary: `Rejected release announcement draft ${draft.releaseKey}`,
    createdAt: nowIso,
  }).catch(() => {});
  return updated;
}
