// Accents. A recogniser trained on one variety of a language does noticeably worse
// on another, so where a regional model exists it is worth choosing deliberately:
// a Nigerian speaking English is better served by en-NG than by en-US.
//
// What this cannot do is make a model for a language-and-accent pair that nobody
// trained — there is no "Italian as spoken by a Nigerian" recogniser. The UI says so.
//
// The choice is a setting kept on this phone only; it is never sent anywhere except as the
// locale code the speech recogniser and voice are asked to use.

import { tk } from '../i18n/t';

export type Variant = { code: string; label: string };

// Every regional variety Google's speech recognition offers for the languages in the app, most
// widely spoken first. Codes are BCP-47 (language-REGION), which is what Android's recogniser,
// the phone's voices and the browser's Web Speech API all expect. Anything else the phone
// reports for a language is added to these at run time (see mergeVariants).
const REGIONS: Record<string, string> = {
  en: 'US GB NG IN PK PH KE GH ZA TZ AU CA IE NZ SG HK',
  es: 'ES MX US AR CO PE VE CL EC GT CU BO DO HN PY SV NI CR PA UY PR',
  fr: 'FR CA BE CH',
  pt: 'BR PT',
  de: 'DE AT CH',
  it: 'IT CH',
  nl: 'NL BE',
  ar: 'SA EG AE MA DZ TN IQ JO LB KW QA BH OM YE PS',
  bn: 'BD IN',
  ur: 'PK IN',
  ta: 'IN LK SG MY',
  sw: 'KE TZ',
  ms: 'MY',
};

// Region names in English, translated where shown with t(); catalogs carry each language's own
// (CLDR) name for every one of them.
export const REGION_NAMES: Record<string, string> = {
  AE: tk('United Arab Emirates'), AR: tk('Argentina'), AT: tk('Austria'), AU: tk('Australia'),
  BD: tk('Bangladesh'), BE: tk('Belgium'), BH: tk('Bahrain'), BO: tk('Bolivia'), BR: tk('Brazil'),
  CA: tk('Canada'), CH: tk('Switzerland'), CL: tk('Chile'), CO: tk('Colombia'), CR: tk('Costa Rica'),
  CU: tk('Cuba'), DE: tk('Germany'), DO: tk('Dominican Republic'), DZ: tk('Algeria'), EC: tk('Ecuador'),
  EG: tk('Egypt'), ES: tk('Spain'), FR: tk('France'), GB: tk('United Kingdom'), GH: tk('Ghana'),
  GT: tk('Guatemala'), HK: tk('Hong Kong'), HN: tk('Honduras'), IE: tk('Ireland'), IN: tk('India'),
  IQ: tk('Iraq'), IT: tk('Italy'), JO: tk('Jordan'), KE: tk('Kenya'), KW: tk('Kuwait'),
  LB: tk('Lebanon'), LK: tk('Sri Lanka'), MA: tk('Morocco'), MX: tk('Mexico'), MY: tk('Malaysia'),
  NG: tk('Nigeria'), NI: tk('Nicaragua'), NL: tk('Netherlands'), NZ: tk('New Zealand'), OM: tk('Oman'),
  PA: tk('Panama'), PE: tk('Peru'), PH: tk('Philippines'), PK: tk('Pakistan'), PR: tk('Puerto Rico'),
  PS: tk('Palestine'), PT: tk('Portugal'), PY: tk('Paraguay'), QA: tk('Qatar'), SA: tk('Saudi Arabia'),
  SG: tk('Singapore'), SV: tk('El Salvador'), TN: tk('Tunisia'), TZ: tk('Tanzania'), US: tk('United States'),
  UY: tk('Uruguay'), VE: tk('Venezuela'), YE: tk('Yemen'), ZA: tk('South Africa'),
};

// Chinese is named by script and place rather than by country alone
const SPECIAL: Record<string, Variant[]> = {
  'zh-CN': [{ code: 'zh-CN', label: tk('Mainland, Mandarin') }],
  'zh-TW': [
    { code: 'zh-TW', label: tk('Taiwan') },
    { code: 'zh-HK', label: tk('Hong Kong') },
  ],
};

const VARIANTS: Record<string, Variant[]> = {
  ...Object.fromEntries(
    Object.entries(REGIONS).map(([lang, regions]) => [
      lang,
      regions.split(' ').map((r) => ({ code: `${lang}-${r}`, label: REGION_NAMES[r] ?? r })),
    ])
  ),
  ...SPECIAL,
};

/** The regional choices for a language, or an empty list when there is only one. */
export function variantsFor(lang: string): Variant[] {
  return VARIANTS[lang] ?? VARIANTS[lang.split('-')[0]] ?? [];
}

export function hasVariants(lang: string): boolean {
  return variantsFor(lang).length > 1;
}

/** Every language with more than one accent to choose from. */
export function languagesWithAccents(): string[] {
  return Object.keys(VARIANTS).filter((l) => VARIANTS[l].length > 1);
}

/** True when `code` is a regional form of `lang` — used to match device locales. */
export function belongsTo(code: string, lang: string): boolean {
  const base = lang.split('-')[0].toLowerCase();
  return code.toLowerCase().replace('_', '-').split('-')[0] === base;
}

/** "en-JM" → "JM"; undefined when the locale names no region. */
export function regionOf(code: string): string | undefined {
  const parts = code.replace('_', '-').split('-');
  const region = parts.slice(1).find((p) => /^[A-Za-z]{2}$|^\d{3}$/.test(p));
  return region?.toUpperCase();
}

/**
 * Merges the curated list with whatever the device reports, so a locale the phone
 * actually has is never hidden and one it lacks is marked. A locale only the phone knows is
 * labelled with its region's name where the app knows it.
 */
export function mergeVariants(lang: string, deviceLocales: string[]): (Variant & { installed?: boolean })[] {
  const normalise = (c: string) => c.replace('_', '-');
  const have = new Set(deviceLocales.map((c) => normalise(c).toLowerCase()));
  const out: (Variant & { installed?: boolean })[] = variantsFor(lang).map((v) => ({
    ...v,
    installed: have.size ? have.has(v.code.toLowerCase()) : undefined,
  }));
  for (const raw of deviceLocales) {
    const code = normalise(raw);
    if (!belongsTo(code, lang)) continue;
    if (out.some((v) => v.code.toLowerCase() === code.toLowerCase())) continue;
    const region = regionOf(code);
    out.push({ code, label: (region && REGION_NAMES[region]) || code, installed: true });
  }
  return out;
}

/**
 * The accent to use for a language. The user's own choice wins; otherwise, for the phone's own
 * language, the variety of the phone's region (a phone set to English (Nigeria) hears English as
 * Nigerian English, but its Italian stays Italian); otherwise the language's default.
 */
export function localeFor(lang: string, chosen: Record<string, string>, fallback: string, phone?: string): string {
  const pick = chosen[lang];
  if (pick && belongsTo(pick, lang)) return pick;
  if (phone && belongsTo(phone, lang)) {
    const region = regionOf(phone);
    const local = region && variantsFor(lang).find((v) => regionOf(v.code) === region);
    if (local) return local.code;
  }
  return fallback || variantsFor(lang)[0]?.code || lang;
}

/** The phone's own locale, e.g. "en-NG". */
export function phoneLocaleCode(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale || '';
  } catch {
    return '';
  }
}
