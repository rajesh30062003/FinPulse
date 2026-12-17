import React from 'react';
import { InvestmentsSheet } from './InvestmentsSheet';
import { FixedDepositsSheet } from './FixedDepositsSheet';
import { EmergencyFundSheet } from './EmergencyFundSheet';
import { SavingsGoalsSheet } from './SavingsGoalsSheet';

export type WealthModuleType =
  | 'investments'
  | 'fixed-deposits'
  | 'emergency-fund'
  | 'savings-goals'
  | null;

interface WealthDetailSheetProps {
  module: WealthModuleType;
  onClose: () => void;
}

export const WealthDetailSheet: React.FC<WealthDetailSheetProps> = ({ module, onClose }) => {
  return (
    <>
      <InvestmentsSheet isOpen={module === 'investments'} onClose={onClose} />
      <FixedDepositsSheet isOpen={module === 'fixed-deposits'} onClose={onClose} />
      <EmergencyFundSheet isOpen={module === 'emergency-fund'} onClose={onClose} />
      <SavingsGoalsSheet isOpen={module === 'savings-goals'} onClose={onClose} />
    </>
  );
};
