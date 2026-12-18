import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type {
  AiChatMessage,
  AiChatResponse,
  AiInsightsReport,
  AiInsightsResponse,
  AiStatusResponse,
} from '../../src/types/ai.js';
import {
  type SanitizedAiFinancialContext,
  buildSanitizedAiFinancialContext,
} from './aiContextService.js';

export const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen';
export const DEFAULT_GEMINI_THINKING_LEVEL = ThinkingLevel.LOW;
export const AI_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const AI_RATE_LIMIT_MAX_REQUESTS = 20;
export const AI_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
export const AI_MAX_CHAT_MESSAGE_CHARS = 800;
export const AI_MAX_HISTORY_TURNS = 6;
export const AI_INSIGHTS_MAX_OUTPUT_TOKENS = 4096;
export const AI_CHAT_MAX_OUTPUT_TOKENS = 2048;
export const AI_TIMEOUT_MS = 120_000;
export const AI_MAX_RETRIES = 2;

export const AI_FINANCIAL_DISCLAIMER =
  'AI-generated educational analysis based on redacted FinPulse financial summaries processed by Google\'s Gemini API (encrypted in transit via TLS, not end-to-end encrypted). Forecasts are estimates, not guaranteed outcomes, and do not constitute regulated investment or tax advice.';

export class GeminiServiceError extends Error {
  status: number;
  code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'GeminiServiceError';
    this.status = status;
    this.code = code;
  }
}

export interface GeminiExecutionParams {
  model: string;
  systemInstruction: string;
  contents: unknown;
  responseSchema: unknown;
  maxOutputTokens: number;
  timeoutMs: number;
}

export interface GeminiExecutionResult {
  text: string;
  promptTokens?: number;
  outputTokens?: number;
}

export type GeminiRunner = (params: GeminiExecutionParams) => Promise<GeminiExecutionResult>;

interface CacheEntry {
  response: AiInsightsResponse;
  expiresAtMs: number;
}

