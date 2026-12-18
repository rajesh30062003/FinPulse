export type AiInsightFocus =
  | 'all'
  | 'health'
  | 'spending'
  | 'budget'
  | 'savings'
  | 'investments';

export interface AiChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AiStatusResponse {
  configured: boolean;
  model: string;
  cacheTtlSeconds: number;
  rateLimitMaxRequests: number;
  rateLimitWindowSeconds: number;
  disclaimer: string;
}

export interface AiFinancialSnapshotSummary {
  monthYear: string;
  currency: string;
  hasAnyFinancialData: boolean;
  monthlyIncomeInr: number;
  monthlyExpenseInr: number;
  monthlyNetSurplusInr: number;
  savingsRatePercent: number;
  bankBalanceInr: number;
  cashInHandInr: number;
  totalLiquidInr: number;
  creditCardOutstandingInr: number;
  creditCardAvailableCreditInr: number;
  investmentsInvestedInr: number;
  investmentsCurrentInr: number;
  investmentsGainLossInr: number;
  investmentsReturnPercent: number;
  activeFdPrincipalInr: number;
  activeFdMaturityInr: number;
  activeFdInterestInr: number;
  emergencyFundBalanceInr: number;
  emergencyFundTargetInr: number;
  savingsGoalsSavedInr: number;
  savingsGoalsTargetInr: number;
  netWorthInr: number;
  budgetTotalInr: number;
  budgetUtilizationPercent: number;
}

export interface AiInsightsReport {
  health: {
    scoreOutOf100: number;
    statusLabel: 'Strong' | 'Moderate' | 'Needs Attention' | 'Insufficient Data';
    summary: string;
    strengths: string[];
    weaknesses: string[];
    spendingRisks: string[];
    savingsOpportunities: string[];
    practicalSuggestions: string[];
  };
  spending: {
    summary: string;
    highestCategories: Array<{
      category: string;
      amountInr: number;
      sharePercent: number;
      momChangeNote: string;
    }>;
    unusualOrRecurringNotes: string[];
    majorChangeExplanation: string;
    recommendedCategoryBudgets: Array<{
      category: string;
      suggestedMonthlyBudgetInr: number;
      rationale: string;
    }>;
  };
  budget: {
    summary: string;
    overrunRiskLevel: 'Low' | 'Moderate' | 'High' | 'No Budget Set';
    categoriesAtRisk: string[];
    earlyWarnings: string[];
    suggestedAdjustments: string[];
  };
  savings: {
    summary: string;
    historicalMonthlySavingsRatePercent: number;
    estimatedMonthlySavingsCapacityInr: number;
    goalForecasts: Array<{
      goalName: string;
      progressPercent: number;
      estimatedCompletionNote: string;
      suggestedMonthlyContributionInr: number;
    }>;
    scenarioComparisons: string[];
  };
  investments: {
    summary: string;
    portfolioAllocationSummary: string;
    fdSummary: string;
    historicalVsProjectionNote: string;
    observations: string[];
  };
}

export interface AiInsightsResponse {
  success: boolean;
  monthYear: string;
  model: string;
  cached: boolean;
  generatedAt: string;
  expiresAt: string;
  isAiGenerated: true;
  disclaimer: string;
  verifiedSnapshot: AiFinancialSnapshotSummary;
  insights: AiInsightsReport;
  usage?: {
    promptTokens?: number;
    outputTokens?: number;
  };
}

export interface AiChatResponse {
  success: boolean;
  reply: string;
  highlights?: string[];
  estimatedFigures?: string[];
  monthYear: string;
  model: string;
  generatedAt: string;
  isAiGenerated: true;
  disclaimer: string;
  verifiedSnapshot: AiFinancialSnapshotSummary;
  usage?: {
    promptTokens?: number;
    outputTokens?: number;
  };
}
