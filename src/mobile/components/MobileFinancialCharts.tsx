import React from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Inbox } from 'lucide-react';
import { useMobilePreferences } from '../context/MobilePreferencesContext';
import { formatCurrencyFromPaise } from '../utils/formatters';
import { formatAxisINR, type CategorySlicePoint } from '../utils/analyticsCharts';

export const CHART_PALETTE = [
  '#6366f1',
  '#0ea5e9',
  '#10b981',
  '#f59e0b',
  '#f43f5e',
  '#a855f7',
  '#14b8a6',
];

function useChartColors() {
  const { theme } = useMobilePreferences();
  const isLight = theme === 'light';
  return {
    isLight,
    gridStroke: isLight ? '#e2e8f0' : '#1e293b',
    axisText: isLight ? '#475569' : '#94a3b8',
    tooltipBg: isLight ? '#ffffff' : '#0f172a',
    tooltipBorder: isLight ? '#cbd5e1' : '#334155',
    tooltipText: isLight ? '#0f172a' : '#f8fafc',
  };
}

export const ChartEmptyBox: React.FC<{ message: string; heightClass?: string }> = ({
  message,
  heightClass = 'h-48',
}) => (
  <div
    className={`${heightClass} flex flex-col items-center justify-center text-center px-4 rounded-2xl bg-slate-950/50 border border-dashed border-slate-800/80`}
  >
    <Inbox className="w-6 h-6 text-slate-500 mb-1.5" />
    <p className="text-xs text-slate-400 leading-relaxed">{message}</p>
  </div>
);

interface CurrencyTooltipProps {
  active?: boolean;
  payload?: Array<{
    name?: string;
    value?: number;
    color?: string;
    dataKey?: string;
  }>;
  label?: string;
  currency: string;
  showDecimals?: boolean;
  unit?: 'currency' | 'percent';
}

const MobileChartTooltip: React.FC<CurrencyTooltipProps> = ({
  active,
  payload,
  label,
  currency,
  showDecimals = false,
  unit = 'currency',
}) => {
  const colors = useChartColors();
  if (!active || !payload || payload.length === 0) return null;

  return (
    <div
      style={{
        backgroundColor: colors.tooltipBg,
        borderColor: colors.tooltipBorder,
        color: colors.tooltipText,
      }}
      className="rounded-xl border px-3 py-2 shadow-xl text-[11px] space-y-1 max-w-[210px]"
    >
      {label && <p className="font-semibold opacity-80 border-b border-slate-700/30 pb-1">{label}</p>}
      {payload.map((entry, idx) => {
        const val = Number(entry.value) || 0;
        const formatted =
          unit === 'percent'
            ? `${val.toFixed(1)}%`
            : formatCurrencyFromPaise(Math.round(val * 100), currency, showDecimals);
        return (
          <div key={`${entry.name}-${idx}`} className="flex items-center justify-between gap-3">
            <span className="inline-flex items-center gap-1.5 truncate">
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: entry.color || '#6366f1' }}
              />
              <span className="truncate">{entry.name}</span>
            </span>
            <span className="font-mono font-bold shrink-0">{formatted}</span>
          </div>
        );
      })}
    </div>
  );
};

