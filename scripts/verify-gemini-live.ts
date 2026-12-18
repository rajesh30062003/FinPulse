import 'dotenv/config';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { getDb } from '../backend/db.js';
import { buildSanitizedAiFinancialContext } from '../backend/services/aiContextService.js';
import {
  DEFAULT_GEMINI_MODEL,
  FinPulseGeminiService,
  GeminiServiceError,
  resolveGeminiApiKey,
  resolveGeminiModel,
  resolveGeminiThinkingLevel,
} from '../backend/services/geminiService.js';

function redactSecret(text: string): string {
  const key = process.env.GEMINI_API_KEY?.trim();
  let sanitized = String(text || '').replace(/(AIza|AQ\.)[A-Za-z0-9._-]+/g, '[REDACTED_KEY]');
  if (key && key.length >= 6) {
    sanitized = sanitized.split(key).join('[REDACTED_KEY]');
  }
  return sanitized;
}

function seedTemporaryLiveTestContext() {
  const db = getDb();
  const snapshot = JSON.stringify(db);
  const userId = 'live-gemini-verify-user';

  db.users.push({
    id: userId,
    name: 'Live Verify User',
    email: 'live-verify@example.local',
    passwordHash: '$2b$10$redacted',
    isVerified: true,
    currency: 'INR',
    monthlyBudgetInPaise: 4500000,
    reminderDayOfMonth: 25,
    emailNotificationsEnabled: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  });

  db.bankAccounts.push({
    id: 'live-bank-1',
    userId,
    bankName: 'HDFC Bank',
    accountHolderName: 'Live Verify User',
    accountType: 'Savings',
    accountNickname: 'Primary',
    accountNumberMasked: 'XXXX-0001',
    balanceInPaise: 15000000, // ₹1,50,000
    openingBalanceInPaise: 12000000,
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  });

  db.cashWallets.push({
    id: 'live-cash-1',
    userId,
    balanceInPaise: 500000, // ₹5,000
    updatedAt: '2026-12-01T00:00:00.000Z',
  });

  db.transactions.push(
    {
      id: 'live-tx-inc',
      userId,
      date: '2026-12-01',
      type: 'income',
      mainCategory: 'Other',
      subCategory: 'Salary',
      amountInPaise: 8500000, // ₹85,000
      paymentMethod: 'Bank Account',
      destinationAccountId: 'live-bank-1',
      description: 'Monthly Salary',
      status: 'Completed',
      createdAt: '2026-12-01T09:00:00.000Z',
    },
    {
      id: 'live-tx-exp',
      userId,
      date: '2026-12-05',
      type: 'expense',
      mainCategory: 'Essential',
      subCategory: 'Groceries',
      amountInPaise: 1800000, // ₹18,000
      paymentMethod: 'UPI',
      sourceAccountId: 'live-bank-1',
      description: 'Monthly Groceries',
      status: 'Completed',
      createdAt: '2026-12-05T12:00:00.000Z',
    }
  );

  db.fixedDeposits.push({
    id: 'live-fd-1',
    userId,
    bankName: 'SBI',
    fdName: 'Core FD',
    principalInPaise: 5000000, // ₹50,000
    interestRate: 7.5,
    compoundingFrequency: 'Quarterly',
    startDate: '2026-01-01',
    maturityDate: '2027-01-01',
    durationMonths: 12,
    maturityAmountInPaise: 5385000,
    interestEarnedInPaise: 385000,
    autoRenewal: false,
    status: 'Active',
    remindersSent: [],
  });

  return {
    userId,
    restore: () => {
      Object.assign(db, JSON.parse(snapshot));
    },
  };
}

