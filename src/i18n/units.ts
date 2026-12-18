import type { Lang } from './languages';

/**
 * The units of the statistics (statistics.json `unit`, and the units right after a number in the data texts),
 * spoken in each language. A Chinese unit is a power of ten (万 = 10⁴, 亿 = 10⁸) and the thing counted; Chinese,
 * Japanese and Korean count in 万 and 亿 themselves, every other language gets the whole number in its own words
 * ("6.57 million people").
 */

/** Power of ten and the thing counted: 万人 → 10⁴ people, 亿 → 10⁸ (nothing named). */
export function splitUnit(unit: string): { pow: number; base: string } {
  const m = /^(万|亿)?(.*)$/u.exec(unit)!;
  return { pow: m[1] === '万' ? 4 : m[1] === '亿' ? 8 : 0, base: m[2] ?? '' };
}

/** The units as Chinese (Traditional), Japanese and Korean write them after the number (they keep 万 and 亿). */
export const EAST_ASIAN_UNITS: Partial<Record<Lang, Record<string, string>>> = {
  'zh-TW': { 万人: '萬人', 亿美元: '億美元', 元: '元', 分钟: '分鐘', 亿: '億', 万公里: '萬公里', 亿人次: '億人次', '%': '%', 万: '萬', 人: '人', 人次: '人次', 美元: '美元', 公里: '公里' },
  ja: { 万人: '万人', 亿美元: '億ドル', 元: '元', 分钟: '分', 亿: '億', 万公里: '万km', 亿人次: '億人', '%': '%', 万: '万', 人: '人', 人次: '人', 美元: 'ドル', 公里: 'km' },
  ko: { 万人: '만 명', 亿美元: '억 달러', 元: '위안', 分钟: '분', 亿: '억', 万公里: '만 km', 亿人次: '억 명', '%': '%', 万: '만', 人: '명', 人次: '명', 美元: '달러', 公里: 'km' },
};

type PluralForms = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };

/** A counted thing: after a scale word (million, Millionen, миллиона), and after a plain number by plural form. */
interface Noun {
  scaled: string;
  plain: PluralForms;
}

interface UnitWords {
  /** What joins the number (or its scale word) and the thing: a space, or nothing (Thai). */
  join?: string;
  nouns: Record<'人' | '人次' | '美元' | '元' | '公里', Noun>;
}

function same(word: string): Noun {
  return { scaled: word, plain: { other: word } };
}

/** French, Spanish, Portuguese and Italian say "millions de personnes", but "2 337 yuans". */
function romance(of: string, plain: PluralForms): Noun {
  return { scaled: `${of} ${plain.other}`, plain };
}