export const IncomeVsExpenseBarChart: React.FC<{
  incomePaise: number;
  expensePaise: number;
  investmentPaise?: number;
  currency: string;
  showDecimals?: boolean;
  height?: number;
}> = ({
  incomePaise,
  expensePaise,
  investmentPaise = 0,
  currency,
  showDecimals = false,
  height = 185,
}) => {
  const colors = useChartColors();
  const hasAny = incomePaise > 0 || expensePaise > 0 || investmentPaise > 0;
  if (!hasAny) {
    return <ChartEmptyBox message="No income or expense activity recorded for this period." heightClass="h-44" />;
  }

  const data = [
    { name: 'Income', Amount: incomePaise / 100, fill: '#10b981' },
    { name: 'Expenses', Amount: expensePaise / 100, fill: '#f43f5e' },
    ...(investmentPaise > 0
      ? [{ name: 'Invested', Amount: investmentPaise / 100, fill: '#6366f1' }]
      : []),
  ];

  return (
    <div style={{ width: '100%', height }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke={colors.gridStroke} vertical={false} />
          <XAxis
            dataKey="name"
            tick={{ fill: colors.axisText, fontSize: 11 }}
            axisLine={false}
            tickLine={false}
          />
          <YAxis
            tickFormatter={formatAxisINR}
            tick={{ fill: colors.axisText, fontSize: 10 }}
            axisLine={false}
            tickLine={false}
            width={52}
          />
          <Tooltip
            content={<MobileChartTooltip currency={currency} showDecimals={showDecimals} />}
            cursor={{ fill: colors.isLight ? 'rgba(15,23,42,0.04)' : 'rgba(255,255,255,0.04)' }}
          />
          <Bar dataKey="Amount" radius={[8, 8, 0, 0]} maxBarSize={46}>
            {data.map((entry) => (
              <Cell key={entry.name} fill={entry.fill} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
};

export const CashflowTimelineChart: React.FC<{
  data: Array<{
    label: string;
    incomeRupees: number;
    expenseRupees: number;
    netRupees?: number;
  }>;
  currency: string;
  showDecimals?: boolean;
  height?: number;
}> = ({ data, currency, showDecimals = false, height = 215 }) => {
  const colors = useChartColors();
  const hasActivity = data.some((d) => d.incomeRupees > 0 || d.expenseRupees > 0);
  if (!hasActivity) {
    return <ChartEmptyBox message="No cash flow recorded across this date range." />;
  }

  return (
    <div style={{ width: '100%', height }}>
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke={colors.gridStroke} vertical={false} />
          <XAxis
            dataKey="label"
            tick={{ fill: colors.axisText, fontSize: 10 }}
            axisLine={false}
            tickLine={false}
            minTickGap={16}
          />
          <YAxis
            tickFormatter={formatAxisINR}
            tick={{ fill: colors.axisText, fontSize: 10 }}
            axisLine={false}
            tickLine={false}
            width={52}
          />
          <Tooltip content={<MobileChartTooltip currency={currency} showDecimals={showDecimals} />} />
          <Legend wrapperStyle={{ fontSize: 11, paddingTop: 4 }} />
          <Bar dataKey="incomeRupees" name="Income" fill="#10b981" radius={[4, 4, 0, 0]} maxBarSize={18} />
          <Bar dataKey="expenseRupees" name="Expenses" fill="#f43f5e" radius={[4, 4, 0, 0]} maxBarSize={18} />
          {data.some((d) => d.netRupees !== undefined) && (
            <Line
              type="monotone"
              dataKey="netRupees"
              name="Net Cash Flow"
              stroke="#6366f1"
              strokeWidth={2}
              dot={data.length <= 15 ? { r: 2.5 } : false}
            />
          )}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
};

export const SavingsAndNetWorthChart: React.FC<{
  data: Array<{
    label: string;
    netRupees: number;
    netWorthRupees: number;
    savingsRatePercent: number;
    hasActivity: boolean;
  }>;
  mode: 'savings' | 'networth';
  currency: string;
  showDecimals?: boolean;
  height?: number;
}> = ({ data, mode, currency, showDecimals = false, height = 210 }) => {
  const colors = useChartColors();
  const hasAny =
    mode === 'networth'
      ? data.length > 0 && data.some((d) => d.netWorthRupees !== 0 || d.hasActivity)
      : data.some((d) => d.hasActivity || d.netRupees !== 0);

  if (!hasAny) {
    return (
      <ChartEmptyBox
        message={
          mode === 'networth'
            ? 'Add accounts, holdings, or transactions to track net worth.'
            : 'No monthly savings trend available for this year yet.'
        }
      />
    );
  }

  return (
    <div style={{ width: '100%', height }}>
      <ResponsiveContainer width="100%" height="100%">
        {mode === 'networth' ? (
          <AreaChart data={data} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
            <defs>
              <linearGradient id="fpNetWorthGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#6366f1" stopOpacity={0.35} />
                <stop offset="95%" stopColor="#6366f1" stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke={colors.gridStroke} vertical={false} />
            <XAxis
              dataKey="label"
              tick={{ fill: colors.axisText, fontSize: 10 }}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              tickFormatter={formatAxisINR}
              tick={{ fill: colors.axisText, fontSize: 10 }}
              axisLine={false}
              tickLine={false}
              width={52}
            />
            <Tooltip content={<MobileChartTooltip currency={currency} showDecimals={showDecimals} />} />
            <Area
              type="monotone"
              dataKey="netWorthRupees"
              name="Net Worth"
              stroke="#6366f1"
              strokeWidth={2.5}
              fill="url(#fpNetWorthGrad)"
            />
          </AreaChart>
        ) : (
          <BarChart data={data} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={colors.gridStroke} vertical={false} />
            <XAxis
              dataKey="label"
              tick={{ fill: colors.axisText, fontSize: 10 }}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              tickFormatter={formatAxisINR}
              tick={{ fill: colors.axisText, fontSize: 10 }}
              axisLine={false}
              tickLine={false}
              width={52}
            />
            <Tooltip content={<MobileChartTooltip currency={currency} showDecimals={showDecimals} />} />
            <Bar dataKey="netRupees" name="Monthly Savings" radius={[5, 5, 0, 0]} maxBarSize={20}>
              {data.map((pt) => (
                <Cell
                  key={pt.label}
                  fill={pt.netRupees >= 0 ? '#10b981' : '#f43f5e'}
                />
              ))}
            </Bar>
          </BarChart>
        )}
      </ResponsiveContainer>
    </div>
  );
};

export const ExpenseDonutChart: React.FC<{
  slices: CategorySlicePoint[];
  currency: string;
  showDecimals?: boolean;
}> = ({ slices, currency, showDecimals = false }) => {
  if (slices.length === 0) {
    return <ChartEmptyBox message="No ordinary expenses recorded for this period." heightClass="h-44" />;
  }

  return (
    <div className="space-y-3">
      <div style={{ width: '100%', height: 190 }}>
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={slices}
              dataKey="valueRupees"
              nameKey="name"
              cx="50%"
              cy="50%"
              innerRadius={48}
              outerRadius={76}
              paddingAngle={2}
            >
              {slices.map((slice, idx) => (
                <Cell
                  key={slice.name}
                  fill={CHART_PALETTE[idx % CHART_PALETTE.length]}
                  stroke="transparent"
                />
              ))}
            </Pie>
            <Tooltip content={<MobileChartTooltip currency={currency} showDecimals={showDecimals} />} />
          </PieChart>
        </ResponsiveContainer>
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        {slices.map((slice, idx) => (
          <div
            key={slice.name}
            className="flex items-center justify-between gap-2 rounded-xl bg-slate-950/60 border border-slate-800/70 px-2.5 py-1.5 text-[11px]"
          >
            <span className="inline-flex items-center gap-1.5 min-w-0">
              <span
                className="w-2.5 h-2.5 rounded-full shrink-0"
                style={{ backgroundColor: CHART_PALETTE[idx % CHART_PALETTE.length] }}
              />
              <span className="text-slate-200 truncate">{slice.name}</span>
            </span>
            <span className="font-mono font-semibold text-slate-300 shrink-0">
              {slice.percentage}%
            </span>
          </div>
        ))}
      </div>
    </div>
  );
};

export const InvestmentAllocationChart: React.FC<{
  byType: Array<{
    type: string;
    investedInPaise: number;
    currentValueInPaise: number;
    allocationPercent?: number;
  }>;
  currency: string;
  showDecimals?: boolean;
}> = ({ byType, currency, showDecimals = false }) => {
  const colors = useChartColors();
  if (byType.length === 0) {
    return <ChartEmptyBox message="No investments added yet. Tap Investments below to track holdings." heightClass="h-44" />;
  }

  const data = byType.map((item) => ({
    name: item.type.replace(' Investments', ''),
    Invested: item.investedInPaise / 100,
    Current: item.currentValueInPaise / 100,
  }));

  return (
    <div style={{ width: '100%', height: 190 }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke={colors.gridStroke} vertical={false} />
          <XAxis
            dataKey="name"
            tick={{ fill: colors.axisText, fontSize: 10 }}
            axisLine={false}
            tickLine={false}
          />
          <YAxis
            tickFormatter={formatAxisINR}
            tick={{ fill: colors.axisText, fontSize: 10 }}
            axisLine={false}
            tickLine={false}
            width={52}
          />
          <Tooltip content={<MobileChartTooltip currency={currency} showDecimals={showDecimals} />} />
          <Legend wrapperStyle={{ fontSize: 11, paddingTop: 4 }} />
          <Bar dataKey="Invested" fill="#64748b" radius={[4, 4, 0, 0]} maxBarSize={20} />
          <Bar dataKey="Current" fill="#10b981" radius={[4, 4, 0, 0]} maxBarSize={20} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
};

export const FixedDepositSummaryChart: React.FC<{
  items: Array<{
    id: string;
    fdName: string;
    principalInPaise: number;
    interestEarnedInPaise: number;
    maturityAmountInPaise: number;
  }>;
  currency: string;
  showDecimals?: boolean;
}> = ({ items, currency, showDecimals = false }) => {
  const colors = useChartColors();
  if (items.length === 0) {
    return <ChartEmptyBox message="No active fixed deposits to chart." heightClass="h-40" />;
  }

  const data = items.slice(0, 5).map((fd) => ({
    name: fd.fdName.length > 12 ? `${fd.fdName.slice(0, 11)}…` : fd.fdName,
    Principal: fd.principalInPaise / 100,
    Interest: Math.max(0, fd.interestEarnedInPaise / 100),
  }));

  return (
    <div style={{ width: '100%', height: 185 }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke={colors.gridStroke} vertical={false} />
          <XAxis
            dataKey="name"
            tick={{ fill: colors.axisText, fontSize: 10 }}
            axisLine={false}
            tickLine={false}
          />
          <YAxis
            tickFormatter={formatAxisINR}
            tick={{ fill: colors.axisText, fontSize: 10 }}
            axisLine={false}
            tickLine={false}
            width={52}
          />
          <Tooltip content={<MobileChartTooltip currency={currency} showDecimals={showDecimals} />} />
          <Legend wrapperStyle={{ fontSize: 11, paddingTop: 4 }} />
          <Bar dataKey="Principal" stackId="fd" fill="#0ea5e9" radius={[0, 0, 0, 0]} maxBarSize={28} />
          <Bar dataKey="Interest" stackId="fd" fill="#10b981" radius={[6, 6, 0, 0]} maxBarSize={28} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
};