async function runMinimalPing(apiKey: string, model: string) {
  const ai = new GoogleGenAI({ apiKey, httpOptions: { timeout: 120_000 } });
  const thinkingLevel = resolveGeminiThinkingLevel(model);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120_000);

  try {
    const startMs = Date.now();
    const res = await ai.models.generateContent({
      model,
      contents: 'Return JSON confirming model connectivity with status "ok" and currency "INR".',
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            status: { type: Type.STRING },
            currency: { type: Type.STRING },
          },
          required: ['status', 'currency'],
        },
        maxOutputTokens: 400,
        temperature: 0,
        ...(thinkingLevel ? { thinkingConfig: { thinkingLevel } } : {}),
        abortSignal: controller.signal,
      },
    });
    return {
      ok: true as const,
      latencyMs: Date.now() - startMs,
      thinkingLevel: thinkingLevel ?? 'omitted',
      rawText: res.text || '',
      parsed: JSON.parse(res.text || '{}'),
      usage: res.usageMetadata,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const apiKey = resolveGeminiApiKey();
  const model = resolveGeminiModel();
  const thinkingLevel = resolveGeminiThinkingLevel(model);

  console.log(`FinPulse Live Gemini Connectivity Check`);
  console.log(`- Default Model Config : ${DEFAULT_GEMINI_MODEL}`);
  console.log(`- Active Model Target  : ${model}`);
  console.log(`- Thinking Level       : ${thinkingLevel ?? 'omitted'}`);
  console.log(`- GEMINI_API_KEY State : ${apiKey ? 'present (redacted)' : 'missing/invalid'}`);

  if (!apiKey) {
    console.error('ERROR [AI_NOT_CONFIGURED]: Set GEMINI_API_KEY in the runtime environment before running live verification.');
    process.exit(1);
  }

  // Step 1: Minimal live ping (zero fallback)
  try {
    const ping = await runMinimalPing(apiKey, model);
    console.log(
      `PASS Step 1 (Minimal Connectivity): status=${ping.parsed?.status}, currency=${ping.parsed?.currency}, latency=${ping.latencyMs}ms, tokens=${JSON.stringify(ping.usage || {})}`
    );
  } catch (err: any) {
    console.error('FAIL Step 1 (Minimal Connectivity):', {
      status: err?.status,
      code: err?.code,
      name: err?.name,
      message: redactSecret(err?.message || String(err)),
    });
    process.exit(2);
  }

  // Step 2 & 3: Live Insights + Chat through FinPulseGeminiService against real model
  const { userId, restore } = seedTemporaryLiveTestContext();
  try {
    const service = new FinPulseGeminiService();
    const ctx = await buildSanitizedAiFinancialContext(userId, '2026-12');

    const insightsRes = await service.generateComprehensiveInsights(userId, {
      monthYear: '2026-12',
      forceRefresh: true,
      contextOverride: ctx,
    });

    console.log('PASS Step 2 (Structured AI Insights):', {
      model: insightsRes.model,
      healthScore: insightsRes.insights.health.scoreOutOf100,
      healthStatus: insightsRes.insights.health.statusLabel,
      overrunRisk: insightsRes.insights.budget.overrunRiskLevel,
      topCategoriesCount: insightsRes.insights.spending.highestCategories.length,
      budgetRecsCount: insightsRes.insights.spending.recommendedCategoryBudgets.length,
      verifiedNetWorthInr: insightsRes.verifiedSnapshot.netWorthInr,
      usage: insightsRes.usage,
    });

    const chatRes = await service.answerAssistantQuestion(userId, {
      message: 'Where did my money go this month and how much did I save? Answer briefly in ₹.',
      monthYear: '2026-12',
      contextOverride: ctx,
    });

    console.log('PASS Step 3 (Live AI Chat):', {
      model: chatRes.model,
      replyLength: chatRes.reply.length,
      hasRupeeSymbol: chatRes.reply.includes('₹') || /INR/i.test(chatRes.reply),
      highlightsCount: chatRes.highlights?.length ?? 0,
      usage: chatRes.usage,
    });
  } catch (err: any) {
    if (err instanceof GeminiServiceError) {
      console.error(`FAIL Service Verification [${err.code} HTTP ${err.status}]: ${redactSecret(err.message)}`);
    } else {
      console.error('FAIL Service Verification:', redactSecret(err?.message || String(err)));
    }
    process.exit(3);
  } finally {
    restore();
  }
}

void main();