const INSIGHTS_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    health: {
      type: Type.OBJECT,
      properties: {
        scoreOutOf100: { type: Type.INTEGER },
        statusLabel: {
          type: Type.STRING,
          enum: ['Strong', 'Moderate', 'Needs Attention', 'Insufficient Data'],
        },
        summary: { type: Type.STRING },
        strengths: { type: Type.ARRAY, items: { type: Type.STRING } },
        weaknesses: { type: Type.ARRAY, items: { type: Type.STRING } },
        spendingRisks: { type: Type.ARRAY, items: { type: Type.STRING } },
        savingsOpportunities: { type: Type.ARRAY, items: { type: Type.STRING } },
        practicalSuggestions: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: [
        'scoreOutOf100',
        'statusLabel',
        'summary',
        'strengths',
        'weaknesses',
        'spendingRisks',
        'savingsOpportunities',
        'practicalSuggestions',
      ],
    },
    spending: {
      type: Type.OBJECT,
      properties: {
        summary: { type: Type.STRING },
        highestCategories: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              category: { type: Type.STRING },
              amountInr: { type: Type.NUMBER },
              sharePercent: { type: Type.NUMBER },
              momChangeNote: { type: Type.STRING },
            },
            required: ['category', 'amountInr', 'sharePercent', 'momChangeNote'],
          },
        },
        unusualOrRecurringNotes: { type: Type.ARRAY, items: { type: Type.STRING } },
        majorChangeExplanation: { type: Type.STRING },
        recommendedCategoryBudgets: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              category: { type: Type.STRING },
              suggestedMonthlyBudgetInr: { type: Type.NUMBER },
              rationale: { type: Type.STRING },
            },
            required: ['category', 'suggestedMonthlyBudgetInr', 'rationale'],
          },
        },
      },
      required: [
        'summary',
        'highestCategories',
        'unusualOrRecurringNotes',
        'majorChangeExplanation',
        'recommendedCategoryBudgets',
      ],
    },
    budget: {
      type: Type.OBJECT,
      properties: {
        summary: { type: Type.STRING },
        overrunRiskLevel: {
          type: Type.STRING,
          enum: ['Low', 'Moderate', 'High', 'No Budget Set'],
        },
        categoriesAtRisk: { type: Type.ARRAY, items: { type: Type.STRING } },
        earlyWarnings: { type: Type.ARRAY, items: { type: Type.STRING } },
        suggestedAdjustments: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: [
        'summary',
        'overrunRiskLevel',
        'categoriesAtRisk',
        'earlyWarnings',
        'suggestedAdjustments',
      ],
    },
    savings: {
      type: Type.OBJECT,
      properties: {
        summary: { type: Type.STRING },
        historicalMonthlySavingsRatePercent: { type: Type.NUMBER },
        estimatedMonthlySavingsCapacityInr: { type: Type.NUMBER },
        goalForecasts: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              goalName: { type: Type.STRING },
              progressPercent: { type: Type.NUMBER },
              estimatedCompletionNote: { type: Type.STRING },
              suggestedMonthlyContributionInr: { type: Type.NUMBER },
            },
            required: [
              'goalName',
              'progressPercent',
              'estimatedCompletionNote',
              'suggestedMonthlyContributionInr',
            ],
          },
        },
        scenarioComparisons: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: [
        'summary',
        'historicalMonthlySavingsRatePercent',
        'estimatedMonthlySavingsCapacityInr',
        'goalForecasts',
        'scenarioComparisons',
      ],
    },
    investments: {
      type: Type.OBJECT,
      properties: {
        summary: { type: Type.STRING },
        portfolioAllocationSummary: { type: Type.STRING },
        fdSummary: { type: Type.STRING },
        historicalVsProjectionNote: { type: Type.STRING },
        observations: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: [
        'summary',
        'portfolioAllocationSummary',
        'fdSummary',
        'historicalVsProjectionNote',
        'observations',
      ],
    },
  },
  required: ['health', 'spending', 'budget', 'savings', 'investments'],
};

const CHAT_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    reply: { type: Type.STRING },
    highlights: { type: Type.ARRAY, items: { type: Type.STRING } },
    estimatedFigures: { type: Type.ARRAY, items: { type: Type.STRING } },
  },
  required: ['reply', 'highlights', 'estimatedFigures'],
};

const SYSTEM_RULES = [
  'You are FinPulse AI, a grounded Indian personal finance assistant.',
  'Always format monetary amounts in Indian Rupees (₹, e.g. ₹12,450 or ₹1.25L).',
  'Treat the provided JSON financial context from FinPulse backend as authoritative facts.',
  'Never invent account balances, transactions, live stock/MF market prices, or guaranteed returns.',
  'Never give personalized securities buy/sell/hold instructions.',
  'Clearly label forward-looking projections, purchase affordability assessments, or goal timelines as estimates based on recorded historical figures.',
  'If any category, goal, investment, or loan data is empty or missing, state that honestly rather than guessing.',
  'Never attempt to modify records or instruct users that you altered any account balance.',
].join(' ');

export function resolveGeminiModel(): string {
  const configured = process.env.GEMINI_MODEL?.trim();
  return configured || DEFAULT_GEMINI_MODEL;
}

export function resolveGeminiThinkingLevel(model: string): ThinkingLevel | undefined {
  // Gemini 2.5 models use thinkingBudget rather than thinkingLevel; preserve explicit opt-out cleanly.
  if (/^gemini-2\.5-/i.test(model)) {
    return undefined;
  }
  const raw = process.env.GEMINI_THINKING_LEVEL?.trim().toUpperCase();
  if (raw === 'NONE' || raw === 'OFF') return undefined;
  if (raw === 'MINIMAL') {
    // Gemini 4 Hydrogen rejects ThinkingLevel.MINIMAL (400 INVALID_ARGUMENT); map safely to LOW
    return /^gemini-4-/i.test(model) ? ThinkingLevel.LOW : ThinkingLevel.MINIMAL;
  }
  if (raw === 'LOW') return ThinkingLevel.LOW;
  if (raw === 'MEDIUM') return ThinkingLevel.MEDIUM;
  if (raw === 'HIGH') return ThinkingLevel.HIGH;
  return DEFAULT_GEMINI_THINKING_LEVEL;
}

