/** The 22 languages of the game: their codes, own names, direction and how their text is set. */

export type Lang =
  | 'en' | 'zh-CN' | 'zh-TW' | 'ja' | 'ko'
  | 'id' | 'th' | 'vi' | 'ms' | 'fil'
  | 'ar' | 'tr' | 'fa' | 'he'
  | 'es' | 'pt-BR' | 'fr' | 'de' | 'it' | 'ru' | 'pl' | 'nl';

/**
 * How lines of a language break: `cjk` between any two characters (Chinese, Japanese), `segment` at the word
 * boundaries the browser finds (Thai, written without spaces), `space` at spaces (the rest).
 */
export type WrapMode = 'cjk' | 'segment' | 'space';

/** The writing system, for the spacing of the letters (wide in Chinese and Japanese, none in joined Arabic script). */
export type Script = 'cjk' | 'hangul' | 'latin' | 'arabic' | 'hebrew' | 'thai';

export interface LanguageInfo {
  code: Lang;
  /** Its own name, as listed in the language picker. */
  native: string;
  /** Its English name (the picker's second line). */
  english: string;
  dir: 'ltr' | 'rtl';
  script: Script;
  wrap: WrapMode;
  /**
   * Width of a 3D line in this language against the Chinese it was laid out for (`maxChars` counts Chinese
   * characters, one em each): the same thought takes more room in letters.
   */
  widen: number;
  /** Locale for numbers and plurals (Intl). */
  intl: string;
  /** Font stacks of its text: the literary serif of the lines and titles, the sans of the controls. */
  serif: string;
  sans: string;
}

// English is set in the bundled serif (it holds all of ASCII), the other Latin and Cyrillic languages wholly in the
// system's own serif: the subset has no accented letters, and a word must not mix two typefaces.
const LATIN_SERIF = '"Noto Serif", "Source Serif Pro", Georgia, "Times New Roman", serif';
const LATIN_SANS = '"Noto Sans", "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const ZH_SC_SERIF = '"LifeSerif", "Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", "SimSun", serif';
const ZH_SC_SANS = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", "WenQuanYi Zen Hei", sans-serif';

function latin(code: Lang, native: string, english: string, intl: string = code): LanguageInfo {
  return { code, native, english, dir: 'ltr', script: 'latin', wrap: 'space', widen: 1.6, intl, serif: LATIN_SERIF, sans: LATIN_SANS };
}

export const LANGUAGES: readonly LanguageInfo[] = [
  { ...latin('en', 'English', 'English'), serif: `"LifeSerif", ${LATIN_SERIF}` },
  { code: 'zh-CN', native: '简体中文', english: 'Chinese (Simplified)', dir: 'ltr', script: 'cjk', wrap: 'cjk', widen: 1, intl: 'zh-CN', serif: ZH_SC_SERIF, sans: ZH_SC_SANS },
  {
    code: 'zh-TW', native: '繁體中文', english: 'Chinese (Traditional)', dir: 'ltr', script: 'cjk', wrap: 'cjk', widen: 1, intl: 'zh-TW',
    // (the bundled serif is a Simplified subset: Traditional text is set wholly in the system's own Ming / Song face)
    serif: '"Noto Serif TC", "Source Han Serif TC", "Songti TC", "PMingLiU", "MingLiU", "Noto Serif CJK TC", serif',
    sans: '"PingFang TC", "Microsoft JhengHei", "Noto Sans CJK TC", "Heiti TC", sans-serif',
  },
  {
    code: 'ja', native: '日本語', english: 'Japanese', dir: 'ltr', script: 'cjk', wrap: 'cjk', widen: 1.1, intl: 'ja',
    serif: '"Noto Serif JP", "Hiragino Mincho ProN", "Yu Mincho", "YuMincho", "MS PMincho", "Noto Serif CJK JP", serif',
    sans: '"Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic", "Meiryo", "Noto Sans CJK JP", sans-serif',
  },
  {
    code: 'ko', native: '한국어', english: 'Korean', dir: 'ltr', script: 'hangul', wrap: 'space', widen: 1.3, intl: 'ko',
    serif: '"Noto Serif KR", "AppleMyungjo", "Nanum Myeongjo", "Batang", "Noto Serif CJK KR", serif',
    sans: '"Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", "Noto Sans CJK KR", sans-serif',
  },
  latin('id', 'Bahasa Indonesia', 'Indonesian'),
  {
    code: 'th', native: 'ไทย', english: 'Thai', dir: 'ltr', script: 'thai', wrap: 'segment', widen: 1.6, intl: 'th',
    serif: '"Noto Serif Thai", "Noto Sans Thai", "Thonburi", "Leelawadee UI", "Tahoma", serif',
    sans: '"Noto Sans Thai", "Thonburi", "Leelawadee UI", "Tahoma", sans-serif',
  },
  latin('vi', 'Tiếng Việt', 'Vietnamese'),
  latin('ms', 'Bahasa Melayu', 'Malay'),
  latin('fil', 'Filipino', 'Filipino'),
  {
    // (Western digits, as in the translations' own years)
    code: 'ar', native: 'العربية', english: 'Arabic', dir: 'rtl', script: 'arabic', wrap: 'space', widen: 1.5, intl: 'ar-u-nu-latn',
    serif: '"Noto Naskh Arabic", "Geeza Pro", "Traditional Arabic", "Times New Roman", "Tahoma", serif',
    sans: '"Noto Sans Arabic", "Geeza Pro", "Segoe UI", "Tahoma", sans-serif',
  },
  latin('tr', 'Türkçe', 'Turkish'),
  {
    code: 'fa', native: 'فارسی', english: 'Persian', dir: 'rtl', script: 'arabic', wrap: 'space', widen: 1.5, intl: 'fa',
    serif: '"Vazirmatn", "Noto Naskh Arabic", "Geeza Pro", "Times New Roman", "Tahoma", serif',
    sans: '"Vazirmatn", "Noto Sans Arabic", "Segoe UI", "Tahoma", sans-serif',
  },
  {
    code: 'he', native: 'עברית', english: 'Hebrew', dir: 'rtl', script: 'hebrew', wrap: 'space', widen: 1.5, intl: 'he',
    serif: '"Noto Serif Hebrew", "Times New Roman", "David", "Arial Hebrew", serif',
    sans: '"Noto Sans Hebrew", "Arial Hebrew", "Segoe UI", Arial, sans-serif',
  },
  latin('es', 'Español', 'Spanish'),
  latin('pt-BR', 'Português', 'Portuguese (Brazil)'),
  latin('fr', 'Français', 'French'),
  latin('de', 'Deutsch', 'German'),
  latin('it', 'Italiano', 'Italian'),
  latin('ru', 'Русский', 'Russian'),
  latin('pl', 'Polski', 'Polish'),
  latin('nl', 'Nederlands', 'Dutch'),
];

