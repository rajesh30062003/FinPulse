import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import cookieParser from 'cookie-parser';

let tempDir = '';
let getDb: any;
let saveDatabase: any;
let provisionVerifiedAdminRole: any;
let setDatabasePersistenceForTest: any;
let releaseDailyDeletionQuotaAtomic: any;
let EmailServiceRef: any;
let origSendMail: any;
let SchedulerServiceRef: any;
let getDashboardSummaryReport: any;
let getAnalyticsOverview: any;
let apiRouter: any;
let server: http.Server | null = null;
let baseUrl = '';

const sentEmails: Array<{ to: string; subject: string; text: string; html: string }> = [];
let failEmailRecipientPrefix = '';

async function startServer() {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api', apiRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server!.address() as { port: number };
      baseUrl = `http://127.0.0.1:${addr.port}/api`;
      resolve();
    });
  });
}

async function stopServer() {
  if (!server) return;
  const s = server;
  server = null;
  (s as any).closeAllConnections?.();
  await new Promise<void>((resolve) => s.close(() => resolve()));
}

function resetDb() {
  const db = getDb();
  db.users = [];
  db.bankAccounts = [];
  db.cashWallets = [];
  db.creditCards = [];
  db.transactions = [];
  db.budgetAllocations = [];
  db.investments = [];
  db.fixedDeposits = [];
  db.emergencyFunds = [];
  db.savingsGoals = [];
  db.notifications = [];
  db.emailLogs = [];
  db.refreshTokens = [];
  db.emailVerifications = [];
  db.emailOutbox = [];
  db.adminAuditLogs = [];
  db.moneyObligations = [];
  db.adminDeletionQuotas = [];
  db.broadcastCampaigns = [];
  db.releaseDrafts = [];
  saveDatabase();
}

async function registerVerifyAndLogin(email: string, password: string, name: string) {
  const beforeLen = sentEmails.length;
  const regRes = await fetch(`${baseUrl}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, email, password, confirmPassword: password }),
  });
  const regData: any = await regRes.json();
  assert.ok(regRes.status === 200 || regRes.status === 201, `Register failed: ${JSON.stringify(regData)}`);
  if (regData.requiresVerification) {
    const mail = sentEmails.slice(beforeLen).find((m) => m.to.toLowerCase() === email.toLowerCase());
    const match = mail?.text?.match(/\b(\d{6})\b/) || mail?.subject?.match(/\b(\d{6})\b/);
    assert.ok(match, 'Expected registration OTP email');
    const verRes = await fetch(`${baseUrl}/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, otp: match[1] }),
    });
    const verData: any = await verRes.json();
    assert.equal(verRes.status, 200);
    return verData;
  }
  return regData;
}

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'finpulse-mod123-'));
  process.env.FINPULSE_DATA_DIR = tempDir;
  process.env.JWT_SECRET = 'mod123-jwt-secret-key-at-least-32-characters!!';
  process.env.JWT_REFRESH_SECRET = 'mod123-refresh-secret-key-at-least-32-chars!!';
  process.env.NODE_ENV = 'test';
  process.env.RATE_LIMIT_LOGIN_IP_MAX = '1000';
  process.env.RATE_LIMIT_REGISTER_IP_MAX = '1000';
  process.env.RATE_LIMIT_OTP_IP_MAX = '1000';

  const dbMod = await import('../../db.js');
  getDb = dbMod.getDb;
  saveDatabase = dbMod.saveDatabase;
  provisionVerifiedAdminRole = dbMod.provisionVerifiedAdminRole;
  setDatabasePersistenceForTest = dbMod.setDatabasePersistenceForTest;
  releaseDailyDeletionQuotaAtomic = dbMod.releaseDailyDeletionQuotaAtomic;
  setDatabasePersistenceForTest({
    enabled: false,
    dataDir: tempDir,
    dbFilePath: path.join(tempDir, 'db.json'),
  });

  const emailMod = await import('../emailService.js');
  EmailServiceRef = emailMod.EmailService;
  origSendMail = EmailServiceRef.sendMail;
  EmailServiceRef.sendMail = async (payload: { to: string; subject: string; text: string; html: string }) => {
    if (failEmailRecipientPrefix && payload.to.toLowerCase().startsWith(failEmailRecipientPrefix.toLowerCase())) {
      const err: any = new Error('Simulated transient recipient mail error');
      err.statusCode = 503;
      throw err;
    }
    sentEmails.push(payload);
    return { messageId: `test-mail-${sentEmails.length}` };
  };

  const schedMod = await import('../scheduler.js');
  SchedulerServiceRef = schedMod.SchedulerService;

  const analyticsMod = await import('../analyticsService.js');
  getDashboardSummaryReport = analyticsMod.getDashboardSummaryReport;
  getAnalyticsOverview = analyticsMod.getAnalyticsOverview;

  const apiMod = await import('../../routes/api.js');
  apiRouter = apiMod.default;
  await startServer();
});

