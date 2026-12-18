import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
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
} from 'lucide-react';
import { BrandMark } from '../../components/BrandMark';
import { useMobileFinancial } from '../context/MobileFinancialContext';
import { mobileFinancialService } from '../services/mobileFinancialService';
import type { AiChatMessage, AiInsightsResponse } from '../../types/ai';
import { formatMonthYearLabel } from '../utils/formatters';
import { MobileBottomSheet, MobileFeedbackBanner } from './MobileFormFields';

export type MobileAiSection = 'chat' | 'health' | 'spending' | 'wealth';

const MOBILE_QUICK_PROMPTS = [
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

interface MobileAiAssistantSheetProps {
  isOpen: boolean;
  initialSection?: MobileAiSection;
  onClose: () => void;
}

function fmtInr(val: number): string {
  return `₹${Math.round(val).toLocaleString('en-IN')}`;
}

export const MobileAiAssistantSheet: React.FC<MobileAiAssistantSheetProps> = ({
  isOpen,
  initialSection = 'chat',
  onClose,
}) => {
  const { selectedMonthYear } = useMobileFinancial();
  const [section, setSection] = useState<MobileAiSection>(initialSection);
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
  const [question, setQuestion] = useState('');
  const [sendingChat, setSendingChat] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setSection(initialSection);
    }
  }, [isOpen, initialSection]);

  const fetchInsights = useCallback(
    async (forceRefresh = false) => {
      try {
        setLoadingInsights(true);
        setInsightsError(null);
        const res = await mobileFinancialService.getAiInsights({
          monthYear: selectedMonthYear,
          forceRefresh,
        });
        setInsightsData(res);
      } catch (err) {
        setInsightsError(
          err instanceof Error ? err.message : 'Unable to load FinPulse AI insights.'
        );
      } finally {
        setLoadingInsights(false);
      }
    },
    [selectedMonthYear]
  );

  useEffect(() => {
    if (!isOpen) return;
    if (!insightsData || insightsData.monthYear !== selectedMonthYear) {
      void fetchInsights(false);
    }
  }, [isOpen, insightsData, selectedMonthYear, fetchInsights]);

  const handleAsk = async (preset?: string) => {
    const q = (preset ?? question).trim();
    if (!q || sendingChat) return;

    const historyPayload: AiChatMessage[] = messages.map((m) => ({
      role: m.role,
      content: m.content,
    }));

    setMessages((prev) => [...prev, { role: 'user', content: q }]);
    if (!preset) setQuestion('');
    setChatError(null);
    setSendingChat(true);

    try {
      const res = await mobileFinancialService.askAiAssistant({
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
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Unable to answer right now.');
    } finally {
      setSendingChat(false);
    }
  };

  const snap = insightsData?.verifiedSnapshot;
  const rep = insightsData?.insights;

  return (
    <MobileBottomSheet
      isOpen={isOpen}
      title="FinPulse AI Advisor"
      subtitle={`${formatMonthYearLabel(selectedMonthYear)} · AI-Generated Insights`}
      icon={<BrandMark size="sm" decorative />}
      isDirty={false}
      onClose={onClose}
    >
      <div className="space-y-4">
        {/* AI Disclaimer + Refresh */}
        <div className="rounded-2xl bg-amber-950/35 border border-amber-500/30 p-3 flex items-start justify-between gap-2 text-[11px] text-amber-200/90">
          <div className="flex items-start gap-2">
            <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <span className="leading-relaxed">
              {insightsData?.disclaimer ||
                "AI-generated estimates grounded in redacted FinPulse summaries processed by Google's Gemini API (TLS-encrypted, not end-to-end encrypted); not guaranteed outcomes or regulated advice."}
            </span>
          </div>
          <button
            type="button"
            disabled={loadingInsights}
            onClick={() => void fetchInsights(true)}
            aria-label="Refresh AI analysis"
            className="p-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-200 shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingInsights ? 'animate-spin text-indigo-400' : ''}`} />
          </button>
        </div>

        {/* Snapshot Strip */}
        {snap && (
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-3">
              <span className="text-[10px] text-slate-400 block">Verified Net Worth</span>
              <span className="font-mono font-bold text-white">{fmtInr(snap.netWorthInr)}</span>
            </div>
            <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-3">
              <span className="text-[10px] text-slate-400 block">Monthly Surplus</span>
              <span className="font-mono font-bold text-emerald-400">
                {fmtInr(snap.monthlyNetSurplusInr)} ({snap.savingsRatePercent}%)
              </span>
            </div>
          </div>
        )}

        {/* Section Tabs */}
        <div className="grid grid-cols-4 gap-1.5 p-1 rounded-2xl bg-slate-950 border border-slate-800">
          {(
            [
              { id: 'chat', label: 'Chat', icon: MessageSquare },
              { id: 'health', label: 'Health', icon: ShieldCheck },
              { id: 'spending', label: 'Spend', icon: PieChart },
              { id: 'wealth', label: 'Wealth', icon: Landmark },
            ] as Array<{
              id: MobileAiSection;
              label: string;
              icon: React.ComponentType<{ className?: string }>;
            }>
          ).map((t) => {
            const Icon = t.icon;
            const active = section === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setSection(t.id)}
                className={`py-2 px-1.5 rounded-xl text-[11px] font-semibold flex flex-col items-center gap-1 cursor-pointer transition-colors ${
                  active ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        {/* CHAT SECTION */}
        {section === 'chat' && (
          <div className="space-y-3">
            <div className="flex gap-2 overflow-x-auto pb-1 no-scrollbar">
              {MOBILE_QUICK_PROMPTS.map((p) => (
                <button
                  key={p}
                  type="button"
                  disabled={sendingChat}
                  onClick={() => void handleAsk(p)}
                  className="shrink-0 px-3 py-1.5 rounded-full bg-slate-900 border border-slate-800 text-[11px] text-indigo-300 font-medium cursor-pointer"
                >
                  {p}
                </button>
              ))}
            </div>

            {chatError && (
              <MobileFeedbackBanner
                type="error"
                message={chatError}
                onDismiss={() => setChatError(null)}
              />
            )}

            <div className="rounded-2xl bg-slate-950/90 border border-slate-800 p-3 space-y-3 min-h-[200px] max-h-[300px] overflow-y-auto">
              {messages.length === 0 ? (
                <div className="py-8 text-center space-y-1.5 text-xs text-slate-400">
                  <Bot className="w-6 h-6 text-indigo-400 mx-auto" />
                  <p className="font-semibold text-white">FinPulse AI Chat Assistant</p>
                  <p className="text-[11px] text-slate-500">
                    Tap a suggestion above or ask in ₹ INR about spending, affordability, FD returns, or goals.
                  </p>
                </div>
              ) : (
                messages.map((m, idx) => (
                  <div
                    key={idx}
                    className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      className={`max-w-[90%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed space-y-1.5 ${
                        m.role === 'user'
                          ? 'bg-indigo-600 text-white'
                          : 'bg-slate-900 border border-slate-800 text-slate-100'
                      }`}
                    >
                      <p className="whitespace-pre-wrap">{m.content}</p>
                      {m.role === 'assistant' && m.highlights && m.highlights.length > 0 && (
                        <ul className="pt-1 border-t border-slate-800 text-[11px] text-slate-300 list-disc list-inside space-y-0.5">
                          {m.highlights.map((h, i) => (
                            <li key={i}>{h}</li>
                          ))}
                        </ul>
                      )}
                      {m.role === 'assistant' &&
                        m.estimatedFigures &&
                        m.estimatedFigures.length > 0 && (
                          <p className="text-[10px] text-amber-300">
                            Estimates: {m.estimatedFigures.join(' · ')}
                          </p>
                        )}
                    </div>
                  </div>
                ))
              )}
              {sendingChat && (
                <p className="text-xs text-indigo-300 animate-pulse">FinPulse AI is thinking...</p>
              )}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleAsk();
              }}
              className="flex items-center gap-2"
            >
              <input
                type="text"
                maxLength={800}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="Ask FinPulse AI in ₹..."
                className="flex-1 px-3.5 py-2.5 rounded-2xl bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-hidden focus:border-indigo-500"
              />
              <button
                type="submit"
                disabled={sendingChat || !question.trim()}
                aria-label="Send message"
                className="w-11 h-11 rounded-2xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white flex items-center justify-center shrink-0 cursor-pointer"
              >
                <Send className="w-4 h-4" />
              </button>
            </form>
          </div>
        )}

        {/* INSIGHTS ERROR OR LOADING FOR HEALTH / SPENDING / WEALTH */}
        {section !== 'chat' && insightsError && (
          <div className="rounded-2xl bg-rose-950/40 border border-rose-500/35 p-4 space-y-2.5 text-xs text-rose-200">
            <p>{insightsError}</p>
            <button
              type="button"
              onClick={() => void fetchInsights(true)}
              className="px-4 py-2 rounded-xl bg-rose-600 text-white font-semibold cursor-pointer"
            >
              Retry Analysis
            </button>
          </div>
        )}

        {section !== 'chat' && loadingInsights && !rep && (
          <div className="space-y-3 animate-pulse">
            <div className="h-28 rounded-2xl bg-slate-900" />
            <div className="h-28 rounded-2xl bg-slate-900" />
          </div>
        )}

        {/* HEALTH SECTION */}
        {section === 'health' && rep && (
          <div className="space-y-3 text-xs">
            <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-display font-bold text-sm text-white">Financial Health Score</span>
                <span className="font-mono font-extrabold text-base text-indigo-400">
                  {rep.health.scoreOutOf100}/100 · {rep.health.statusLabel}
                </span>
              </div>
              <p className="text-slate-300 leading-relaxed">{rep.health.summary}</p>
            </div>

            <div className="rounded-2xl bg-slate-900/80 border border-slate-800 p-4 space-y-2">
              <h3 className="font-semibold text-emerald-300">Strengths &amp; Opportunities</h3>
              <ul className="space-y-1 text-slate-300">
                {[...rep.health.strengths, ...rep.health.savingsOpportunities].map((s, i) => (
                  <li key={i} className="flex items-start gap-2">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                    <span>{s}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="rounded-2xl bg-slate-900/80 border border-slate-800 p-4 space-y-2">
              <h3 className="font-semibold text-amber-300">Risks &amp; Action Plan</h3>
              <ul className="space-y-1 text-slate-300">
                {[...rep.health.weaknesses, ...rep.health.spendingRisks, ...rep.health.practicalSuggestions].map(
                  (r, i) => (
                    <li key={i} className="flex items-start gap-2">
                      <AlertCircle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                      <span>{r}</span>
                    </li>
                  )
                )}
              </ul>
            </div>
          </div>
        )}

        {/* SPENDING & BUDGET SECTION */}
        {section === 'spending' && rep && (
          <div className="space-y-3 text-xs">
            <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 space-y-2">
              <h3 className="font-display font-bold text-sm text-white">Smart Spending Insights</h3>
              <p className="text-slate-300 leading-relaxed">{rep.spending.summary}</p>
              <p className="text-[11px] text-slate-400">{rep.spending.majorChangeExplanation}</p>
            </div>

            <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="font-display font-bold text-sm text-white">Budget Intelligence</h3>
                <span className="px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 text-[10px] font-bold">
                  Risk: {rep.budget.overrunRiskLevel}
                </span>
              </div>
              <p className="text-slate-300">{rep.budget.summary}</p>
              {rep.budget.earlyWarnings.map((w, i) => (
                <p key={i} className="text-[11px] text-amber-300">
                  • {w}
                </p>
              ))}
              {rep.spending.recommendedCategoryBudgets.map((b, i) => (
                <div
                  key={i}
                  className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between"
                >
                  <span className="font-medium text-white">{b.category}</span>
                  <span className="font-mono text-indigo-300 font-bold">
                    {fmtInr(b.suggestedMonthlyBudgetInr)}/mo
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* WEALTH: SAVINGS GOALS, INVESTMENTS & FD */}
        {section === 'wealth' && rep && (
          <div className="space-y-3 text-xs">
            <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-display font-bold text-sm text-white flex items-center gap-1.5">
                  <PiggyBank className="w-4 h-4 text-emerald-400" />
                  Savings Forecast
                </span>
                <span className="text-[10px] text-indigo-300 font-semibold uppercase">Estimate</span>
              </div>
              <p className="text-slate-300">{rep.savings.summary}</p>
              {rep.savings.goalForecasts.map((g, i) => (
                <div key={i} className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 space-y-0.5">
                  <div className="flex justify-between font-semibold text-white">
                    <span>{g.goalName}</span>
                    <span className="font-mono text-emerald-400">{g.progressPercent}%</span>
                  </div>
                  <p className="text-[11px] text-slate-400">{g.estimatedCompletionNote}</p>
                </div>
              ))}
            </div>

            <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 space-y-2">
              <div className="flex items-center gap-1.5 font-display font-bold text-sm text-white">
                <Sparkles className="w-4 h-4 text-indigo-400" />
                <span>Investments &amp; Fixed Deposits</span>
              </div>
              <p className="text-slate-300">{rep.investments.portfolioAllocationSummary}</p>
              <p className="text-slate-300">{rep.investments.fdSummary}</p>
              <p className="text-[11px] text-amber-300/90 pt-1 border-t border-slate-800">
                {rep.investments.historicalVsProjectionNote}
              </p>
            </div>
          </div>
        )}
      </div>
    </MobileBottomSheet>
  );
};
