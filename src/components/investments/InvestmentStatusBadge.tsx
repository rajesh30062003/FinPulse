import React from 'react';
import { getInvestmentStatusStyle, type AnyInvestmentStatus } from '../../utils/investmentSip';

interface InvestmentStatusBadgeProps {
  status: AnyInvestmentStatus;
  variant?: 'web' | 'mobile';
  className?: string;
}

export const InvestmentStatusBadge: React.FC<InvestmentStatusBadgeProps> = ({
  status,
  variant = 'web',
  className = '',
}) => {
  const style = getInvestmentStatusStyle(status);
  const colorClass = variant === 'mobile' ? style.mobileClass : style.webClass;

  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[10px] font-semibold whitespace-nowrap ${colorClass} ${className}`}
    >
      <span className={`w-1.5 h-1.5 rounded-full ${style.dotColor}`} aria-hidden="true" />
      <span>{style.label}</span>
    </span>
  );
};