beforeEach(() => {
  failEmailRecipientPrefix = '';
  sentEmails.length = 0;
  resetDb();
});

after(async () => {
  if (EmailServiceRef && origSendMail) {
    EmailServiceRef.sendMail = origSendMail;
  }
  await stopServer();
  if (tempDir && fs.existsSync(tempDir)) {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Module 1: Strict RBAC (no auto-admin by email), safe user directory (no financial PII), OTP deletion, and atomic 1/day concurrent limit', async () => {
  const adminEmail = 'finalsemprojectmail@gmail.com';
  const candidate = await registerVerifyAndLogin(adminEmail, 'AdminPass#123', 'Primary Admin');
  const userA = await registerVerifyAndLogin('alice@example.com', 'UserPass#123', 'Alice User');
  const userB = await registerVerifyAndLogin('bob@example.com', 'UserPass#123', 'Bob User');

  // 1. Registered email finalsemprojectmail@gmail.com does NOT automatically grant admin privileges!
  assert.equal(candidate.user.isAdmin, false);
  const deniedBeforePromo = await fetch(`${baseUrl}/admin/overview`, {
    headers: { Authorization: `Bearer ${candidate.accessToken}` },
  });
  assert.equal(deniedBeforePromo.status, 403);

  // 2. Normal user blocked from all admin endpoints & audited
  const normalRes = await fetch(`${baseUrl}/admin/users`, {
    headers: { Authorization: `Bearer ${userA.accessToken}` },
  });
  assert.equal(normalRes.status, 403);

  // 3. Server-side protected role assignment promotes verified finalsemprojectmail@gmail.com
  const promoted = await provisionVerifiedAdminRole(adminEmail, { operatorContext: 'test-suite' });
  assert.equal(promoted.role, 'admin');

  // Refresh login so token & user reflect admin
  const adminLoginRes = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: adminEmail, password: 'AdminPass#123' }),
  });
  const adminSession: any = await adminLoginRes.json();
  assert.equal(adminLoginRes.status, 200);
  assert.equal(adminSession.user.isAdmin, true);

  // 4. Add personal bank balance + transaction for Alice; ensure Admin Directory NEVER exposes financial fields
  const aliceBanksRes = await fetch(`${baseUrl}/accounts`, {
    headers: { Authorization: `Bearer ${userA.accessToken}` },
  });
  const aliceBanks: any[] = await aliceBanksRes.json();
  await fetch(`${baseUrl}/transactions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.accessToken}` },
    body: JSON.stringify({
      type: 'income',
      mainCategory: 'Other',
      subCategory: 'Salary',
      amountInPaise: 990000,
      paymentMethod: 'Bank Account',
      destinationAccountId: aliceBanks[0].id,
      description: 'Alice Secret Salary',
    }),
  });

  const ovRes = await fetch(`${baseUrl}/admin/overview`, {
    headers: { Authorization: `Bearer ${adminSession.accessToken}` },
  });
  const overview: any = await ovRes.json();
  assert.equal(ovRes.status, 200);
  assert.equal(overview.totalUsers, 3);
  assert.equal(overview.adminUsers, 1);
  assert.equal(overview.publicUsers, 2);

  const usersRes = await fetch(`${baseUrl}/admin/users`, {
    headers: { Authorization: `Bearer ${adminSession.accessToken}` },
  });
  const usersBody: any = await usersRes.json();
  assert.equal(usersRes.status, 200);
  assert.equal(usersBody.users.length, 3);
  for (const row of usersBody.users) {
    assert.deepEqual(
      Object.keys(row).sort(),
      ['accountStatus', 'createdAt', 'email', 'id', 'isVerified', 'name', 'role'].sort()
    );
    assert.equal((row as any).balanceInPaise, undefined);
    assert.equal((row as any).passwordHash, undefined);
  }

  // 5. Request Deletion OTP for Alice & Bob (sent strictly to finalsemprojectmail@gmail.com)
  sentEmails.length = 0;
  const otpReqA = await fetch(`${baseUrl}/admin/users/${userA.user.id}/delete/request-otp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminSession.accessToken}` },
  });
  assert.equal(otpReqA.status, 200);
  const otpA = sentEmails[0]?.text.match(/\b(\d{6})\b/)?.[1] || '';
  assert.equal(sentEmails[0]?.to.toLowerCase(), adminEmail);
  assert.ok(/^\d{6}$/.test(otpA));
  assert.equal(sentEmails[0]?.subject.includes(otpA), false, 'Admin deletion OTP must NEVER be exposed in email subject');

  // Reject wrong OTP without burning daily quota
  const badOtpRes = await fetch(`${baseUrl}/admin/users/${userA.user.id}/delete/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSession.accessToken}` },
    body: JSON.stringify({ otp: '000000', confirmation: 'DELETE_USER' }),
  });
  assert.equal(badOtpRes.status, 400);

  // Request OTP for Bob too so we can race concurrent confirmation requests against the 1/day limit
  const otpReqB = await fetch(`${baseUrl}/admin/users/${userB.user.id}/delete/request-otp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminSession.accessToken}` },
  });
  assert.equal(otpReqB.status, 200);
  const otpB = sentEmails[1]?.text.match(/\b(\d{6})\b/)?.[1] || '';
  assert.ok(/^\d{6}$/.test(otpB));

  // 6. Concurrent deletion attempts -> strictly 1 succeeds, 1 rejected 409 DAILY_DELETION_LIMIT_REACHED
  const [delA, delB] = await Promise.all([
    fetch(`${baseUrl}/admin/users/${userA.user.id}/delete/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSession.accessToken}` },
      body: JSON.stringify({ otp: otpA, confirmation: 'DELETE_USER' }),
    }),
    fetch(`${baseUrl}/admin/users/${userB.user.id}/delete/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSession.accessToken}` },
      body: JSON.stringify({ otp: otpB, confirmation: 'DELETE_USER' }),
    }),
  ]);
  const statuses = [delA.status, delB.status].sort();
  assert.deepEqual(statuses, [200, 409], 'Concurrent deletions must atomically enforce 1-per-day limit');

  // Re-trying deletion of the already soft-deleted user returns 404; re-trying remaining active user hits 409 daily limit
  const deletedUserId = delA.status === 200 ? userA.user.id : userB.user.id;
  const remainingUserId = delA.status === 200 ? userB.user.id : userA.user.id;
  const usedOtpWinner = delA.status === 200 ? otpA : otpB;
  const unusedOtpLoser = delA.status === 200 ? otpB : otpA;

  const alreadyDeletedRes = await fetch(`${baseUrl}/admin/users/${deletedUserId}/delete/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSession.accessToken}` },
    body: JSON.stringify({ otp: usedOtpWinner, confirmation: 'DELETE_USER' }),
  });
  assert.equal(alreadyDeletedRes.status, 404);

  const secondSameDayRes = await fetch(`${baseUrl}/admin/users/${remainingUserId}/delete/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSession.accessToken}` },
    body: JSON.stringify({ otp: unusedOtpLoser, confirmation: 'DELETE_USER' }),
  });
  assert.equal(secondSameDayRes.status, 409);

  // Soft-deleted user anonymized while audit transactions remain intact, and cannot login anymore
  const deletedUserObj = getDb().users.find((u: any) => u.accountStatus === 'deleted');
  assert.ok(deletedUserObj?.anonymized === true);
  assert.ok(deletedUserObj.email.includes('@anonymized.finpulse.local'));
  const txsKept = getDb().transactions.filter((t: any) => t.description === 'Alice Secret Salary');
  assert.equal(txsKept.length, 1, 'Financial audit ledger records must be preserved on soft-delete');

  // Verify expired OTP and reused single-use OTP are rejected cleanly
  const userC = await registerVerifyAndLogin('carol@example.com', 'UserPass#123', 'Carol User');
  const todayKey = new Date().toISOString().slice(0, 10);
  await releaseDailyDeletionQuotaAtomic(todayKey);
  getDb().adminDeletionQuotas = [];
  saveDatabase();

  const otpReqC = await fetch(`${baseUrl}/admin/users/${userC.user.id}/delete/request-otp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminSession.accessToken}` },
  });
  assert.equal(otpReqC.status, 200);
  const otpC = sentEmails[sentEmails.length - 1]?.text.match(/\b(\d{6})\b/)?.[1] || '';
  assert.ok(/^\d{6}$/.test(otpC));
  const verifC = (getDb().emailVerifications || []).find(
    (v: any) => v.purpose === 'admin_delete' && v.metadata?.targetUserId === userC.user.id
  );
  assert.ok(verifC, 'Expected stored admin deletion verification record');
  verifC.expiresAt = Date.now() - 10_000;
  const expiredRes = await fetch(`${baseUrl}/admin/users/${userC.user.id}/delete/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSession.accessToken}` },
    body: JSON.stringify({ otp: otpC, confirmation: 'DELETE_USER' }),
  });
  assert.equal(expiredRes.status, 400);
  // Attempting reuse of expired/invalidated OTP fails cleanly without consuming quota
  const reusedAfterExpiry = await fetch(`${baseUrl}/admin/users/${userC.user.id}/delete/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSession.accessToken}` },
    body: JSON.stringify({ otp: otpC, confirmation: 'DELETE_USER' }),
  });
  assert.equal(reusedAfterExpiry.status, 400);
  const quotaAfterFailedOtp = (getDb().adminDeletionQuotas || []).filter((q: any) => q.dateKey === todayKey);
  assert.equal(quotaAfterFailedOtp.length, 0, 'Failed/expired OTP must release daily deletion reservation');
});

