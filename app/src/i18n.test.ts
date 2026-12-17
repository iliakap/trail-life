import { describe, expect, it } from 'vitest';
import { detectLang, dictionariesForTest, pluralCategory, setLang, t, tp } from './i18n.ts';

const { en, he } = dictionariesForTest;
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1] ?? '').sort();

describe('dictionaries', () => {
  it('Hebrew has every English key, and nothing else except extra plural forms', () => {
    const missing = Object.keys(en).filter((k) => !(k in he));
    expect(missing).toEqual([]);
    const extra = Object.keys(he).filter(
      (k) => !(k in en) && !/\.(zero|one|two|few|many)$/.test(k),
    );
    expect(extra).toEqual([]);
  });

  it('every key uses the same placeholders in both languages', () => {
    for (const [k, v] of Object.entries(en)) {
      expect(placeholders(he[k] ?? ''), k).toEqual(placeholders(v));
    }
  });

  it('Hebrew texts are Hebrew (no English left over except names)', () => {
    const untranslated = Object.entries(he)
      .filter(([k, v]) => !/[֐-׿]/.test(v) && !['app.title', 'lang.switchTo'].includes(k))
      .map(([k]) => k);
    expect(untranslated).toEqual(['legs.stopCode', 'about.srtm', 'about.otm']);
  });
});

describe('detectLang', () => {
  it('is Hebrew for he, iw and their regions, else English', () => {
    expect(detectLang(['he'])).toBe('he');
    expect(detectLang(['he-IL', 'en'])).toBe('he');
    expect(detectLang(['iw'])).toBe('he');
    expect(detectLang(['en-US', 'he'])).toBe('en');
    expect(detectLang(['fr'])).toBe('en');
    expect(detectLang([])).toBe('en');
    expect(detectLang(undefined)).toBe('en');
  });
});

describe('plurals', () => {
  it('English: one and other', () => {
    setLang('en');
    expect(tp('results.title', 1)).toBe('1 hike');
    expect(tp('results.title', 5)).toBe('5 hikes');
    expect(tp('results.moreOptions', 1)).toBe('+1 more option on this trail');
  });

  it('Hebrew: one, two (where given) and other', () => {
    setLang('he');
    expect(pluralCategory(1)).toBe('one');
    expect(pluralCategory(2)).toBe('two');
    expect(tp('results.title', 1)).toBe('טיול אחד');
    expect(tp('results.title', 2)).toBe('2 טיולים');
    expect(tp('results.moreOptions', 2)).toBe('עוד שתי אפשרויות בשביל הזה');
    expect(tp('results.moreOptions', 7)).toBe('עוד 7 אפשרויות בשביל הזה');
    expect(t('duration.hMin', { h: 2, m: 5 })).toBe('2 ש׳ 5 דק׳');
    setLang('en');
  });
});
