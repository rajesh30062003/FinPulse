import crypto from 'crypto';
import type { IImprovementRequest } from '../../src/types/support.js';
import { findOutboxByEventKey, persistOutboxRecord } from '../db.js';
import { sanitizeApplicationLog } from './cryptoService.js';

export type EmailProviderType = 'brevo' | 'gmail';

export interface SmtpDiagnosticStatus {
  configured: boolean;
  provider: string;
  providerType: EmailProviderType;
  transport: 'brevo-api' | 'none';
  host: string;
  port: number;
  secure: boolean;
  requireTLS: boolean;
  userMasked: string;
  from: string;
  fromName: string;
  supportNotificationEmailMasked: string;
  verified: boolean;
  errorCode?: string;
  message: string;
  timestamp: string;
}

export interface EmailTestHooks {
  fetchImpl?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
  requestTimeoutMs?: number;
}

const MAX_TRANSIENT_MAIL_RETRIES = 2;
const DEFAULT_BREVO_TIMEOUT_MS = 15000;
const BREVO_SEND_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';
const BREVO_ACCOUNT_ENDPOINT = 'https://api.brevo.com/v3/account';
const EMAIL_ADDRESS_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function maskEmail(email: string): string {
  if (!email || typeof email !== 'string') return '';
  const parts = email.trim().split('@');
  if (parts.length !== 2) return email;
  const [local, domain] = parts;
  if (local.length <= 2) {
    return `${local[0]}*@${domain}`;
  }
  return `${local[0]}******${local[local.length - 1]}@${domain}`;
}

export function resolveSupportNotificationEmail(): string {
  const configured = process.env.SUPPORT_NOTIFICATION_EMAIL?.trim();
  return configured || 'rjrajeshpal30@gmail.com';
}

export function resolveEmailProvider(): EmailProviderType {
  // Always use Brevo Transactional Email HTTP API v3 over HTTPS (443).
  // Legacy Gmail/SMTP environment variables never re-enable port 587/465 SMTP sockets.
  return 'brevo';
}

function isPlaceholderCredential(val: string): boolean {
  const v = val.trim().toLowerCase();
  return (
    !v ||
    v.includes('your-gmail-address') ||
    v.includes('your-16-char-gmail') ||
    v.includes('your-brevo-') ||
    v.includes('replace-with-') ||
    v.includes('example.com')
  );
}

function createEmailServiceError(
  message: string,
  code: string,
  statusCode?: number
): Error & { code: string; statusCode?: number; responseCode?: number } {
  const err = new Error(message) as Error & {
    code: string;
    statusCode?: number;
    responseCode?: number;
  };
  err.code = code;
  if (statusCode !== undefined) {
    err.statusCode = statusCode;
    err.responseCode = statusCode;
  }
  return err;
}

function isTransientBrevoHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

function isTransientBrevoError(err: any): boolean {
  const code = String(err?.code || '').toUpperCase();
  const statusCode = Number(err?.statusCode || err?.responseCode || 0);
  if (
    code === 'MISSING_CREDENTIALS' ||
    code === 'MISSING_EMAIL_FROM' ||
    code === 'EAUTH' ||
    statusCode === 400 ||
    statusCode === 401 ||
    statusCode === 403 ||
    statusCode === 404 ||
    statusCode === 422
  ) {
    return false;
  }
  if (isTransientBrevoHttpStatus(statusCode)) {
    return true;
  }
  return (
    code === 'ETIMEDOUT' ||
    code === 'ESOCKETTIMEDOUT' ||
    code === 'ECONNRESET' ||
    code === 'EAI_AGAIN' ||
    code === 'ENOTFOUND' ||
    code === 'BREVO_RATE_LIMITED' ||
    err?.name === 'AbortError' ||
    err?.name === 'TimeoutError' ||
    err?.name === 'TypeError'
  );
}

export class EmailService {
  private static hooks: EmailTestHooks = {};

  public static setTestHooks(hooks: EmailTestHooks): void {
    this.hooks = hooks || {};
  }

  public static clearTestHooks(): void {
    this.hooks = {};
  }

  public static resolveBrevoConfig() {
    const rawKey = process.env.BREVO_API_KEY?.trim() || '';
    const apiKey = isPlaceholderCredential(rawKey) ? '' : rawKey;

    const rawFrom = process.env.EMAIL_FROM?.trim() || '';
    const fromAddress =
      !isPlaceholderCredential(rawFrom) && EMAIL_ADDRESS_REGEX.test(rawFrom) ? rawFrom : '';

    const fromName = process.env.EMAIL_FROM_NAME?.trim() || 'FinPulse';

    return {
      providerType: 'brevo' as const,
      apiKey,
      fromAddress,
      fromName,
    };
  }

  public static resolveSmtpSettings() {
    const { fromAddress, fromName } = this.resolveBrevoConfig();
    return {
      providerType: 'brevo' as const,
      host: 'api.brevo.com',
      port: 443,
      secure: true,
      requireTLS: true,
      isGmail: false,
      isBrevoSmtp: false,
      user: fromAddress,
      pass: '',
      fromName,
      fromAddress,
    };
  }

  public static getTransporter(): null {
    return null;
  }

  public static resetTransporter(): void {
    // No-op: Brevo HTTP API v3 is stateless over HTTPS.
  }

