import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Bot,
  CheckCircle2,
  Landmark,
  MessageSquare,
  PieChart,
  PiggyBank,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import { BrandMark } from '../components/BrandMark';
import { useFinancial } from '../context/FinancialContext';
import { api } from '../services/api';
import type { AiChatMessage, AiInsightsResponse } from '../types/ai';
import { formatMonthYearLabel } from '../utils/dateUtils';

const QUICK_PROMPTS = [
  'Where did my money go this month?',
  'How much did I save this month?',
  'Which category increased the most?',
  'Can I afford a purchase of ₹10,000 based on my current finances?',
  'How much can I save over the next six months?',
  'What is my current net worth?',
  'Which budget categories should I reduce?',
  'Explain my FD returns.',
  'Explain my investment allocation.',
  'Compare this month with last month.',
];

type AiTab = 'chat' | 'health' | 'spending' | 'wealth';

function formatInrAmount(amount: number): string {
  return `₹${Math.round(amount).toLocaleString('en-IN')}`;
}

export const AiInsightsView: React.FC = () => {
  const { selectedMonthYear } = useFinancial();
  const [activeSubTab, setActiveSubTab] = useState<AiTab>('health');
  const [insightsData, setInsightsData] = useState<AiInsightsResponse | null>(null);
  const [loadingInsights, setLoadingInsights] = useState(false);
  const [insightsError, setInsightsError] = useState<string | null>(null);

  const [messages, setMessages] = useState<
    Array<
      AiChatMessage & {
        highlights?: string[];
        estimatedFigures?: string[];
      }
    >
  >([]);
  const [questionInput, setQuestionInput] = useState('');
  const [sendingChat, setSendingChat] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  const loadInsights = useCallback(
    async (forceRefresh = false) => {
      try {
        setLoadingInsights(true);
        setInsightsError(null);
        const res = await api.getAiInsights({
          monthYear: selectedMonthYear,
          forceRefresh,
        });
        setInsightsData(res);
      } catch (err: any) {
        setInsightsError(err?.message || 'Unable to generate AI insights right now.');
      } finally {
        setLoadingInsights(false);
      }
    },
    [selectedMonthYear]
  );

  useEffect(() => {
    void loadInsights(false);
  }, [loadInsights]);

  const handleAsk = async (promptText?: string) => {
    const q = (promptText ?? questionInput).trim();
    if (!q || sendingChat) return;

    const historyPayload: AiChatMessage[] = messages.map((m) => ({
      role: m.role,
      content: m.content,
    }));

    setMessages((prev) => [...prev, { role: 'user', content: q }]);
    if (!promptText) setQuestionInput('');
    setChatError(null);
    setSendingChat(true);

    try {
      const res = await api.askAiAssistant({
        message: q,
        monthYear: selectedMonthYear,
        history: historyPayload,
      });
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: res.reply,
          highlights: res.highlights,
          estimatedFigures: res.estimatedFigures,
        },
      ]);
    } catch (err: any) {
      setChatError(err?.message || 'Unable to get a response from FinPulse AI.');
    } finally {
      setSendingChat(false);
    }
  };

  const snap = insightsData?.verifiedSnapshot;
  const rep = insightsData?.insights;

  return (
    <div className="max-w-7xl mx-auto px-4 lg:px-8 py-6 space-y-6">
      {/* Header Banner */}
      <div className="rounded-2xl bg-gradient-to-br from-slate-900 via-[#0d193a] to-slate-900 text-white border border-slate-800 p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4 shadow-xl">
        <div className="flex items-start gap-4">
          <BrandMark size="lg" />
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-display text-xl font-bold tracking-tight">
                FinPulse AI Advisor
              </h1>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-blue-500/20 border border-blue-400/30 text-[11px] font-semibold text-blue-300">
                <Sparkles className="w-3 h-3" />
                AI-Generated Insights
              </span>
              {insightsData?.model && (
                <span className="px-2 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-[10px] font-mono text-slate-300">
                  {insightsData.model}
                  {insightsData.cached ? ' · Cached' : ''}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-300 max-w-2xl leading-relaxed">
              Interpreting your verified FinPulse balances, cashflow, budgets, goals, and holdings for{' '}
              <strong className="text-white">{formatMonthYearLabel(selectedMonthYear)}</strong> in INR (₹).
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={loadingInsights}
          onClick={() => void loadInsights(true)}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white text-xs font-semibold shrink-0 cursor-pointer transition-colors"
        >
          <RefreshCw className={`w-4 h-4 ${loadingInsights ? 'animate-spin' : ''}`} />
          <span>{loadingInsights ? 'Analyzing...' : 'Refresh Analysis'}</span>
        </button>
      </div>

      {/* Mandatory AI Disclaimer */}
      <div className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 px-4 py-3 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
        <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
        <span>
          <strong>AI Financial Information Notice:</strong>{' '}
          {insightsData?.disclaimer ||
            "Insights and forecasts are AI-generated estimates grounded in redacted FinPulse summaries processed by Google's Gemini API (TLS-encrypted in transit, not end-to-end encrypted) and are not guaranteed outcomes or regulated advice."}
        </span>
      </div>

      {/* Verified Backend Snapshot Strip */}
      {snap && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <span className="text-[11px] text-slate-500 dark:text-slate-400">Net Worth (Verified)</span>
            <p className="font-mono text-base font-bold text-slate-900 dark:text-white mt-0.5">
              {formatInrAmount(snap.netWorthInr)}
            </p>
          </div>
          <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <span className="text-[11px] text-slate-500 dark:text-slate-400">Monthly Surplus</span>
            <p className="font-mono text-base font-bold text-emerald-600 dark:text-emerald-400 mt-0.5">
              {formatInrAmount(snap.monthlyNetSurplusInr)} ({snap.savingsRatePercent}%)
            </p>
          </div>
          <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <span className="text-[11px] text-slate-500 dark:text-slate-400">Liquid Assets</span>
            <p className="font-mono text-base font-bold text-slate-900 dark:text-white mt-0.5">
              {formatInrAmount(snap.totalLiquidInr)}
            </p>
          </div>
          <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <span className="text-[11px] text-slate-500 dark:text-slate-400">Investments + Active FDs</span>
            <p className="font-mono text-base font-bold text-slate-900 dark:text-white mt-0.5">
              {formatInrAmount(snap.investmentsCurrentInr + snap.activeFdPrincipalInr)}
            </p>
          </div>
        </div>
      )}

      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-2">
        {(
          [
            { id: 'health', label: 'Financial Health', icon: ShieldCheck },
            { id: 'spending', label: 'Spending & Budgets', icon: PieChart },
            { id: 'wealth', label: 'Savings, Goals & Wealth', icon: Landmark },
            { id: 'chat', label: 'AI Chat Assistant', icon: MessageSquare },
          ] as Array<{ id: AiTab; label: string; icon: React.ComponentType<{ className?: string }> }>
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeSubTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveSubTab(tab.id)}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
                active
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Error State */}
      {insightsError && activeSubTab !== 'chat' && (
        <div className="rounded-2xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3 text-xs text-red-700 dark:text-red-300">
            <AlertCircle className="w-5 h-5 shrink-0" />
            <div>
              <p className="font-bold">AI Insights Unavailable</p>
              <p className="mt-0.5">{insightsError}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadInsights(true)}
            className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-semibold shrink-0 cursor-pointer"
          >
            Retry Analysis
          </button>
        </div>
      )}

      {/* Loading Skeleton */}
      {loadingInsights && !rep && activeSubTab !== 'chat' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 animate-pulse">
          <div className="h-52 rounded-2xl bg-slate-200 dark:bg-slate-800" />
          <div className="h-52 rounded-2xl bg-slate-200 dark:bg-slate-800" />
        </div>
      )}

      {/* TAB 1: FINANCIAL HEALTH */}
      {activeSubTab === 'health' && rep && (
        <div className="space-y-4">
          <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">
                  Financial Health Summary
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">
                  {rep.health.summary}
                </p>
              </div>
              <div className="text-right shrink-0">
                <div className="font-mono text-2xl font-extrabold text-blue-600 dark:text-blue-400">
                  {rep.health.scoreOutOf100}/100
                </div>
                <span className="inline-block px-2.5 py-0.5 rounded-full bg-blue-500/10 text-blue-600 dark:text-blue-300 text-[11px] font-semibold">
                  {rep.health.statusLabel}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
              <div className="p-4 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/20 border border-emerald-200/70 dark:border-emerald-900/50 space-y-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                  Strengths
                </h3>
                <ul className="space-y-1.5 text-xs text-slate-700 dark:text-slate-300">
                  {(rep.health.strengths.length > 0
                    ? rep.health.strengths
                    : ['No strengths recorded yet; add more transactions to build history.']
                  ).map((s, i) => (
                    <li key={i} className="flex items-start gap-2">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0 mt-0.5" />
                      <span>{s}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="p-4 rounded-xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200/70 dark:border-amber-900/50 space-y-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300">
                  Weaknesses &amp; Spending Risks
                </h3>
                <ul className="space-y-1.5 text-xs text-slate-700 dark:text-slate-300">
                  {[...rep.health.weaknesses, ...rep.health.spendingRisks].length > 0 ? (
                    [...rep.health.weaknesses, ...rep.health.spendingRisks].map((w, i) => (
                      <li key={i} className="flex items-start gap-2">
                        <AlertCircle className="w-3.5 h-3.5 text-amber-500 shrink-0 mt-0.5" />
                        <span>{w}</span>
                      </li>
                    ))
                  ) : (
                    <li>No acute risks detected in the selected month.</li>
                  )}
                </ul>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                  Savings Opportunities
                </h3>
                <ul className="space-y-1.5 text-xs text-slate-700 dark:text-slate-300 list-disc list-inside">
                  {rep.health.savingsOpportunities.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              </div>

              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                  Practical Action Steps
                </h3>
                <ul className="space-y-1.5 text-xs text-slate-700 dark:text-slate-300 list-disc list-inside">
                  {rep.health.practicalSuggestions.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: SMART SPENDING & BUDGET INTELLIGENCE */}
      {activeSubTab === 'spending' && rep && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-4">
            <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
              Smart Spending Analysis
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              {rep.spending.summary}
            </p>
            <p className="text-xs text-slate-700 dark:text-slate-300 p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <strong>Month-over-Month Comparison:</strong> {rep.spending.majorChangeExplanation}
            </p>

            {rep.spending.highestCategories.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Top Categories
                </h3>
                {rep.spending.highestCategories.map((c, idx) => (
                  <div
                    key={idx}
                    className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 text-xs"
                  >
                    <div>
                      <p className="font-semibold text-slate-900 dark:text-white">{c.category}</p>
                      <p className="text-[11px] text-slate-500">{c.momChangeNote}</p>
                    </div>
                    <div className="text-right font-mono shrink-0">
                      <p className="font-bold text-slate-900 dark:text-white">
                        {formatInrAmount(c.amountInr)}
                      </p>
                      <p className="text-[11px] text-slate-500">{c.sharePercent}% share</p>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {rep.spending.unusualOrRecurringNotes.length > 0 && (
              <div className="space-y-1.5">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Recurring Subscriptions &amp; Unusual Spikes
                </h3>
                <ul className="space-y-1 text-xs text-slate-700 dark:text-slate-300 list-disc list-inside">
                  {rep.spending.unusualOrRecurringNotes.map((n, i) => (
                    <li key={i}>{n}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
                Budget Intelligence &amp; Early Warnings
              </h2>
              <span className="px-2.5 py-0.5 rounded-full bg-blue-500/15 text-blue-600 dark:text-blue-300 text-[11px] font-bold">
                Overrun Risk: {rep.budget.overrunRiskLevel}
              </span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              {rep.budget.summary}
            </p>

            {rep.budget.earlyWarnings.length > 0 && (
              <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 space-y-1.5 text-xs text-amber-900 dark:text-amber-200">
                <p className="font-bold">Early Overrun Warnings</p>
                <ul className="list-disc list-inside space-y-1">
                  {rep.budget.earlyWarnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>
            )}

            {rep.spending.recommendedCategoryBudgets.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Recommended Realistic Category Budgets (Estimates)
                </h3>
                {rep.spending.recommendedCategoryBudgets.map((b, i) => (
                  <div
                    key={i}
                    className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs space-y-0.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-900 dark:text-white">{b.category}</span>
                      <span className="font-mono font-bold text-blue-600 dark:text-blue-400">
                        {formatInrAmount(b.suggestedMonthlyBudgetInr)}/mo
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500">{b.rationale}</p>
                  </div>
                ))}
              </div>
            )}

            {rep.budget.suggestedAdjustments.length > 0 && (
              <ul className="space-y-1 text-xs text-slate-700 dark:text-slate-300 list-disc list-inside">
                {rep.budget.suggestedAdjustments.map((adj, i) => (
                  <li key={i}>{adj}</li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: SAVINGS, GOALS, INVESTMENTS & FD */}
      {activeSubTab === 'wealth' && rep && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <PiggyBank className="w-4 h-4 text-emerald-500" />
                <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
                  Savings &amp; Goal Forecasts
                </h2>
              </div>
              <span className="px-2 py-0.5 rounded-full bg-indigo-500/10 text-indigo-500 text-[10px] font-bold uppercase">
                Estimates
              </span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              {rep.savings.summary}
            </p>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs">
              <span>Historical Savings Capacity Estimate</span>
              <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400">
                {formatInrAmount(rep.savings.estimatedMonthlySavingsCapacityInr)}/mo ({rep.savings.historicalMonthlySavingsRatePercent}%)
              </span>
            </div>

            {rep.savings.goalForecasts.map((g, i) => (
              <div
                key={i}
                className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs space-y-1"
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-900 dark:text-white">{g.goalName}</span>
                  <span className="font-mono font-bold text-blue-600 dark:text-blue-400">
                    {g.progressPercent}% complete
                  </span>
                </div>
                <p className="text-[11px] text-slate-500">{g.estimatedCompletionNote}</p>
                <p className="text-[11px] text-emerald-600 dark:text-emerald-400 font-mono">
                  Suggested contribution: {formatInrAmount(g.suggestedMonthlyContributionInr)}/mo
                </p>
              </div>
            ))}

            {rep.savings.scenarioComparisons.length > 0 && (
              <ul className="space-y-1 text-xs text-slate-700 dark:text-slate-300 list-disc list-inside">
                {rep.savings.scenarioComparisons.map((sc, i) => (
                  <li key={i}>{sc}</li>
                ))}
              </ul>
            )}
          </div>

          <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-4">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-blue-500" />
              <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
                Investments &amp; Fixed Deposits Analysis
              </h2>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              {rep.investments.summary}
            </p>
            <div className="space-y-2 text-xs">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                <p className="font-semibold text-slate-900 dark:text-white mb-0.5">
                  Portfolio Allocation (Recorded Values)
                </p>
                <p className="text-slate-600 dark:text-slate-400">
                  {rep.investments.portfolioAllocationSummary}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                <p className="font-semibold text-slate-900 dark:text-white mb-0.5">
                  Fixed Deposits, Compounding &amp; Maturity
                </p>
                <p className="text-slate-600 dark:text-slate-400">{rep.investments.fdSummary}</p>
              </div>
              <div className="p-3 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-900/50 text-indigo-900 dark:text-indigo-200">
                <strong>Historical vs. Projection Boundary:</strong>{' '}
                {rep.investments.historicalVsProjectionNote}
              </div>
            </div>
            {rep.investments.observations.length > 0 && (
              <ul className="space-y-1 text-xs text-slate-700 dark:text-slate-300 list-disc list-inside">
                {rep.investments.observations.map((obs, i) => (
                  <li key={i}>{obs}</li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: AI CHAT ASSISTANT */}
      {activeSubTab === 'chat' && (
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden flex flex-col">
          <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 bg-slate-50 dark:bg-slate-950/50">
            <div className="flex items-center gap-2">
              <Bot className="w-4 h-4 text-blue-500" />
              <span className="text-xs font-bold text-slate-900 dark:text-white">
                Conversational Finance Assistant ({formatMonthYearLabel(selectedMonthYear)})
              </span>
            </div>
            <span className="text-[11px] text-slate-500">INR (₹) · Read-only on your account</span>
          </div>

          {/* Suggested Example Prompts */}
          <div className="p-4 border-b border-slate-100 dark:border-slate-800/80 flex flex-wrap gap-2">
            {QUICK_PROMPTS.map((q) => (
              <button
                key={q}
                type="button"
                disabled={sendingChat}
                onClick={() => void handleAsk(q)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-blue-50 dark:hover:bg-blue-950/40 border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-300 cursor-pointer transition-colors"
              >
                <span>{q}</span>
                <ArrowUpRight className="w-3 h-3 text-blue-500" />
              </button>
            ))}
          </div>

          {/* Conversation History */}
          <div className="p-4 space-y-4 min-h-[260px] max-h-[460px] overflow-y-auto">
            {messages.length === 0 ? (
              <div className="py-10 text-center space-y-2 text-xs text-slate-500">
                <Sparkles className="w-6 h-6 text-blue-500 mx-auto" />
                <p className="font-semibold text-slate-700 dark:text-slate-300">
                  Ask anything about your finances in ₹ INR
                </p>
                <p className="max-w-md mx-auto">
                  Try clicking a prompt above or ask about spending changes, purchase affordability, 6-month savings estimates, budgets, or FD returns.
                </p>
              </div>
            ) : (
              messages.map((m, idx) => (
                <div
                  key={idx}
                  className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`max-w-[85%] rounded-2xl px-4 py-3 text-xs leading-relaxed space-y-2 ${
                      m.role === 'user'
                        ? 'bg-blue-600 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    <p className="whitespace-pre-wrap">{m.content}</p>
                    {m.role === 'assistant' && m.highlights && m.highlights.length > 0 && (
                      <ul className="pt-1 border-t border-slate-200/70 dark:border-slate-700/70 space-y-0.5 text-[11px] opacity-90 list-disc list-inside">
                        {m.highlights.map((h, i) => (
                          <li key={i}>{h}</li>
                        ))}
                      </ul>
                    )}
                    {m.role === 'assistant' && m.estimatedFigures && m.estimatedFigures.length > 0 && (
                      <p className="text-[10px] text-amber-600 dark:text-amber-300 font-medium">
                        Estimates: {m.estimatedFigures.join(' · ')}
                      </p>
                    )}
                  </div>
                </div>
              ))
            )}
            {sendingChat && (
              <div className="text-xs text-slate-500 animate-pulse">FinPulse AI is analyzing...</div>
            )}
          </div>

          {chatError && (
            <div className="mx-4 mb-3 p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-2">
              <span>{chatError}</span>
              <button
                type="button"
                onClick={() => setChatError(null)}
                className="underline font-semibold cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Input Form */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleAsk();
            }}
            className="p-4 border-t border-slate-200 dark:border-slate-800 flex items-center gap-2"
          >
            <input
              type="text"
              maxLength={800}
              value={questionInput}
              onChange={(e) => setQuestionInput(e.target.value)}
              placeholder="Ask about spending, affordability in ₹, net worth, budgets, or FD returns..."
              className="flex-1 px-4 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-white focus:outline-hidden focus:border-blue-500"
            />
            <button
              type="submit"
              disabled={sendingChat || !questionInput.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              <span>Ask</span>
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
