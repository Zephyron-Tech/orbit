import {
  Bank,
  Briefcase,
  Car,
  House,
  Motorcycle,
  Receipt,
  TrendUp,
  WifiHigh,
  type Icon,
} from '@phosphor-icons/react';
import Image from 'next/image';

export type CalendarKind = 'INCOME' | 'EXPENSE' | 'INVESTMENT' | 'INSURANCE';
export type CalendarIcon = 'home' | 'wifi' | 'bank' | 'person' | 'car' | 'motorcycle' | 'salary' | 'invest' | 'receipt';

/** Logos shipped in /public/brands, each the brand's own app icon. */
const BRANDS = new Set(['apple', 'cez', 'generali', 'nova', 'portu', 'skyshowtime', 'spotify', 'trading212', 'vodafone', 'youtube']);

const ICONS: Record<Exclude<CalendarIcon, 'person'>, Icon> = {
  home: House,
  wifi: WifiHigh,
  bank: Bank,
  car: Car,
  motorcycle: Motorcycle,
  salary: Briefcase,
  invest: TrendUp,
  receipt: Receipt,
};

export const KIND_TINT: Record<CalendarKind, string> = {
  INCOME: 'bg-[var(--positive-soft)] text-positive',
  EXPENSE: 'bg-surface-subtle text-ink-muted',
  INVESTMENT: 'bg-[var(--accent-soft)] text-accent',
  INSURANCE: 'bg-[var(--warning-soft)] text-warning',
};

function initials(title: string): string {
  return (title.trim()[0] ?? '?').toUpperCase();
}

/**
 * The payment's face in the calendar: its brand's logo when Orbit has one,
 * otherwise a glyph or the payer's initial on the kind's tint.
 */
export function BrandMark({
  brand,
  icon,
  kind,
  title,
  size = 40,
  className = '',
}: {
  brand: string | null;
  icon: CalendarIcon;
  kind: CalendarKind;
  title: string;
  size?: number;
  className?: string;
}): React.JSX.Element {
  const radius = Math.round(size * 0.28);
  const style = { width: size, height: size, borderRadius: radius };

  if (brand && BRANDS.has(brand)) {
    return (
      <span className={`relative inline-flex shrink-0 overflow-hidden ring-1 ring-[var(--line)] ${className}`} style={style}>
        <Image src={`/brands/${brand}.png`} alt="" width={size} height={size} className="size-full object-cover" unoptimized />
      </span>
    );
  }

  if (icon === 'person') {
    return (
      <span className={`inline-flex shrink-0 items-center justify-center font-semibold ${KIND_TINT[kind]} ${className}`} style={{ ...style, borderRadius: size, fontSize: size * 0.42 }} aria-hidden>
        {initials(title)}
      </span>
    );
  }

  const Glyph = ICONS[icon];
  return (
    <span className={`inline-flex shrink-0 items-center justify-center ${KIND_TINT[kind]} ${className}`} style={style} aria-hidden>
      <Glyph size={Math.round(size * 0.52)} weight="duotone" />
    </span>
  );
}
