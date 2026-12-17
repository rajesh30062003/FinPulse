import React from 'react';
import { Lock, ShieldCheck } from 'lucide-react';

export const MobileSessionLoader: React.FC = () => {
  return (
    <div className="min-h-screen bg-[#090D16] text-slate-100 flex flex-col items-center justify-center px-6 mobile-safe-top mobile-safe-bottom select-none">
      <div className="relative mb-6">
        <div className="w-20 h-20 rounded-3xl bg-gradient-to-br from-indigo-500 via-blue-600 to-indigo-700 flex items-center justify-center shadow-2xl shadow-indigo-950/70 ring-1 ring-white/15">
          <ShieldCheck className="w-10 h-10 text-white animate-pulse" />
        </div>
        <div className="absolute -bottom-1 -right-1 w-7 h-7 rounded-full bg-[#090D16] border border-emerald-500/80 flex items-center justify-center">
          <Lock className="w-3.5 h-3.5 text-emerald-400" />
        </div>
      </div>

      <div className="text-center space-y-2 max-w-xs">
        <div className="flex items-center justify-center gap-2">
          <span className="font-display font-extrabold text-2xl tracking-tight text-white">FinPulse</span>
          <span className="px-2 py-0.5 rounded-full bg-indigo-500/15 border border-indigo-400/30 text-[10px] font-semibold text-indigo-300 uppercase tracking-wider">
            Mobile
          </span>
        </div>
        <p className="text-xs font-medium text-slate-300">Restoring secure session...</p>
        <p className="text-[11px] text-slate-500 leading-relaxed">
          Verifying credentials with FinPulse Vault
        </p>
      </div>

      <div className="w-40 h-1 rounded-full bg-slate-800 overflow-hidden mt-6">
        <div className="h-full w-1/2 rounded-full bg-gradient-to-r from-indigo-500 to-sky-400 animate-pulse" />
      </div>
    </div>
  );
};