export const UNIT_WORDS: Partial<Record<Lang, UnitWords>> = {
  en: { nouns: { 人: { scaled: 'people', plain: { one: 'person', other: 'people' } }, 人次: { scaled: 'passenger trips', plain: { one: 'passenger trip', other: 'passenger trips' } }, 美元: { scaled: 'US dollars', plain: { one: 'US dollar', other: 'US dollars' } }, 元: same('yuan'), 公里: same('km') } },
  id: { nouns: { 人: same('orang'), 人次: same('perjalanan'), 美元: same('dolar AS'), 元: same('yuan'), 公里: same('km') } },
  th: { join: '', nouns: { 人: same('คน'), 人次: same('เที่ยว'), 美元: same('ดอลลาร์สหรัฐ'), 元: same('หยวน'), 公里: same('กม.') } },
  vi: { nouns: { 人: same('người'), 人次: same('lượt hành khách'), 美元: same('đô la Mỹ'), 元: same('nhân dân tệ'), 公里: same('km') } },
  ms: { nouns: { 人: same('orang'), 人次: same('perjalanan'), 美元: same('dolar AS'), 元: same('yuan'), 公里: same('km') } },
  fil: { nouns: { 人: { scaled: 'na katao', plain: { other: 'katao' } }, 人次: { scaled: 'na biyahe', plain: { other: 'biyahe' } }, 美元: { scaled: 'na dolyar ng US', plain: { other: 'dolyar ng US' } }, 元: { scaled: 'na yuan', plain: { other: 'yuan' } }, 公里: same('km') } },
  ar: { nouns: { 人: same('شخص'), 人次: same('رحلة'), 美元: same('دولار أمريكي'), 元: same('يوان'), 公里: same('كم') } },
  tr: { nouns: { 人: same('kişi'), 人次: same('yolculuk'), 美元: same('ABD doları'), 元: same('yuan'), 公里: same('km') } },
  fa: { nouns: { 人: same('نفر'), 人次: same('سفر'), 美元: same('دلار آمریکا'), 元: same('یوان'), 公里: same('کیلومتر') } },
  he: { nouns: { 人: same('איש'), 人次: same('נסיעות'), 美元: same('דולר'), 元: same('יואן'), 公里: same('ק״מ') } },
  es: { nouns: { 人: romance('de', { one: 'persona', other: 'personas' }), 人次: romance('de', { one: 'viaje', other: 'viajes' }), 美元: romance('de', { one: 'dólar estadounidense', other: 'dólares estadounidenses' }), 元: romance('de', { one: 'yuan', other: 'yuanes' }), 公里: romance('de', { other: 'km' }) } },
  'pt-BR': { nouns: { 人: romance('de', { one: 'pessoa', other: 'pessoas' }), 人次: romance('de', { one: 'viagem', other: 'viagens' }), 美元: romance('de', { one: 'dólar americano', other: 'dólares americanos' }), 元: romance('de', { one: 'yuan', other: 'yuans' }), 公里: romance('de', { other: 'km' }) } },
  fr: { nouns: { 人: romance('de', { one: 'personne', other: 'personnes' }), 人次: romance('de', { one: 'voyage', other: 'voyages' }), 美元: romance('de', { one: 'dollar américain', other: 'dollars américains' }), 元: romance('de', { one: 'yuan', other: 'yuans' }), 公里: romance('de', { other: 'km' }) } },
  de: { nouns: { 人: { scaled: 'Menschen', plain: { one: 'Mensch', other: 'Menschen' } }, 人次: { scaled: 'Fahrten', plain: { one: 'Fahrt', other: 'Fahrten' } }, 美元: same('US-Dollar'), 元: same('Yuan'), 公里: same('km') } },
  it: { nouns: { 人: romance('di', { one: 'persona', other: 'persone' }), 人次: romance('di', { one: 'viaggio', other: 'viaggi' }), 美元: romance('di', { one: 'dollaro statunitense', other: 'dollari statunitensi' }), 元: romance('di', { other: 'yuan' }), 公里: romance('di', { other: 'km' }) } },
  ru: { nouns: { 人: { scaled: 'человек', plain: { one: 'человек', few: 'человека', many: 'человек', other: 'человека' } }, 人次: { scaled: 'поездок', plain: { one: 'поездка', few: 'поездки', many: 'поездок', other: 'поездки' } }, 美元: { scaled: 'долларов США', plain: { one: 'доллар США', few: 'доллара США', many: 'долларов США', other: 'доллара США' } }, 元: { scaled: 'юаней', plain: { one: 'юань', few: 'юаня', many: 'юаней', other: 'юаня' } }, 公里: same('км') } },
  pl: { nouns: { 人: { scaled: 'osób', plain: { one: 'osoba', few: 'osoby', many: 'osób', other: 'osoby' } }, 人次: { scaled: 'podróży', plain: { one: 'podróż', few: 'podróże', many: 'podróży', other: 'podróży' } }, 美元: { scaled: 'dolarów amerykańskich', plain: { one: 'dolar amerykański', few: 'dolary amerykańskie', many: 'dolarów amerykańskich', other: 'dolara amerykańskiego' } }, 元: { scaled: 'juanów', plain: { one: 'juan', few: 'juany', many: 'juanów', other: 'juana' } }, 公里: same('km') } },
  nl: { nouns: { 人: same('mensen'), 人次: same('reizen'), 美元: same('Amerikaanse dollar'), 元: same('yuan'), 公里: same('km') } },
};

export function nounFor(lang: Lang, base: string): { noun: Noun; join: string } | null {
  const words = UNIT_WORDS[lang];
  const noun = words?.nouns[base as keyof UnitWords['nouns']];
  return noun ? { noun, join: words!.join ?? ' ' } : null;
}