export const DEFAULT_LANG: Lang = 'en';
/** The language the game is written in (its texts are the catalogs' keys). */
export const SOURCE_LANG: Lang = 'zh-CN';

export function languageInfo(code: Lang): LanguageInfo {
  return LANGUAGES.find((l) => l.code === code) ?? LANGUAGES[0]!;
}

/**
 * The game's language for a BCP 47 tag (or null): first the whole tag, then its primary language. Chinese written in
 * Traditional characters (zh-TW / zh-HK / zh-MO / zh-Hant) is 繁體中文, any other Chinese 简体中文; every Portuguese is
 * Brazilian; the old codes in (Indonesian), tl (Tagalog → Filipino) and iw (Hebrew) are understood.
 */
export function matchLanguage(tag: string | null | undefined): Lang | null {
  const t = (tag ?? '').trim().replace(/_/g, '-').toLowerCase();
  if (!t) return null;
  for (const l of LANGUAGES) if (l.code.toLowerCase() === t) return l.code;
  const parts = t.split('-');
  const primary = parts[0]!;
  if (primary === 'zh') {
    if (parts.includes('hans')) return 'zh-CN';
    if (parts.includes('hant') || parts.some((p) => p === 'tw' || p === 'hk' || p === 'mo')) return 'zh-TW';
    return 'zh-CN';
  }
  if (primary === 'pt') return 'pt-BR';
  if (primary === 'in') return 'id';
  if (primary === 'tl') return 'fil';
  if (primary === 'iw') return 'he';
  for (const l of LANGUAGES) if (l.code.split('-')[0]!.toLowerCase() === primary) return l.code;
  return null;
}

/** Where the language came from: the player's choice in the menu, the app's URL, the system, or the default. */
export type LanguageSource = 'saved' | 'url' | 'system' | 'default';

/** The player's own choice of language (the picker); nothing is stored until they choose. */
export const LANGUAGE_KEY = 'life-planet.lang.v1';

/**
 * The language to open in: the one chosen in the menu (localStorage) > the Combos App's `lang` / `locale` URL
 * parameter > navigator.languages / navigator.language (the system's, in order of preference) > English.
 */
export function detectLanguage(): { lang: Lang; from: LanguageSource } {
  try {
    const saved = matchLanguage(window.localStorage.getItem(LANGUAGE_KEY));
    if (saved) return { lang: saved, from: 'saved' };
  } catch {
    // (storage blocked: the choice cannot have been kept)
  }
  try {
    const params = new URLSearchParams(window.location.search);
    for (const name of ['lang', 'locale']) {
      const lang = matchLanguage(params.get(name));
      if (lang) return { lang, from: 'url' };
    }
  } catch {
    // (no readable URL)
  }
  const nav = typeof navigator === 'undefined' ? null : navigator;
  const tags = [...(nav?.languages ?? []), nav?.language ?? ''];
  for (const tag of tags) {
    const lang = matchLanguage(tag);
    if (lang) return { lang, from: 'system' };
  }
  return { lang: DEFAULT_LANG, from: 'default' };
}