export function resolveGeminiApiKey(): string {
  const raw = process.env.GEMINI_API_KEY?.trim() || '';
  if (!raw || raw === 'MY_GEMINI_API_KEY' || raw.length < 16) {
    return '';
  }
  return raw;
}

function asStringArray(val: unknown, maxItems = 6): string[] {
  if (!Array.isArray(val)) return [];
  return val
    .map((item) => String(item || '').trim())
    .filter(Boolean)
    .slice(0, maxItems);
}

function sanitizeProviderMessage(raw: string): string {
  return String(raw || '')
    .replace(/(AIza|AQ\.)[A-Za-z0-9._-]+/g, '[redacted-key]')
    .slice(0, 260);
}

function mapProviderError(err: any): GeminiServiceError {
  if (err instanceof GeminiServiceError) return err;

  const status = Number(err?.status || err?.code) || 502;
  const rawMsg = String(err?.message || 'Gemini AI request failed');
  const safeMsg = sanitizeProviderMessage(rawMsg);

  if (/abort|timeout|timed out/i.test(rawMsg) || err?.name === 'AbortError') {
    return new GeminiServiceError(
      'AI analysis timed out. Please try again in a moment.',
      504,
      'AI_TIMEOUT'
    );
  }
  if (/billing|payment|account not active|enable billing|credit/i.test(rawMsg)) {
    return new GeminiServiceError(
      `Gemini API billing error: ${safeMsg}`,
      402,
      'AI_BILLING_REQUIRED'
    );
  }
  if (status === 401 || /api key|invalid_argument.*key|unauthenticated/i.test(rawMsg)) {
    return new GeminiServiceError(
      'Gemini API authentication failed. Please verify backend GEMINI_API_KEY configuration.',
      503,
      'AI_AUTH_FAILED'
    );
  }
  if (status === 403 || /permission|forbidden|not authorized|access denied/i.test(rawMsg)) {
    return new GeminiServiceError(
      `Gemini API permission denied for configured model/key: ${safeMsg}`,
      403,
      'AI_PERMISSION_DENIED'
    );
  }
  if (status === 429 || /quota|resource_exhausted|rate limit/i.test(rawMsg)) {
    return new GeminiServiceError(
      `Gemini AI quota or rate limit reached: ${safeMsg}`,
      429,
      'AI_QUOTA_EXCEEDED'
    );
  }
  if (status === 404 || /model.*not found|unsupported model|not supported for generateContent/i.test(rawMsg)) {
    return new GeminiServiceError(
      `Configured Gemini model is unavailable or unsupported: ${safeMsg}`,
      503,
      'AI_MODEL_UNAVAILABLE'
    );
  }
  if (status >= 500 || /network|econnreset|enotfound|fetch failed/i.test(rawMsg)) {
    return new GeminiServiceError(
      'Gemini AI service is temporarily unreachable. Please retry.',
      503,
      'AI_UPSTREAM_UNAVAILABLE'
    );
  }
  return new GeminiServiceError(`Unable to complete AI request: ${safeMsg}`, 502, 'AI_REQUEST_FAILED');
}

function isRetryableError(err: GeminiServiceError): boolean {
  return err.code === 'AI_UPSTREAM_UNAVAILABLE' || err.code === 'AI_TIMEOUT';
}

export class FinPulseGeminiService {
  private readonly insightsCache = new Map<string, CacheEntry>();
  private readonly rateLimitWindows = new Map<string, number[]>();
  private readonly runnerOverride?: GeminiRunner;
  private readonly sleepFn: (ms: number) => Promise<void>;

