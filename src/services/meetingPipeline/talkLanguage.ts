/**
 * Whether a note is written in another language than its talk (pure). Decided from the talk's own words and the output-language
 * setting, never from how much of the model's answer the talk fails to support: that is what invention looks like too.
 */
import type { TranscriptLine } from './transcriptFile';

/** A script and the language it most often is. Japanese is told apart first, by its kana: it uses Chinese characters too. */
const SCRIPTS: ReadonlyArray<readonly [string, RegExp]> = [
    ['ko', /\p{sc=Hangul}/gu], ['zh', /\p{sc=Han}/gu], ['th', /\p{sc=Thai}/gu],
    ['he', /\p{sc=Hebrew}/gu], ['ar', /\p{sc=Arabic}/gu], ['el', /\p{sc=Greek}/gu], ['hi', /\p{sc=Devanagari}/gu], ['ru', /\p{sc=Cyrillic}/gu],
];

/** Kana no Chinese talk holds this much of */
const KANA = /[\p{sc=Hiragana}\p{sc=Katakana}]/gu;
const KANA_SHARE = 0.05;

/** Other languages written in the script of one named above: a note in one of them cannot be told from the talk's own language */
const SHARE_SCRIPT: Readonly<Record<string, readonly string[]>> = { ru: ['uk', 'bg', 'sr', 'mk', 'be', 'kk', 'ky', 'tg', 'mn'], hi: ['mr', 'ne'], ar: ['fa', 'ur', 'ps', 'sd', 'ug', 'ku'], he: ['yi'] };

/** Small words frequent in speech. A language not listed, and one a list does not tell apart, stays unknown. */
const WORDS: Readonly<Record<string, readonly string[]>> = {
    en: ['the', 'and', 'that', 'is', 'we', 'you', 'of', 'to', 'it', 'have', 'this', 'be', 'with', 'not', 'are'],
    de: ['und', 'die', 'der', 'das', 'ist', 'wir', 'nicht', 'ich', 'zu', 'ein', 'mit', 'auch', 'für', 'aber', 'den'],
    fr: ['et', 'le', 'la', 'les', 'est', 'nous', 'pas', 'je', 'une', 'pour', 'que', 'des', 'avec', 'mais', 'dans'],
    es: ['y', 'el', 'los', 'es', 'que', 'por', 'una', 'para', 'con', 'pero', 'las', 'del', 'muy', 'como', 'esto'],
    it: ['e', 'il', 'che', 'è', 'non', 'per', 'una', 'con', 'sono', 'gli', 'della', 'anche', 'questo', 'abbiamo', 'più'],
    pt: ['e', 'o', 'que', 'não', 'para', 'uma', 'com', 'os', 'isso', 'nós', 'mais', 'são', 'você', 'também', 'do'],
    nl: ['en', 'de', 'het', 'een', 'dat', 'we', 'niet', 'ik', 'van', 'is', 'maar', 'ook', 'voor', 'zijn', 'wij'],
    sv: ['och', 'att', 'det', 'är', 'vi', 'inte', 'jag', 'som', 'för', 'med', 'men', 'en', 'på', 'har', 'ska'],
    da: ['og', 'at', 'det', 'er', 'vi', 'ikke', 'jeg', 'som', 'for', 'med', 'men', 'af', 'på', 'har', 'skal'],
    no: ['og', 'å', 'det', 'er', 'vi', 'ikke', 'jeg', 'som', 'for', 'med', 'men', 'av', 'på', 'har', 'skal'],
    fi: ['ja', 'että', 'on', 'se', 'me', 'ei', 'minä', 'mutta', 'niin', 'joka', 'ole', 'kun', 'myös', 'tämä', 'sitten'],
    pl: ['i', 'że', 'to', 'jest', 'nie', 'my', 'się', 'na', 'do', 'ale', 'jak', 'tak', 'czy', 'dla', 'będzie'],
};

/** The least share of the talk's words that must be a language's small words, and how far it must lead the next */
const LEAST_SHARE = 0.12;
const LEAD = 1.25;

export function languageOfTalk(lines: readonly TranscriptLine[]): string | null {
    const text = lines.map((l) => l.text).join(' ').toLowerCase();
    const letters = text.match(/\p{L}/gu)?.length ?? 0;
    if (letters > 0 && (text.match(KANA)?.length ?? 0) > letters * KANA_SHARE) return 'ja';
    for (const [code, script] of SCRIPTS) if (letters > 0 && (text.match(script)?.length ?? 0) > letters * 0.3) return code;
    const words = text.match(/[\p{L}']+/gu) ?? [];
    if (words.length === 0) return null;
    const count = new Map<string, number>();
    for (const w of words) count.set(w, (count.get(w) ?? 0) + 1);
    const [best, next] = Object.entries(WORDS)
        .map(([code, small]) => ({ code, share: small.reduce((n, w) => n + (count.get(w) ?? 0), 0) / words.length }))
        .sort((a, b) => b.share - a.share);
    return best.share >= LEAST_SHARE && best.share >= next.share * LEAD ? best.code : null;
}

/** `setting`: the output-language setting; none chosen means the notes are written in English. Unknown talk: not a translation. */
export function isTranslated(lines: readonly TranscriptLine[], setting: string): boolean {
    const note = !setting || setting === 'auto' ? 'en' : setting.split('-')[0];
    const talk = languageOfTalk(lines);
    return talk !== null && talk !== note && !(SHARE_SCRIPT[talk]?.includes(note) ?? false);
}
