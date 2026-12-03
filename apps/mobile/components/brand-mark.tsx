import { BankIcon, BriefcaseIcon, CarIcon, HouseIcon, MotorcycleIcon, ReceiptIcon, TrendUpIcon, WifiHighIcon, type Icon } from 'phosphor-react-native';
import { Image, Text, View } from 'react-native';

import type { CalendarIcon, CalendarKind } from '../lib/response-types';
import { themeColors, useTheme } from '../lib/theme';

/** The brands' own app icons, shipped with the app (same set as apps/web/public/brands). */
const BRANDS: Record<string, number> = {
  apple: require('../assets/brands/apple.png'),
  cez: require('../assets/brands/cez.png'),
  generali: require('../assets/brands/generali.png'),
  nova: require('../assets/brands/nova.png'),
  portu: require('../assets/brands/portu.png'),
  skyshowtime: require('../assets/brands/skyshowtime.png'),
  spotify: require('../assets/brands/spotify.png'),
  trading212: require('../assets/brands/trading212.png'),
  vodafone: require('../assets/brands/vodafone.png'),
  youtube: require('../assets/brands/youtube.png'),
};

const ICONS: Record<Exclude<CalendarIcon, 'person'>, Icon> = {
  home: HouseIcon,
  wifi: WifiHighIcon,
  bank: BankIcon,
  car: CarIcon,
  motorcycle: MotorcycleIcon,
  salary: BriefcaseIcon,
  invest: TrendUpIcon,
  receipt: ReceiptIcon,
};

const TINT: Record<CalendarKind, { bg: 'positive-soft' | 'surface-subtle' | 'accent-soft' | 'warning-soft'; fg: 'positive' | 'ink-muted' | 'accent' | 'warning' }> = {
  INCOME: { bg: 'positive-soft', fg: 'positive' },
  EXPENSE: { bg: 'surface-subtle', fg: 'ink-muted' },
  INVESTMENT: { bg: 'accent-soft', fg: 'accent' },
  INSURANCE: { bg: 'warning-soft', fg: 'warning' },
};

/** The payment's logo, or a glyph / the payer's initial on the kind's tint. */
export function BrandMark({ brand, icon, kind, title, size = 40 }: { brand: string | null; icon: CalendarIcon; kind: CalendarKind; title: string; size?: number }): React.JSX.Element {
  const { scheme } = useTheme();
  const palette = themeColors(scheme);
  const radius = Math.round(size * 0.28);
  const source = brand ? BRANDS[brand] : undefined;

  if (source) {
    return <Image source={source} style={{ width: size, height: size, borderRadius: radius, borderWidth: 1, borderColor: palette.line }} accessibilityIgnoresInvertColors />;
  }

  const tint = TINT[kind];
  if (icon === 'person') {
    return (
      <View style={{ width: size, height: size, borderRadius: size, backgroundColor: palette[tint.bg] }} className="items-center justify-center">
        <Text style={{ color: palette[tint.fg], fontSize: size * 0.42 }} className="font-sans-semibold">
          {(title.trim()[0] ?? '?').toUpperCase()}
        </Text>
      </View>
    );
  }

  const Glyph = ICONS[icon];
  return (
    <View style={{ width: size, height: size, borderRadius: radius, backgroundColor: palette[tint.bg] }} className="items-center justify-center">
      <Glyph color={palette[tint.fg]} size={Math.round(size * 0.52)} weight="duotone" />
    </View>
  );
}
