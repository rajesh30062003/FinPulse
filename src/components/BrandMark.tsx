import React from 'react';
import officialLogoUrl from '../assets/finpulse-logo.png';

export type BrandMarkSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

interface BrandMarkProps {
  size?: BrandMarkSize;
  className?: string;
  decorative?: boolean;
  priority?: boolean;
}

const SIZE_MAP: Record<BrandMarkSize, { px: number; radius: string; box: string }> = {
  xs: { px: 28, radius: 'rounded-lg', box: 'w-7 h-7' },
  sm: { px: 32, radius: 'rounded-lg', box: 'w-8 h-8' },
  md: { px: 40, radius: 'rounded-xl', box: 'w-10 h-10' },
  lg: { px: 44, radius: 'rounded-2xl', box: 'w-11 h-11' },
  xl: { px: 80, radius: 'rounded-2xl', box: 'w-20 h-20' },
};

/**
 * Renders the official FinPulse logo artwork with strict 1:1 aspect ratio,
 * zero cropping/distortion, and high-contrast framing for both dark and light themes.
 */
export const BrandMark: React.FC<BrandMarkProps> = ({
  size = 'md',
  className = '',
  decorative = false,
  priority = false,
}) => {
  const cfg = SIZE_MAP[size];

  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden bg-[#081437] ring-1 ring-slate-900/15 dark:ring-white/15 shadow-sm select-none aspect-square ${cfg.box} ${cfg.radius} ${className}`}
    >
      <img
        src={officialLogoUrl}
        alt={decorative ? '' : 'FinPulse official logo'}
        width={cfg.px}
        height={cfg.px}
        aria-hidden={decorative ? true : undefined}
        fetchPriority={priority ? 'high' : 'auto'}
        decoding="async"
        className="w-full h-full object-contain block"
      />
    </span>
  );
};