test('Module 2: Broadcast preview/send, delivery failure retry without duplicates, and release announcement explicit approval workflow', async () => {
  const adminEmail = 'finalsemprojectmail@gmail.com';
  await registerVerifyAndLogin(adminEmail, 'AdminPass#123', 'Admin');
  await registerVerifyAndLogin('gooduser@example.com', 'Pass#123', 'Good User');
  await registerVerifyAndLogin('flaky@example.com', 'Pass#123', 'Flaky Mail User');
  await provisionVerifiedAdminRole(adminEmail);

  const adminLogin: any = await (
    await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: adminEmail, password: 'AdminPass#123' }),
    })
  ).json();

  // Preview eligible recipients
  const prevRes = await fetch(`${baseUrl}/admin/emails/preview`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminLogin.accessToken}` },
    body: JSON.stringify({
      subject: 'Scheduled Maintenance Notice',
      bodyText: 'FinPulse services will perform brief database indexing tonight at 02:00 IST.',
      audienceGroup: 'non_admin_verified',
    }),
  });
  const prevData: any = await prevRes.json();
  assert.equal(prevRes.status, 200);
  assert.equal(prevData.recipientCount, 2);

  // Inject simulated delivery failure for flaky@example.com -> gooduser sent, flaky failed
  sentEmails.length = 0;
  failEmailRecipientPrefix = 'flaky@';
  const sendRes = await fetch(`${baseUrl}/admin/emails/broadcast`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminLogin.accessToken}` },
    body: JSON.stringify({
      subject: 'Scheduled Maintenance Notice',
      bodyText: 'FinPulse services will perform brief database indexing tonight at 02:00 IST.',
      audienceGroup: 'non_admin_verified',
    }),
  });
  const sendData: any = await sendRes.json();
  assert.equal(sendRes.status, 201);
  assert.equal(sendData.campaign.counts.sent, 1);
  assert.equal(sendData.campaign.counts.failed, 1);

  // Recover recipient & retry failed deliveries -> gooduser MUST NOT get duplicate email!
  failEmailRecipientPrefix = '';
  sentEmails.length = 0;
  const retryRes = await fetch(`${baseUrl}/admin/emails/campaigns/${sendData.campaign.id}/retry`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminLogin.accessToken}` },
  });
  const retryData: any = await retryRes.json();
  assert.equal(retryRes.status, 200);
  assert.equal(retryData.campaign.counts.sent, 2);
  assert.equal(retryData.campaign.counts.failed, 0);
  assert.equal(sentEmails.length, 1, 'Retry must email ONLY failed recipient without duplicating delivered recipients');
  assert.equal(sentEmails[0].to, 'flaky@example.com');

  // Release announcement draft generation requires explicit approval before broadcasting
  sentEmails.length = 0;
  const detectRes = await fetch(`${baseUrl}/admin/emails/release-drafts/detect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminLogin.accessToken}` },
    body: JSON.stringify({
      platform: 'android',
      version: '9.9.9',
      releaseNotes: ['Offline-first Vault sync', 'Borrow/Lend/Deposit tracker'],
      updateInstructions: 'Open FinPulse Android -> Update Center.',
    }),
  });
  const detectBody: any = await detectRes.json();
  const draft = detectBody.drafts.find((d: any) => d.version === '9.9.9');
  assert.ok(draft);
  assert.equal(draft.status, 'pending_approval');
  assert.equal(sentEmails.length, 0, 'Release draft must NEVER broadcast automatically without explicit admin approval');

  // Reject unconfirmed approval
  const unconfirmed = await fetch(`${baseUrl}/admin/emails/release-drafts/${draft.id}/approve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminLogin.accessToken}` },
    body: JSON.stringify({ confirmed: false }),
  });
  assert.equal(unconfirmed.status, 400);

  // Explicit approval sends broadcast & marks draft approved_and_sent
  const approved = await fetch(`${baseUrl}/admin/emails/release-drafts/${draft.id}/approve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminLogin.accessToken}` },
    body: JSON.stringify({ confirmed: true, audienceGroup: 'all_verified' }),
  });
  const approvedBody: any = await approved.json();
  assert.equal(approved.status, 200);
  assert.equal(approvedBody.draft.status, 'approved_and_sent');
  assert.equal(sentEmails.length, 3);
});

test('Module 3 & Reminders: Borrowing, Lending, Refundable Deposits, Partial/Duplicate/Overpayment guards, Dashboard Exclusion & Isolated Reminders', async () => {
  const userA = await registerVerifyAndLogin('obl-a@example.com', 'Pass#123', 'Owner A');
  const userB = await registerVerifyAndLogin('obl-b@example.com', 'Pass#123', 'Owner B');

  const banksA: any[] = await (
    await fetch(`${baseUrl}/accounts`, { headers: { Authorization: `Bearer ${userA.accessToken}` } })
  ).json();
  const bankId = banksA[0].id;

  // Give Owner A ₹10,000 initial bank balance via normal opening adjustment (income test baseline = ₹0!)
  const db = getDb();
  const bankDoc = db.bankAccounts.find((b: any) => b.id === bankId);
  bankDoc.balanceInPaise = 1000000; // ₹10,000
  saveDatabase();

  // 1. Borrow ₹5,000 -> Bank increases to ₹15,000, regular income stays ₹0!
  const borrowRes = await fetch(`${baseUrl}/obligations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.accessToken}` },
    body: JSON.stringify({
      type: 'borrow',
      counterpartyName: 'Friend Rohan',
      amountInPaise: 500000,
      dueDate: new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10), // due in 2 days -> reminder due!
      description: 'Short-term emergency bridge',
      paymentMethod: 'Bank Account',
      accountId: bankId,
      idempotencyKey: 'obl-borrow-1',
    }),
  });
  const borrowItem: any = await borrowRes.json();
  assert.equal(borrowRes.status, 201);
  assert.equal(borrowItem.status, 'Pending');

  // 2. Lend ₹2,000 -> Bank drops from ₹15,000 to ₹13,000, regular expenses stay ₹0!
  const lendRes = await fetch(`${baseUrl}/obligations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.accessToken}` },
    body: JSON.stringify({
      type: 'lend',
      counterpartyName: 'Colleague Kabir',
      amountInPaise: 200000,
      dueDate: '2026-01-01', // past -> Overdue!
      description: 'Conference travel advance',
      paymentMethod: 'Bank Account',
      accountId: bankId,
    }),
  });
  const lendItem: any = await lendRes.json();
  assert.equal(lendRes.status, 201);
  assert.equal(lendItem.status, 'Overdue');

  // 3. Refundable Deposit ₹3,000 -> Bank drops to ₹10,000, regular expenses stay ₹0!
  const depRes = await fetch(`${baseUrl}/obligations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.accessToken}` },
    body: JSON.stringify({
      type: 'refundable_deposit',
      counterpartyName: 'Oakwood Apartments',
      amountInPaise: 300000,
      description: 'Rental security deposit',
      paymentMethod: 'Bank Account',
      accountId: bankId,
    }),
  });
  const depItem: any = await depRes.json();
  assert.equal(depRes.status, 201);

  // 4. Partial repayments & refunds + Duplicate + Overpayment guards
  const partialBorrow = await fetch(`${baseUrl}/obligations/${borrowItem.id}/settle`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.accessToken}` },
    body: JSON.stringify({
      amountInPaise: 200000,
      paymentMethod: 'Bank Account',
      accountId: bankId,
      idempotencyKey: 'settle-borrow-1',
    }),
  });
  const partialBody: any = await partialBorrow.json();
  assert.equal(partialBorrow.status, 200);
  assert.equal(partialBody.status, 'Partially settled');
  assert.equal(partialBody.outstandingAmountInPaise, 300000);

  // Replay exact idempotency key -> blocked 409 without duplicate settlement!
  const dupSettle = await fetch(`${baseUrl}/obligations/${borrowItem.id}/settle`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.accessToken}` },
    body: JSON.stringify({
      amountInPaise: 200000,
      paymentMethod: 'Bank Account',
      accountId: bankId,
      idempotencyKey: 'settle-borrow-1',
    }),
  });
  assert.equal(dupSettle.status, 409);

  // Overpayment (>3,000 remaining) rejected cleanly unless explicit allowOverpayment
  const overpay = await fetch(`${baseUrl}/obligations/${borrowItem.id}/settle`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.accessToken}` },
    body: JSON.stringify({
      amountInPaise: 350000,
      paymentMethod: 'Bank Account',
      accountId: bankId,
    }),
  });
  assert.equal(overpay.status, 400);

  // Partial deposit refund -> ₹1,500 returned
  const depRefund = await fetch(`${baseUrl}/obligations/${depItem.id}/settle`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.accessToken}` },
    body: JSON.stringify({
      amountInPaise: 150000,
      paymentMethod: 'Bank Account',
      accountId: bankId,
    }),
  });
  assert.equal(depRefund.status, 200);

  // 5. Strict Owner Isolation (User B cannot access/settle User A's records)
  const crossSettle = await fetch(`${baseUrl}/obligations/${borrowItem.id}/settle`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userB.accessToken}` },
    body: JSON.stringify({ amountInPaise: 1000 }),
  });
  assert.equal(crossSettle.status, 404);

  // 6. Accounting Integration Exclusion Rules: regular monthly income & expenses MUST remain 0!
  const currentMonth = new Date().toISOString().slice(0, 7);
  const dashSummary = await getDashboardSummaryReport(userA.user.id, currentMonth);
  const analytics = await getAnalyticsOverview(userA.user.id, { monthYear: currentMonth, period: 'monthly' });
  assert.equal(dashSummary.totalMonthlyIncomePaise, 0, 'Borrowing & deposit refunds must NOT count as ordinary income');
  assert.equal(dashSummary.totalMonthlyExpensesPaise, 0, 'Lending, loan repayments & deposits must NOT count as ordinary expenses');
  assert.equal(analytics.summary.totalIncomePaise, 0);
  assert.equal(analytics.summary.totalExpensePaise, 0);
  // Bank balance: 10000 + 5000 - 2000 - 3000 - 2000 + 1500 = 9500 INR (950000 paise)
  assert.equal(dashSummary.totalBankPaise, 950000);

  // 7. Payment Reminder Recipient Isolation & Deduplication
  sentEmails.length = 0;
  await SchedulerServiceRef.runChecks();
  // Owner A has due & overdue obligations -> notified ONLY to obl-a@example.com, never to obl-b@example.com!
  assert.ok(sentEmails.length >= 1);
  assert.ok(sentEmails.every((m) => m.to.toLowerCase() === 'obl-a@example.com'));

  // Re-running scheduler immediately does not duplicate reminders
  const firstCount = sentEmails.length;
  await SchedulerServiceRef.runChecks();
  assert.equal(sentEmails.length, firstCount, 'Duplicate obligation reminders must not be sent');
});