  private static async sendViaBrevoHttpApi(
    apiKey: string,
    fromName: string,
    fromAddress: string,
    payload: { to: string; subject: string; text: string; html: string }
  ): Promise<{ messageId: string }> {
    if (!apiKey) {
      throw createEmailServiceError(
        'Email delivery failed: BREVO_API_KEY is not configured.',
        'MISSING_CREDENTIALS'
      );
    }

    if (!fromAddress) {
      throw createEmailServiceError(
        'Email delivery failed: EMAIL_FROM is not configured with a valid verified sender email address.',
        'MISSING_EMAIL_FROM'
      );
    }

    const fetchFn = this.hooks.fetchImpl ?? fetch;
    const timeoutMs = this.hooks.requestTimeoutMs ?? DEFAULT_BREVO_TIMEOUT_MS;
    const sleepFn =
      this.hooks.sleepFn ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));

    let lastErr: any = null;

    for (let attempt = 0; attempt <= MAX_TRANSIENT_MAIL_RETRIES; attempt++) {
      try {
        const res = await fetchFn(BREVO_SEND_ENDPOINT, {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'content-type': 'application/json',
            'api-key': apiKey,
          },
          body: JSON.stringify({
            sender: { name: fromName, email: fromAddress },
            to: [{ email: payload.to }],
            subject: payload.subject,
            htmlContent: payload.html,
            textContent: payload.text,
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });

        const rawText = await res.text().catch(() => '');
        let data: any = null;
        if (rawText.trim()) {
          try {
            data = JSON.parse(rawText);
          } catch {
            data = null;
          }
        }

        if (!res.ok) {
          const rawApiMsg = sanitizeApplicationLog(data?.message || data?.code || `HTTP ${res.status}`);
          if (res.status === 401 || res.status === 403) {
            throw createEmailServiceError(
              `Brevo API authentication failed (${res.status}). Check BREVO_API_KEY.`,
              'EAUTH',
              res.status
            );
          }
          if (res.status === 429) {
            throw createEmailServiceError(
              `Brevo API rate limit exceeded (${res.status}): ${rawApiMsg}`,
              'BREVO_RATE_LIMITED',
              res.status
            );
          }
          throw createEmailServiceError(
            `Brevo API rejected request (${res.status}): ${rawApiMsg}`,
            `BREVO_${res.status}`,
            res.status
          );
        }

        if (!data || typeof data !== 'object') {
          throw createEmailServiceError(
            'Brevo API returned a malformed or non-JSON acceptance response.',
            'EMAIL_DELIVERY_FAILED',
            res.status
          );
        }

        const messageId =
          typeof data.messageId === 'string' && data.messageId.trim()
            ? data.messageId.trim()
            : `brevo-api-${Date.now()}`;
        return { messageId };
      } catch (err: any) {
        if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
          lastErr = createEmailServiceError(
            `Brevo API request timed out after ${timeoutMs}ms (HTTPS port 443).`,
            'ETIMEDOUT'
          );
        } else if (err?.code) {
          lastErr = err;
        } else {
          lastErr = createEmailServiceError(
            sanitizeApplicationLog(err?.message || 'Unable to reach Brevo Transactional Email API'),
            'EMAIL_DELIVERY_FAILED'
          );
        }

        if (!isTransientBrevoError(lastErr) || attempt === MAX_TRANSIENT_MAIL_RETRIES) {
          break;
        }
        await sleepFn(300 * (attempt + 1));
      }
    }

    throw lastErr || createEmailServiceError('Email delivery failed via Brevo API.', 'EMAIL_DELIVERY_FAILED');
  }

  private static async verifyBrevoHttpApi(
    apiKey: string
  ): Promise<{ ok: boolean; message: string; code?: string }> {
    try {
      const fetchFn = this.hooks.fetchImpl ?? fetch;
      const timeoutMs = this.hooks.requestTimeoutMs ?? 10000;
      const res = await fetchFn(BREVO_ACCOUNT_ENDPOINT, {
        headers: { accept: 'application/json', 'api-key': apiKey },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const data: any = await res.json().catch(() => ({}));
      if (!res.ok) {
        const cleanMsg = sanitizeApplicationLog(data?.message || 'Invalid BREVO_API_KEY');
        return {
          ok: false,
          code: res.status === 401 || res.status === 403 ? 'EAUTH' : `BREVO_${res.status}`,
          message: `Brevo API authentication failed (${res.status}): ${cleanMsg}`,
        };
      }
      return {
        ok: true,
        message: `Brevo Transactional Email API verified (${maskEmail(data?.email || '') || 'account active'})`,
      };
    } catch (err: any) {
      const isTimeout = err?.name === 'AbortError' || err?.name === 'TimeoutError';
      return {
        ok: false,
        code: isTimeout ? 'ETIMEDOUT' : err?.code || 'BREVO_API_UNREACHABLE',
        message: sanitizeApplicationLog(err?.message || 'Unable to reach Brevo API'),
      };
    }
  }

  /**
   * Diagnostic verification of Brevo Transactional Email HTTP API v3 (HTTPS 443).
   * Safe to call on startup or via admin diagnostics; never exposes API keys.
   */
  public static async verifyConnection(): Promise<SmtpDiagnosticStatus> {
    const { apiKey, fromAddress, fromName } = this.resolveBrevoConfig();
    const supportEmailMasked = maskEmail(resolveSupportNotificationEmail());
    const displayFrom = fromAddress ? `${fromName} <${fromAddress}>` : `${fromName} <not-configured>`;

    if (!apiKey) {
      return {
        configured: false,
        provider: 'Brevo Transactional Email API',
        providerType: 'brevo',
        transport: 'none',
        host: 'api.brevo.com',
        port: 443,
        secure: true,
        requireTLS: true,
        userMasked: maskEmail(fromAddress),
        from: displayFrom,
        fromName,
        supportNotificationEmailMasked: supportEmailMasked,
        verified: false,
        errorCode: 'MISSING_CREDENTIALS',
        message: 'Brevo API key not configured. Set BREVO_API_KEY and verified EMAIL_FROM.',
        timestamp: new Date().toISOString(),
      };
    }

    const apiCheck = await this.verifyBrevoHttpApi(apiKey);
    if (!apiCheck.ok) {
      return {
        configured: true,
        provider: 'Brevo Transactional Email API',
        providerType: 'brevo',
        transport: 'brevo-api',
        host: 'api.brevo.com',
        port: 443,
        secure: true,
        requireTLS: true,
        userMasked: maskEmail(fromAddress),
        from: displayFrom,
        fromName,
        supportNotificationEmailMasked: supportEmailMasked,
        verified: false,
        errorCode: apiCheck.code,
        message: apiCheck.message,
        timestamp: new Date().toISOString(),
      };
    }

    return {
      configured: true,
      provider: 'Brevo Transactional Email API',
      providerType: 'brevo',
      transport: 'brevo-api',
      host: 'api.brevo.com',
      port: 443,
      secure: true,
      requireTLS: true,
      userMasked: maskEmail(fromAddress),
      from: displayFrom,
      fromName,
      supportNotificationEmailMasked: supportEmailMasked,
      verified: Boolean(fromAddress),
      errorCode: fromAddress ? undefined : 'MISSING_EMAIL_FROM',
      message: fromAddress
        ? apiCheck.message
        : `${apiCheck.message}, but EMAIL_FROM is missing a valid verified sender address.`,
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Core mail dispatcher using Brevo Transactional Email HTTP API v3 over HTTPS (443).
   * Rejects explicitly when credentials are missing or Brevo does not accept the email.
   */
  public static async sendMail(payload: {
    to: string;
    subject: string;
    text: string;
    html: string;
  }): Promise<{ messageId: string; provider: EmailProviderType }> {
    const maskedRecipient = maskEmail(payload.to);
    const { apiKey, fromAddress, fromName } = this.resolveBrevoConfig();

    if (!apiKey) {
      console.log(`[EmailService:brevo] Delivery skipped for ${maskedRecipient}: BREVO_API_KEY missing.`);
      throw createEmailServiceError(
        'Email delivery failed: BREVO_API_KEY is not configured.',
        'MISSING_CREDENTIALS'
      );
    }

    if (!fromAddress) {
      console.log(`[EmailService:brevo] Delivery skipped for ${maskedRecipient}: EMAIL_FROM missing or invalid.`);
      throw createEmailServiceError(
        'Email delivery failed: EMAIL_FROM is not configured with a valid sender address.',
        'MISSING_EMAIL_FROM'
      );
    }

    try {
      const res = await this.sendViaBrevoHttpApi(apiKey, fromName, fromAddress, payload);
      console.log(`[EmailService:brevo-api] Accepted email for ${maskedRecipient} (${res.messageId})`);
      return { messageId: res.messageId, provider: 'brevo' };
    } catch (err: any) {
      const cleanCode = sanitizeApplicationLog(err?.code || 'EMAIL_DELIVERY_FAILED');
      const cleanMsg = sanitizeApplicationLog(err?.message || 'Brevo API delivery failed');
      console.error(`[EmailService:brevo-api] Delivery failed for ${maskedRecipient} [${cleanCode}]: ${cleanMsg}`);
      throw err;
    }
  }

  /**
   * Sends an email idempotently using EmailOutbox deduplication so the same event
   * never triggers duplicate messages.
   */
  public static async sendDeduplicatedMail(params: {
    eventKey: string;
    to: string;
    subject: string;
    text: string;
    html: string;
  }): Promise<{ skippedDuplicate: boolean; sent: boolean; messageId?: string; error?: string }> {
    const existing = await findOutboxByEventKey(params.eventKey);
    if (existing && existing.status === 'sent') {
      return { skippedDuplicate: true, sent: false, messageId: existing.messageId };
    }

    const provider = resolveEmailProvider();
    try {
      const res = await this.sendMail({
        to: params.to,
        subject: params.subject,
        text: params.text,
        html: params.html
      });
      await persistOutboxRecord({
        id: `outbox-${crypto.randomBytes(6).toString('hex')}`,
        eventKey: params.eventKey,
        recipientMasked: maskEmail(params.to),
        subject: params.subject,
        provider: res.provider,
        status: 'sent',
        messageId: res.messageId,
        createdAt: new Date().toISOString()
      });
      return { skippedDuplicate: false, sent: true, messageId: res.messageId };
    } catch (err: any) {
      await persistOutboxRecord({
        id: `outbox-${crypto.randomBytes(6).toString('hex')}`,
        eventKey: params.eventKey,
        recipientMasked: maskEmail(params.to),
        subject: params.subject,
        provider,
        status: 'failed',
        error: err?.message || 'Email delivery failed',
        createdAt: new Date().toISOString()
      });
      return {
        skippedDuplicate: false,
        sent: false,
        error: err?.message || 'Email delivery failed'
      };
    }
  }

  /**
   * Sends privacy-minimal admin alert for newly confirmed improvement requests.
   * Strictly includes ONLY Request ID, category, priority, short redacted title, and secure admin URL.
   */
  public static async sendFeedbackAdminNotification(
    reqDoc: IImprovementRequest,
    adminDashboardUrl: string
  ) {
    const recipient = resolveSupportNotificationEmail();
    const subject =
      reqDoc.priority === 'critical'
        ? '[FinPulse] Critical User Feedback'
        : reqDoc.category === 'bug' || reqDoc.category === 'security' || reqDoc.category === 'calculation'
        ? '[FinPulse] New Bug Report'
        : '[FinPulse] New Feature Request';

    const safeUrl = adminDashboardUrl.startsWith('https://')
      ? adminDashboardUrl
      : adminDashboardUrl.startsWith('http://localhost') || adminDashboardUrl.startsWith('http://127.0.0.1')
      ? adminDashboardUrl
      : 'https://fin-pulse-bay.vercel.app/admin/feedback';

    const redactedShortTitle = redactEmailMetadataText(reqDoc.title, 72);

    const textBody = [
      `FinPulse Feedback Alert`,
      `Request ID: ${reqDoc.requestNumber} (${reqDoc.id})`,
      `Category: ${reqDoc.category}`,
      `Priority: ${reqDoc.priority}`,
      `Short Title: ${redactedShortTitle}`,
      `Admin Dashboard: ${safeUrl}`,
    ].join('\n');

    const htmlBody = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 560px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 14px; overflow: hidden;">
        <div style="background: #081437; padding: 22px 24px; color: #ffffff;">
          <div style="font-size: 11px; letter-spacing: 1px; text-transform: uppercase; color: #93c5fd; font-weight: 700;">FinPulse Security-Hardened Alert</div>
          <h2 style="margin: 6px 0 0 0; font-size: 18px;">${escapeHtml(subject)}</h2>
        </div>
        <div style="padding: 22px 24px; color: #1e293b; font-size: 14px; line-height: 1.6;">
          <table style="width: 100%; border-collapse: collapse; margin-bottom: 18px; font-size: 13px;">
            <tr><td style="padding: 6px 0; color: #64748b; width: 130px;">Request ID:</td><td style="font-family: monospace; font-weight: 700;">${escapeHtml(reqDoc.requestNumber)} (${escapeHtml(reqDoc.id)})</td></tr>
            <tr><td style="padding: 6px 0; color: #64748b;">Category:</td><td>${escapeHtml(reqDoc.category)}</td></tr>
            <tr><td style="padding: 6px 0; color: #64748b;">Priority:</td><td style="text-transform: uppercase; font-weight: 700;">${escapeHtml(reqDoc.priority)}</td></tr>
            <tr><td style="padding: 6px 0; color: #64748b;">Title:</td><td style="font-weight: 700;">${escapeHtml(redactedShortTitle)}</td></tr>
          </table>
          <p style="font-size: 12px; color: #64748b; margin-bottom: 16px;">Full encrypted details and transcripts are accessible only inside the authenticated Admin Dashboard.</p>
          <a href="${escapeHtml(safeUrl)}" style="display: inline-block; padding: 10px 18px; background: #2563eb; color: #ffffff; text-decoration: none; border-radius: 8px; font-weight: 700; font-size: 13px;">Open Admin Feedback Dashboard</a>
        </div>
      </div>
    `;

    return this.sendDeduplicatedMail({
      eventKey: `feedback-created-admin:${reqDoc.id}`,
      to: recipient,
      subject,
      text: textBody,
      html: htmlBody
    });
  }

  /**
   * Sends optional submission confirmation only when user email is verified and consent is true.
   */
  public static async sendFeedbackUserConfirmation(
    user: { email?: string; name?: string; isVerified?: boolean; emailNotificationsEnabled?: boolean },
    reqDoc: IImprovementRequest
  ) {
    if (!user?.email || !user.isVerified || !user.emailNotificationsEnabled) {
      return { skippedDuplicate: false, sent: false, skippedByConsentOrVerification: true };
    }

    const subject = `[FinPulse] Feedback Received (${reqDoc.requestNumber})`;
    const textBody = `Hello ${user.name || 'FinPulse User'},\n\nThank you for sharing feedback with FinPulse Support.\n\nReference ID: ${reqDoc.requestNumber}\nTitle: ${reqDoc.title}\nStatus: ${reqDoc.status}\n\nNote: Submitting a suggestion adds it to our product review queue for evaluation, though specific changes are not guaranteed.\n\nBest regards,\nFinPulse Support`;

    const htmlBody = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
        <h2 style="color: #0f172a; margin-top: 0;">Feedback Submission Received</h2>
        <p>Hello <strong>${escapeHtml(user.name || 'FinPulse User')}</strong>,</p>
        <p>Your product suggestion has been logged in our review queue:</p>
        <div style="background: #f8fafc; padding: 14px; border-radius: 8px; margin: 14px 0; font-size: 13px;">
          <p style="margin: 0 0 6px 0;"><strong>Reference ID:</strong> ${escapeHtml(reqDoc.requestNumber)}</p>
          <p style="margin: 0 0 6px 0;"><strong>Title:</strong> ${escapeHtml(reqDoc.title)}</p>
          <p style="margin: 0;"><strong>Current Status:</strong> Under Review Queue (${escapeHtml(reqDoc.status)})</p>
        </div>
        <p style="font-size: 12px; color: #64748b;">Every submission is reviewed by our product team. Submission does not guarantee implementation, and you can check updates inside FinPulse AI Support.</p>
      </div>
    `;

    const res = await this.sendDeduplicatedMail({
      eventKey: `feedback-created-user:${reqDoc.id}`,
      to: user.email,
      subject,
      text: textBody,
      html: htmlBody
    });
    return { ...res, skippedByConsentOrVerification: false };
  }

  /**
   * Sends optional status update notification to user when admin updates feedback status.
   */
  public static async sendFeedbackStatusUpdateEmail(
    user: { email?: string; name?: string; isVerified?: boolean; emailNotificationsEnabled?: boolean },
    reqDoc: IImprovementRequest
  ) {
    if (!user?.email || !user.isVerified || !user.emailNotificationsEnabled) {
      return { skippedDuplicate: false, sent: false, skippedByConsentOrVerification: true };
    }

    const subject = `[FinPulse] Update on Your Feedback (${reqDoc.requestNumber}): ${reqDoc.status.replace('_', ' ')}`;
    const responseNote = reqDoc.adminResponse ? `\n\nAdmin Response:\n${reqDoc.adminResponse}` : '';
    const textBody = `Hello ${user.name || 'FinPulse User'},\n\nYour submitted feedback "${reqDoc.title}" (${reqDoc.requestNumber}) status is now: ${reqDoc.status}.${responseNote}\n\nBest regards,\nFinPulse Support`;

    const htmlBody = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
        <h2 style="color: #0f172a; margin-top: 0;">Feedback Status Updated</h2>
        <p>Hello <strong>${escapeHtml(user.name || 'FinPulse User')}</strong>,</p>
        <p>Your feedback <strong>${escapeHtml(reqDoc.title)}</strong> (${escapeHtml(reqDoc.requestNumber)}) has been updated to status: <strong>${escapeHtml(reqDoc.status)}</strong>.</p>
        ${
          reqDoc.adminResponse
            ? `<div style="background: #f8fafc; border-left: 4px solid #2563eb; padding: 12px 14px; border-radius: 6px; margin: 14px 0;"><strong>Response from FinPulse Team:</strong><br/>${escapeHtml(reqDoc.adminResponse)}</div>`
            : ''
        }
      </div>
    `;

    const res = await this.sendDeduplicatedMail({
      eventKey: `feedback-status:${reqDoc.id}:${reqDoc.status}:${reqDoc.updatedAt}`,
      to: user.email,
      subject,
      text: textBody,
      html: htmlBody
    });
    return { ...res, skippedByConsentOrVerification: false };
  }

  /**
   * Diagnostic test function to verify actual email delivery to configured recipient.
   */
  public static async sendTestEmail(targetEmail?: string): Promise<{ success: boolean; provider: EmailProviderType; messageId?: string; error?: string; code?: string }> {
    const provider = resolveEmailProvider();
    const recipient = (targetEmail || resolveSupportNotificationEmail()).trim();
    try {
      const res = await this.sendMail({
        to: recipient,
        subject: 'FinPulse – Brevo Transactional Email Diagnostic Test',
        text: `This is a diagnostic test email dispatched from FinPulse via Brevo Transactional Email HTTP API (api.brevo.com:443) at ${new Date().toISOString()}.\n\nIf you received this message, your email delivery pipeline is operational!`,
        html: `
          <div style="font-family: sans-serif; padding: 24px; background: #0f172a; color: #ffffff; border-radius: 12px; max-width: 500px;">
            <h2 style="color: #38bdf8; margin-top: 0;">FinPulse Brevo API Operational</h2>
            <p style="color: #cbd5e1; font-size: 14px;">Diagnostic test message dispatched to support inbox via Brevo Transactional Email HTTP API.</p>
            <div style="background: #1e293b; padding: 12px 16px; border-radius: 8px; font-family: monospace; font-size: 12px; color: #10b981;">
              Status: 201 Accepted (HTTPS 443 Verified)
            </div>
            <p style="color: #94a3b8; font-size: 12px; margin-top: 16px;">Timestamp: ${new Date().toISOString()}</p>
          </div>
        `
      });
      return { success: true, provider: res.provider, messageId: res.messageId };
    } catch (err: any) {
      return {
        success: false,
        provider,
        error: sanitizeApplicationLog(err?.message || 'Email delivery failed'),
        code: err?.code,
      };
    }
  }

  /**
   * Sends the official FinPulse 6-digit verification code.
   * Subject: "FinPulse – Your Email Verification Code"
   */
  public static async sendVerificationEmail(user: { email: string; name: string; otp: string }) {
    const subject = 'FinPulse – Your Email Verification Code';
    const textBody = `Hello ${user.name},\n\nYour FinPulse email verification code is: ${user.otp}\n\nThis verification code expires in 5 minutes.\n\nSecurity Notice: For your security, never share this one-time code with anyone. FinPulse representatives will never ask for your verification code.\n\nIf you did not request this verification code, please disregard this email. No account will be created or activated without entering this code.\n\nBest regards,\nThe FinPulse Security Team`;

    const htmlBody = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${subject}</title>
</head>
<body style="margin: 0; padding: 0; background-color: #0b0f19; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #1e293b;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color: #0b0f19; padding: 40px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width: 560px; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 20px 40px rgba(0,0,0,0.3); border: 1px solid #1e293b;">
          <!-- Brand Header -->
          <tr>
            <td style="background: linear-gradient(135deg, #0f172a 0%, #1e1b4b 100%); padding: 36px 40px; text-align: center; border-bottom: 2px solid #2563eb;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center">
                    <img
                      src="https://fin-pulse-bay.vercel.app/icons/finpulse-logo-128.png"
                      alt="FinPulse"
                      width="52"
                      height="52"
                      style="display: inline-block; width: 52px; height: 52px; border-radius: 14px; background: #081437; margin-bottom: 12px; border: 1px solid rgba(255,255,255,0.18);"
                    />
                    <h1 style="margin: 0; color: #ffffff; font-size: 24px; font-weight: 800; letter-spacing: -0.5px;">FinPulse</h1>
                    <p style="margin: 4px 0 0 0; color: #94a3b8; font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 1.5px;">Cryptographic Financial Ledger</p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Main Body -->
          <tr>
            <td style="padding: 40px 40px 32px 40px;">
              <h2 style="margin: 0 0 16px 0; color: #0f172a; font-size: 20px; font-weight: 700;">Verify Your Email Address</h2>
              <p style="margin: 0 0 20px 0; color: #475569; font-size: 15px; line-height: 1.6;">
                Hello <strong>${escapeHtml(user.name)}</strong>,
              </p>
              <p style="margin: 0 0 28px 0; color: #475569; font-size: 15px; line-height: 1.6;">
                Thank you for choosing FinPulse to manage your financial portfolio. To secure your personal ledger and complete your registration, enter the six-digit verification code below:
              </p>

              <!-- OTP Box -->
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-bottom: 28px;">
                <tr>
                  <td align="center" style="background: #f8fafc; border: 2px dashed #cbd5e1; border-radius: 12px; padding: 24px 16px;">
                    <div style="font-size: 12px; font-weight: 700; color: #64748b; text-transform: uppercase; letter-spacing: 1.5px; margin-bottom: 8px;">
                      Verification Code
                    </div>
                    <div style="font-family: 'SF Mono', Consolas, Monaco, 'Courier New', monospace; font-size: 40px; font-weight: 900; letter-spacing: 10px; color: #0f172a; padding: 4px 0;">
                      ${user.otp}
                    </div>
                    <div style="font-size: 13px; font-weight: 600; color: #dc2626; margin-top: 8px;">
                      ⏱ Expires in 5 minutes
                    </div>
                  </td>
                </tr>
              </table>

              <!-- Security Notice -->
              <div style="background-color: #f1f5f9; border-left: 4px solid #2563eb; padding: 14px 16px; border-radius: 4px; margin-bottom: 24px;">
                <p style="margin: 0; color: #334155; font-size: 13px; line-height: 1.5;">
                  <strong>Security Warning:</strong> FinPulse representatives will never ask you for this code. Do not share it with anyone.
                </p>
              </div>

              <p style="margin: 0; color: #64748b; font-size: 13px; line-height: 1.5;">
                If you did not initiate this registration, please ignore this email. No financial data has been created and your email address remains secure.
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 24px 40px; text-align: center;">
              <p style="margin: 0; color: #94a3b8; font-size: 12px; line-height: 1.5;">
                &copy; ${new Date().getFullYear()} FinPulse Financial Management Engine. All rights reserved.
              </p>
              <p style="margin: 6px 0 0 0; color: #cbd5e1; font-size: 11px;">
                FinPulse Security &amp; Email Notification Service
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
    `;

    return this.sendMail({
      to: user.email,
      subject,
      text: textBody,
      html: htmlBody
    });
  }

  /**
   * Sends a 6-digit verification code when re-authenticating after >48 hours of inactivity.
   */
  public static async sendReauthVerificationEmail(user: { email: string; name: string; otp: string }) {
    const subject = 'FinPulse – Session Re-Verification Code';
    const textBody = `Hello ${user.name},\n\nYour FinPulse session has been inactive for over 48 hours and requires verification.\n\nYour 6-digit security verification code is: ${user.otp}\n\nThis code expires in 5 minutes. Never share this code with anyone.\n\nBest regards,\nThe FinPulse Security Team`;

    const htmlBody = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${subject}</title>
</head>
<body style="margin: 0; padding: 0; background-color: #0b0f19; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding: 40px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width: 560px; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 20px 40px rgba(0,0,0,0.3);">
          <tr>
            <td style="background: #0f172a; padding: 32px 40px; text-align: center; border-bottom: 2px solid #2563eb;">
              <h1 style="margin: 0; color: #ffffff; font-size: 22px; font-weight: 800;">FinPulse Session Verification</h1>
            </td>
          </tr>
          <tr>
            <td style="padding: 36px 40px;">
              <h2 style="margin: 0 0 16px 0; color: #0f172a; font-size: 18px; font-weight: 700;">Confirm Your Identity</h2>
              <p style="margin: 0 0 20px 0; color: #475569; font-size: 14px; line-height: 1.6;">
                Hello <strong>${escapeHtml(user.name)}</strong>,<br>
                For your protection after 48+ hours of inactivity, enter this 6-digit code to restore your FinPulse session:
              </p>
              <div style="background: #f8fafc; border: 2px dashed #cbd5e1; border-radius: 12px; padding: 20px; text-align: center; margin: 24px 0;">
                <div style="font-family: monospace; font-size: 36px; font-weight: 900; letter-spacing: 8px; color: #0f172a;">
                  ${user.otp}
                </div>
                <div style="font-size: 12px; font-weight: 600; color: #dc2626; margin-top: 8px;">
                  Expires in 5 minutes
                </div>
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
    `;

    return this.sendMail({
      to: user.email,
      subject,
      text: textBody,
      html: htmlBody
    });
  }

  /**
   * Sends password recovery authorization code.
   */
  public static async sendPasswordResetEmail(user: { email: string; name: string; otp: string }) {
    const subject = 'FinPulse – Your Password Reset Code';
    const textBody = `Hello ${user.name},\n\nWe received a request to reset your FinPulse password.\n\nYour 6-digit recovery code is: ${user.otp}\n\nThis code expires in 5 minutes.\n\nIf you did not request a password reset, please ignore this email and verify your account security.\n\nBest regards,\nThe FinPulse Security Team`;

    const htmlBody = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${subject}</title>
</head>
<body style="margin: 0; padding: 0; background-color: #0b0f19; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding: 40px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width: 560px; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 20px 40px rgba(0,0,0,0.3);">
          <tr>
            <td style="background: #0f172a; padding: 32px 40px; text-align: center; border-bottom: 2px solid #ef4444;">
              <img
                src="https://fin-pulse-bay.vercel.app/icons/finpulse-logo-128.png"
                alt="FinPulse"
                width="48"
                height="48"
                style="display: inline-block; width: 48px; height: 48px; border-radius: 12px; background: #081437; margin-bottom: 10px; border: 1px solid rgba(255,255,255,0.18);"
              />
              <h1 style="margin: 0; color: #ffffff; font-size: 22px; font-weight: 800;">FinPulse Security Recovery</h1>
            </td>
          </tr>
          <tr>
            <td style="padding: 36px 40px;">
              <h2 style="margin: 0 0 16px 0; color: #0f172a; font-size: 18px; font-weight: 700;">Password Recovery Authorization</h2>
              <p style="margin: 0 0 20px 0; color: #475569; font-size: 14px; line-height: 1.6;">
                Hello <strong>${escapeHtml(user.name)}</strong>,<br>
                We received an authorized request to reset the password for your FinPulse account. Use the code below:
              </p>
              <div style="background: #fef2f2; border: 2px dashed #f87171; border-radius: 12px; padding: 20px; text-align: center; margin: 24px 0;">
                <div style="font-family: monospace; font-size: 36px; font-weight: 900; letter-spacing: 8px; color: #991b1b;">
                  ${user.otp}
                </div>
                <div style="font-size: 12px; font-weight: 600; color: #dc2626; margin-top: 8px;">
                  ⏱ Code expires in 5 minutes
                </div>
              </div>
              <p style="margin: 0; color: #64748b; font-size: 13px; line-height: 1.5;">
                If you did not request this, please ensure your account credentials remain private.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
    `;

    return this.sendMail({
      to: user.email,
      subject,
      text: textBody,
      html: htmlBody
    });
  }

  /**
   * Credit card scheduled bill reminder
   */
  public static async sendCreditCardBillReminder(user: { email: string; name: string }, card: {
    cardName: string;
    lastFourDigits: string;
    outstandingPaise: number;
    dueDay: number;
  }) {
    const formattedAmount = (card.outstandingPaise / 100).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
    const subject = `FinPulse Bill Reminder: ${formattedAmount} due for ${card.cardName}`;
    const textBody = `Hello ${user.name},\n\nYour bill for ${card.cardName} (•••• ${card.lastFourDigits}) is pending settlement.\n\nCurrent Outstanding: ${formattedAmount}\nPayment Due Date: ${card.dueDay}th of month\n\nBest regards,\nFinPulse`;

    const htmlBody = `
      <div style="font-family: sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
        <h2 style="color: #0f172a; margin-top: 0;">Credit Card Payment Reminder</h2>
        <p>Hello <strong>${escapeHtml(user.name)}</strong>,</p>
        <p>Your upcoming bill for <strong>${escapeHtml(card.cardName)} (•••• ${card.lastFourDigits})</strong> is pending settlement.</p>
        <div style="background: #f8fafc; padding: 16px; border-radius: 8px; margin: 16px 0;">
          <p style="margin: 0 0 8px 0;"><strong>Outstanding Balance:</strong> <span style="color: #dc2626; font-size: 18px; font-weight: 700;">${formattedAmount}</span></p>
          <p style="margin: 0;"><strong>Payment Due Date:</strong> ${card.dueDay}th of the month</p>
        </div>
      </div>
    `;

    return this.sendMail({
      to: user.email,
      subject,
      text: textBody,
      html: htmlBody
    });
  }

  /**
   * Fixed deposit scheduled maturity reminder
   */
  public static async sendFDMaturityAlert(user: { email: string; name: string }, fd: {
    fdName: string;
    bankName: string;
    principalPaise: number;
    maturityAmountPaise: number;
    maturityDate: string;
    daysRemaining: number;
  }) {
    const formattedMaturity = (fd.maturityAmountPaise / 100).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
    const subject = `FinPulse Alert: Fixed Deposit ${fd.fdName} Matures Soon`;
    const textBody = `Hello ${user.name},\n\nYour Fixed Deposit "${fd.fdName}" with ${fd.bankName} is maturing on ${new Date(fd.maturityDate).toLocaleDateString()}.\n\nMaturity Value: ${formattedMaturity}\nDays Remaining: ${fd.daysRemaining}\n\nBest regards,\nFinPulse`;

    const htmlBody = `
      <div style="font-family: sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
        <h2 style="color: #0f172a; margin-top: 0;">Fixed Deposit Maturity Approaching</h2>
        <p>Hello <strong>${escapeHtml(user.name)}</strong>,</p>
        <p>Your Fixed Deposit <strong>${escapeHtml(fd.fdName)}</strong> with ${escapeHtml(fd.bankName)} reaches maturity on <strong>${new Date(fd.maturityDate).toLocaleDateString()}</strong> (${fd.daysRemaining} days remaining).</p>
        <div style="background: #f8fafc; padding: 16px; border-radius: 8px; margin: 16px 0;">
          <p style="margin: 0;"><strong>Maturity Payout Value:</strong> <span style="color: #16a34a; font-size: 18px; font-weight: 700;">${formattedMaturity}</span></p>
        </div>
      </div>
    `;

    return this.sendMail({
      to: user.email,
      subject,
      text: textBody,
      html: htmlBody
    });
  }

  /**
   * Security-critical OTP sent strictly to the protected admin email before soft-deleting an account.
   */
  public static async sendAdminDeletionOtpEmail(params: {
    recipientEmail: string;
    adminName: string;
    targetName: string;
    targetEmailMasked: string;
    otp: string;
  }) {
    const subject = `FinPulse Admin Security OTP: Account Deletion Confirmation`;
    const textBody = `Hello ${params.adminName},\n\nAn administrator account deletion request was initiated.\nTarget account: ${params.targetName} (${params.targetEmailMasked})\n\nYour 6-digit confirmation OTP: ${params.otp}\nValid for 5 minutes. Daily limit: 1 account deletion per calendar day.\n\nIf you did not initiate this request, do not share this code.`;
    const htmlBody = `
      <div style="font-family: sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
        <h2 style="color: #991b1b; margin-top: 0;">FinPulse Admin Account Deletion Verification</h2>
        <p>Hello <strong>${escapeHtml(params.adminName)}</strong>,</p>
        <p>Confirm soft-deletion &amp; anonymization for account <strong>${escapeHtml(params.targetName)}</strong> (${escapeHtml(params.targetEmailMasked)}):</p>
        <div style="text-align: center; margin: 20px 0; padding: 18px; background: #fef2f2; border: 1px solid #fecaca; border-radius: 10px;">
          <span style="font-size: 32px; font-family: monospace; font-weight: 800; letter-spacing: 6px; color: #b91c1c;">${escapeHtml(params.otp)}</span>
        </div>
        <p style="font-size: 12px; color: #64748b;">Expires in 5 minutes. Strictly limited to 1 account deletion per day.</p>
      </div>
    `;
    return this.sendMail({
      to: params.recipientEmail,
      subject,
      text: textBody,
      html: htmlBody,
    });
  }

  /**
   * Idempotent campaign / release announcement / obligation reminder email via outbox deduplication.
   */
  public static async sendIdempotentOutboxEmail(params: {
    to: string;
    subject: string;
    text: string;
    html: string;
    eventKey: string;
    templateName: string;
    recipientUserId: string;
  }): Promise<{ delivered: boolean; deduplicated?: boolean; messageId?: string; error?: string }> {
    const existing = await findOutboxByEventKey(params.eventKey);
    if (existing && existing.status === 'sent') {
      return {
        delivered: true,
        deduplicated: true,
        messageId: existing.messageId || 'dedup',
      };
    }

    const outboxId = existing?.id || `outbox-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const nowIso = new Date().toISOString();

    try {
      const sent = await this.sendMail({
        to: params.to,
        subject: params.subject,
        text: params.text,
        html: params.html,
      });
      await persistOutboxRecord({
        id: outboxId,
        eventKey: params.eventKey,
        recipientMasked: maskEmail(params.to),
        subject: params.subject,
        provider: 'brevo',
        status: 'sent',
        messageId: sent.messageId,
        createdAt: existing?.createdAt || nowIso,
      });
      return { delivered: true, messageId: sent.messageId };
    } catch (err: any) {
      const safeErr = redactEmailMetadataText(err?.message || 'Delivery failed', 140);
      await persistOutboxRecord({
        id: outboxId,
        eventKey: params.eventKey,
        recipientMasked: maskEmail(params.to),
        subject: params.subject,
        provider: 'brevo',
        status: 'failed',
        error: safeErr,
        createdAt: existing?.createdAt || nowIso,
      }).catch(() => {});
      return { delivered: false, error: safeErr };
    }
  }

  public static async sendObligationReminderEmail(
    user: { id: string; email: string; name: string },
    ob: {
      id: string;
      type: 'borrow' | 'lend' | 'refundable_deposit';
      counterpartyName: string;
      outstandingAmountInPaise: number;
      dueDate?: string;
      status: string;
      dateKey: string;
    }
  ) {
    const formattedAmt = (ob.outstandingAmountInPaise / 100).toLocaleString('en-IN', {
      style: 'currency',
      currency: 'INR',
    });
    const label =
      ob.type === 'borrow'
        ? 'Money Borrowed Repayment'
        : ob.type === 'lend'
        ? 'Money Lent Recovery'
        : 'Refundable Deposit Return';
    const subject = `FinPulse ${ob.status === 'Overdue' ? 'Overdue ' : ''}Reminder: ${label} (${formattedAmt})`;
    const dueLabel = ob.dueDate ? ob.dueDate.slice(0, 10) : 'Upcoming';
    const text = `Hello ${user.name},\n\nThis is a reminder regarding your ${label} with ${ob.counterpartyName}.\nOutstanding Balance: ${formattedAmt}\nDue Date: ${dueLabel}\nStatus: ${ob.status}\n\nOpen FinPulse -> Money Owed & Deposits to record a partial or full settlement.`;
    const html = `
      <div style="font-family: sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
        <h2 style="color: #0f172a; margin-top: 0;">${escapeHtml(label)} Reminder</h2>
        <p>Hello <strong>${escapeHtml(user.name)}</strong>,</p>
        <p><strong>Counterparty:</strong> ${escapeHtml(ob.counterpartyName)}</p>
        <p><strong>Outstanding Balance:</strong> <span style="font-weight: 700; color: #2563eb;">${formattedAmt}</span></p>
        <p><strong>Due Date:</strong> ${escapeHtml(dueLabel)} · <strong>Status:</strong> ${escapeHtml(ob.status)}</p>
      </div>
    `;
    return this.sendIdempotentOutboxEmail({
      to: user.email,
      subject,
      text,
      html,
      eventKey: `obligation:${ob.id}:${ob.dateKey}`,
      templateName: 'obligation_reminder',
      recipientUserId: user.id,
    });
  }
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export function redactEmailMetadataText(raw: string, maxLen = 72): string {
  return String(raw || '')
    .replace(/(AIza|AQ\.|xkeysib-|xsmtpsib-)[A-Za-z0-9._-]+/g, '[redacted]')
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[redacted]')
    .replace(/(?:\+91[\s-]?)?\b[6-9]\d{4}[\s-]?\d{5}\b/g, '[redacted]')
    .replace(/\b(?:\d[ -]?){9,19}\b/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}