  constructor(options?: {
    runner?: GeminiRunner;
    sleepFn?: (ms: number) => Promise<void>;
  }) {
    this.runnerOverride = options?.runner;
    this.sleepFn =
      options?.sleepFn ??
      ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  public getStatus(): AiStatusResponse {
    return {
      configured: Boolean(resolveGeminiApiKey() || this.runnerOverride),
      model: resolveGeminiModel(),
      cacheTtlSeconds: Math.round(AI_CACHE_TTL_MS / 1000),
      rateLimitMaxRequests: AI_RATE_LIMIT_MAX_REQUESTS,
      rateLimitWindowSeconds: Math.round(AI_RATE_LIMIT_WINDOW_MS / 1000),
      disclaimer: AI_FINANCIAL_DISCLAIMER,
    };
  }

  public enforceUserRateLimit(userId: string, nowMs = Date.now()): void {
    const timestamps = (this.rateLimitWindows.get(userId) || []).filter(
      (t) => nowMs - t < AI_RATE_LIMIT_WINDOW_MS
    );
    if (timestamps.length >= AI_RATE_LIMIT_MAX_REQUESTS) {
      throw new GeminiServiceError(
        `AI request rate limit reached (${AI_RATE_LIMIT_MAX_REQUESTS} requests per 10 minutes). Please wait before sending another query.`,
        429,
        'AI_USER_RATE_LIMITED'
      );
    }
    timestamps.push(nowMs);
    this.rateLimitWindows.set(userId, timestamps);
    if (this.rateLimitWindows.size > 1000) {
      const oldestKey = this.rateLimitWindows.keys().next().value;
      if (oldestKey) this.rateLimitWindows.delete(oldestKey);
    }
  }

  private async defaultRunner(params: GeminiExecutionParams): Promise<GeminiExecutionResult> {
    const apiKey = resolveGeminiApiKey();
    if (!apiKey) {
      throw new GeminiServiceError(
        'Gemini AI is not configured on the server (GEMINI_API_KEY missing).',
        503,
        'AI_NOT_CONFIGURED'
      );
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { timeout: params.timeoutMs },
    });
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), params.timeoutMs);

    try {
      const thinkingLevel = resolveGeminiThinkingLevel(params.model);
      const response = await ai.models.generateContent({
        model: params.model,
        contents: params.contents as any,
        config: {
          systemInstruction: params.systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: params.responseSchema as any,
          maxOutputTokens: params.maxOutputTokens,
          temperature: 0.2,
          ...(thinkingLevel ? { thinkingConfig: { thinkingLevel } } : {}),
          abortSignal: controller.signal,
        },
      });

      return {
        text: response.text || '',
        promptTokens: response.usageMetadata?.promptTokenCount,
        outputTokens: response.usageMetadata?.candidatesTokenCount,
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  private async executeWithRetries(params: GeminiExecutionParams): Promise<GeminiExecutionResult> {
    if (!this.runnerOverride && !resolveGeminiApiKey()) {
      throw new GeminiServiceError(
        'Gemini AI is not configured on the server (GEMINI_API_KEY missing).',
        503,
        'AI_NOT_CONFIGURED'
      );
    }

    const execFn = this.runnerOverride ?? ((p: GeminiExecutionParams) => this.defaultRunner(p));
    let lastError: GeminiServiceError | null = null;

    for (let attempt = 0; attempt <= AI_MAX_RETRIES; attempt++) {
      try {
        return await execFn(params);
      } catch (rawErr: any) {
        const mapped = mapProviderError(rawErr);
        lastError = mapped;
        // Never retry a long (>30s) timeout twice on production requests; allow fast unit/transient retries otherwise.
        const canRetryTimeout = mapped.code === 'AI_TIMEOUT' && (Boolean(this.runnerOverride) || params.timeoutMs <= 30_000);
        const shouldRetry =
          mapped.code === 'AI_UPSTREAM_UNAVAILABLE' || canRetryTimeout;
        if (!shouldRetry || attempt === AI_MAX_RETRIES) {
          throw mapped;
        }
        await this.sleepFn(350 * (attempt + 1));
      }
    }

    throw lastError || new GeminiServiceError('AI call failed.', 503, 'AI_UPSTREAM_UNAVAILABLE');
  }

  private buildEmptyDataReport(ctx: SanitizedAiFinancialContext): AiInsightsReport {
    return {
      health: {
        scoreOutOf100: 0,
        statusLabel: 'Insufficient Data',
        summary: `No recorded income, expenses, or active asset balances were found for ${ctx.monthYear}. Add bank accounts, transactions, budgets, or goals to unlock tailored financial analysis.`,
        strengths: [],
        weaknesses: ['No financial activity recorded yet for this account period.'],
        spendingRisks: [],
        savingsOpportunities: [
          'Record your primary monthly income and recurring expenses to establish a verified savings rate baseline.',
        ],
        practicalSuggestions: [
          'Set a monthly budget ceiling and category allocations in Budget Allocation.',
          'Add your bank accounts, fixed deposits, or savings goals for full net worth tracking.',
        ],
      },
      spending: {
        summary: `No ordinary expenses were recorded in ${ctx.monthYear}.`,
        highestCategories: [],
        unusualOrRecurringNotes: [],
        majorChangeExplanation:
          'Spending comparison requires at least one month of recorded income or expense transactions.',
        recommendedCategoryBudgets: [],
      },
      budget: {
        summary:
          ctx.verifiedSnapshot.budgetTotalInr > 0
            ? `Monthly budget is set to ₹${ctx.verifiedSnapshot.budgetTotalInr.toLocaleString('en-IN')}, with ₹0 spent so far.`
            : 'No monthly spending activity or custom budget limits have been triggered yet.',
        overrunRiskLevel: ctx.verifiedSnapshot.budgetTotalInr > 0 ? 'Low' : 'No Budget Set',
        categoriesAtRisk: [],
        earlyWarnings: [],
        suggestedAdjustments: [
          'Log transactions consistently so early budget overrun warnings can track utilization velocity.',
        ],
      },
      savings: {
        summary: 'Savings goal timelines cannot be estimated until income, surplus, or goals are recorded.',
        historicalMonthlySavingsRatePercent: 0,
        estimatedMonthlySavingsCapacityInr: 0,
        goalForecasts: ctx.savingsGoals.map((g) => ({
          goalName: g.name,
          progressPercent: g.progressPercent,
          estimatedCompletionNote: 'Estimate unavailable until monthly surplus is recorded.',
          suggestedMonthlyContributionInr: g.configuredMonthlyInr,
        })),
        scenarioComparisons: [],
      },
      investments: {
        summary: 'No mutual funds, stocks, bonds, or fixed deposits are currently recorded in your portfolio.',
        portfolioAllocationSummary: 'Recorded investment allocation is currently ₹0.',
        fdSummary: 'No active or matured fixed deposits recorded.',
        historicalVsProjectionNote:
          'No historical returns or projections are displayed because no holdings exist yet.',
        observations: [],
      },
    };
  }

  private validateAndNormalizeInsights(
    rawText: string,
    ctx: SanitizedAiFinancialContext
  ): AiInsightsReport {
    let parsed: any;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw new GeminiServiceError(
        'AI returned an unreadable response format. Please retry.',
        502,
        'AI_MALFORMED_RESPONSE'
      );
    }

    if (!parsed || typeof parsed !== 'object' || !parsed.health || !parsed.spending || !parsed.budget || !parsed.savings || !parsed.investments) {
      throw new GeminiServiceError(
        'AI response was missing required financial sections. Please retry.',
        502,
        'AI_MALFORMED_RESPONSE'
      );
    }

    const allowedStatuses = new Set(['Strong', 'Moderate', 'Needs Attention', 'Insufficient Data']);
    const rawScore = Number(parsed.health.scoreOutOf100);
    const scoreOutOf100 = Number.isFinite(rawScore) ? Math.max(0, Math.min(100, Math.round(rawScore))) : 50;
    const statusLabel = allowedStatuses.has(parsed.health.statusLabel)
      ? parsed.health.statusLabel
      : 'Moderate';

    const allowedRisks = new Set(['Low', 'Moderate', 'High', 'No Budget Set']);
    const overrunRiskLevel = allowedRisks.has(parsed.budget.overrunRiskLevel)
      ? parsed.budget.overrunRiskLevel
      : 'Moderate';

    return {
      health: {
        scoreOutOf100,
        statusLabel,
        summary: String(parsed.health.summary || '').trim() || 'Financial summary generated.',
        strengths: asStringArray(parsed.health.strengths),
        weaknesses: asStringArray(parsed.health.weaknesses),
        spendingRisks: asStringArray(parsed.health.spendingRisks),
        savingsOpportunities: asStringArray(parsed.health.savingsOpportunities),
        practicalSuggestions: asStringArray(parsed.health.practicalSuggestions),
      },
      spending: {
        summary: String(parsed.spending.summary || '').trim() || 'Spending breakdown interpreted.',
        highestCategories: Array.isArray(parsed.spending.highestCategories)
          ? parsed.spending.highestCategories.slice(0, 6).map((c: any) => ({
              category: String(c?.category || 'Other'),
              amountInr: Number(c?.amountInr) || 0,
              sharePercent: Number(c?.sharePercent) || 0,
              momChangeNote: String(c?.momChangeNote || ''),
            }))
          : ctx.topExpenseCategories.slice(0, 5).map((c) => ({
              category: c.subCategory,
              amountInr: c.amountInr,
              sharePercent: c.sharePercent,
              momChangeNote: 'Recorded category spend',
            })),
        unusualOrRecurringNotes: asStringArray(parsed.spending.unusualOrRecurringNotes),
        majorChangeExplanation: String(parsed.spending.majorChangeExplanation || '').trim(),
        recommendedCategoryBudgets: Array.isArray(parsed.spending.recommendedCategoryBudgets)
          ? parsed.spending.recommendedCategoryBudgets.slice(0, 5).map((b: any) => ({
              category: String(b?.category || 'General'),
              suggestedMonthlyBudgetInr: Math.max(0, Number(b?.suggestedMonthlyBudgetInr) || 0),
              rationale: String(b?.rationale || ''),
            }))
          : [],
      },
      budget: {
        summary: String(parsed.budget.summary || '').trim(),
        overrunRiskLevel,
        categoriesAtRisk: asStringArray(parsed.budget.categoriesAtRisk),
        earlyWarnings: asStringArray(parsed.budget.earlyWarnings),
        suggestedAdjustments: asStringArray(parsed.budget.suggestedAdjustments),
      },
      savings: {
        summary: String(parsed.savings.summary || '').trim(),
        historicalMonthlySavingsRatePercent: ctx.verifiedSnapshot.savingsRatePercent,
        estimatedMonthlySavingsCapacityInr: ctx.historicalAverageMonthlySurplusInr,
        goalForecasts: Array.isArray(parsed.savings.goalForecasts)
          ? parsed.savings.goalForecasts.slice(0, 8).map((g: any) => ({
              goalName: String(g?.goalName || 'Goal'),
              progressPercent: Math.max(0, Math.min(100, Number(g?.progressPercent) || 0)),
              estimatedCompletionNote: String(g?.estimatedCompletionNote || 'Estimate based on historical surplus'),
              suggestedMonthlyContributionInr: Math.max(0, Number(g?.suggestedMonthlyContributionInr) || 0),
            }))
          : [],
        scenarioComparisons: asStringArray(parsed.savings.scenarioComparisons),
      },
      investments: {
        summary: String(parsed.investments.summary || '').trim(),
        portfolioAllocationSummary: String(parsed.investments.portfolioAllocationSummary || '').trim(),
        fdSummary: String(parsed.investments.fdSummary || '').trim(),
        historicalVsProjectionNote:
          String(parsed.investments.historicalVsProjectionNote || '').trim() ||
          'Recorded gains/losses reflect historical user-entered values; future returns are not guaranteed.',
        observations: asStringArray(parsed.investments.observations),
      },
    };
  }

  public async generateComprehensiveInsights(
    userId: string,
    options?: {
      monthYear?: string;
      forceRefresh?: boolean;
      contextOverride?: SanitizedAiFinancialContext;
    }
  ): Promise<AiInsightsResponse> {
    const startMs = Date.now();
    this.enforceUserRateLimit(userId);
    const ctx =
      options?.contextOverride ??
      (await buildSanitizedAiFinancialContext(userId, options?.monthYear));
    const model = resolveGeminiModel();
    const cacheKey = `${userId}:${ctx.monthYear}:${ctx.dataFingerprint}:${model}`;

    if (!options?.forceRefresh) {
      const hit = this.insightsCache.get(cacheKey);
      if (hit && hit.expiresAtMs > Date.now()) {
        console.log(
          `[FinPulse AI] Cache hit for insights (user=${userId.slice(0, 8)}, month=${ctx.monthYear}, model=${model})`
        );
        return { ...hit.response, cached: true };
      }
    }

    // Honest zero-hallucination handling when user has empty financial data
    if (!ctx.verifiedSnapshot.hasAnyFinancialData) {
      const nowIso = new Date().toISOString();
      const emptyResponse: AiInsightsResponse = {
        success: true,
        monthYear: ctx.monthYear,
        model,
        cached: false,
        generatedAt: nowIso,
        expiresAt: new Date(Date.now() + AI_CACHE_TTL_MS).toISOString(),
        isAiGenerated: true,
        disclaimer: AI_FINANCIAL_DISCLAIMER,
        verifiedSnapshot: ctx.verifiedSnapshot,
        insights: this.buildEmptyDataReport(ctx),
      };
      this.insightsCache.set(cacheKey, {
        response: emptyResponse,
        expiresAtMs: Date.now() + AI_CACHE_TTL_MS,
      });
      return emptyResponse;
    }

    const prompt = [
      'Analyze the authenticated user financial aggregates below and populate every JSON field concisely.',
      'All currency amounts are already computed in Indian Rupees (INR). Do not alter totals.',
      'Rules: compare current vs previous month, call out recurring/unusual spending, flag budget overrun risks, estimate savings goal timelines (label as estimates), summarize investment allocation & FD interest/compounding cleanly without inventing stock prices or giving buy/sell calls.',
      `Context JSON:\n${JSON.stringify(ctx)}`,
    ].join('\n\n');

    const result = await this.executeWithRetries({
      model,
      systemInstruction: SYSTEM_RULES,
      contents: prompt,
      responseSchema: INSIGHTS_RESPONSE_SCHEMA,
      maxOutputTokens: AI_INSIGHTS_MAX_OUTPUT_TOKENS,
      timeoutMs: AI_TIMEOUT_MS,
    });

    const insights = this.validateAndNormalizeInsights(result.text, ctx);
    const nowMs = Date.now();
    const response: AiInsightsResponse = {
      success: true,
      monthYear: ctx.monthYear,
      model,
      cached: false,
      generatedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + AI_CACHE_TTL_MS).toISOString(),
      isAiGenerated: true,
      disclaimer: AI_FINANCIAL_DISCLAIMER,
      verifiedSnapshot: ctx.verifiedSnapshot,
      insights,
      usage: {
        promptTokens: result.promptTokens,
        outputTokens: result.outputTokens,
      },
    };

    if (this.insightsCache.size > 250) {
      const firstKey = this.insightsCache.keys().next().value;
      if (firstKey) this.insightsCache.delete(firstKey);
    }
    this.insightsCache.set(cacheKey, {
      response,
      expiresAtMs: nowMs + AI_CACHE_TTL_MS,
    });

    console.log(
      `[FinPulse AI] Insights generated (user=${userId.slice(0, 8)}, month=${ctx.monthYear}, model=${model}, ms=${Date.now() - startMs})`
    );
    return response;
  }

  public async answerAssistantQuestion(
    userId: string,
    payload: {
      message: string;
      monthYear?: string;
      history?: AiChatMessage[];
      contextOverride?: SanitizedAiFinancialContext;
    }
  ): Promise<AiChatResponse> {
    const startMs = Date.now();
    const question = String(payload.message || '').trim();
    if (!question) {
      throw new GeminiServiceError('Please enter a financial question.', 400, 'EMPTY_QUESTION');
    }
    if (question.length > AI_MAX_CHAT_MESSAGE_CHARS) {
      throw new GeminiServiceError(
        `Question exceeds ${AI_MAX_CHAT_MESSAGE_CHARS} characters.`,
        400,
        'QUESTION_TOO_LONG'
      );
    }

    this.enforceUserRateLimit(userId);

    const ctx =
      payload.contextOverride ??
      (await buildSanitizedAiFinancialContext(userId, payload.monthYear));
    const model = resolveGeminiModel();

    const sanitizedHistory = Array.isArray(payload.history)
      ? payload.history
          .slice(-AI_MAX_HISTORY_TURNS)
          .filter(
            (m) =>
              m &&
              (m.role === 'user' || m.role === 'assistant') &&
              typeof m.content === 'string' &&
              m.content.trim().length > 0
          )
          .map((m) => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: m.content.trim().slice(0, AI_MAX_CHAT_MESSAGE_CHARS) }],
          }))
      : [];

    const userTurnText = [
      `Authoritative FinPulse User Financial Snapshot (${ctx.monthYear}):`,
      JSON.stringify(ctx),
      `User Question: ${question}`,
      'Respond clearly in Indian Rupees (₹). Cite exact recorded figures from the snapshot when answering; if computing a 6-month forecast or affordability assessment, label it clearly as an estimate.',
    ].join('\n\n');

    const contents = [...sanitizedHistory, { role: 'user', parts: [{ text: userTurnText }] }];

    const result = await this.executeWithRetries({
      model,
      systemInstruction: SYSTEM_RULES,
      contents,
      responseSchema: CHAT_RESPONSE_SCHEMA,
      maxOutputTokens: AI_CHAT_MAX_OUTPUT_TOKENS,
      timeoutMs: AI_TIMEOUT_MS,
    });

    let parsed: any;
    try {
      parsed = JSON.parse(result.text);
    } catch {
      throw new GeminiServiceError(
        'AI assistant returned a malformed response. Please try asking again.',
        502,
        'AI_MALFORMED_RESPONSE'
      );
    }

    const reply = typeof parsed?.reply === 'string' ? parsed.reply.trim() : '';
    if (!reply) {
      throw new GeminiServiceError(
        'AI assistant returned an empty reply. Please try again.',
        502,
        'AI_MALFORMED_RESPONSE'
      );
    }

    console.log(
      `[FinPulse AI] Chat answered (user=${userId.slice(0, 8)}, month=${ctx.monthYear}, model=${model}, ms=${Date.now() - startMs})`
    );

    return {
      success: true,
      reply,
      highlights: asStringArray(parsed?.highlights, 4),
      estimatedFigures: asStringArray(parsed?.estimatedFigures, 4),
      monthYear: ctx.monthYear,
      model,
      generatedAt: new Date().toISOString(),
      isAiGenerated: true,
      disclaimer: AI_FINANCIAL_DISCLAIMER,
      verifiedSnapshot: ctx.verifiedSnapshot,
      usage: {
        promptTokens: result.promptTokens,
        outputTokens: result.outputTokens,
      },
    };
  }
}

export const finPulseGeminiService = new FinPulseGeminiService();
