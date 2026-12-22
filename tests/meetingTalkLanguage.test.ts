/** The language of a talk, worked out in code, so that a translated note is told from an invented one. Invented. */
import { describe, expect, it } from 'vitest';
import { isTranslated, languageOfTalk } from '../src/services/meetingPipeline/talkLanguage';

const talk = (...texts: string[]) => texts.map((text, i) => ({ at: i * 30, speaker: 'Speaker 1', text }));
const ENGLISH = talk('We will plant the hedge in spring because the wall keeps flooding the path.', 'That is fine with me, but who is paying for it?');
const GERMAN = talk('Wir pflanzen die Hecke im Frühling, weil die Mauer den Weg immer wieder überflutet.', 'Das ist für mich in Ordnung, aber wer bezahlt das?');
const SWEDISH = talk('Vi planterar häcken i vår för att muren alltid översvämmar gången.', 'Det är bra för mig, men vem ska betala för det?');

describe('the language of a talk', () => {
    it('is told from its small words, or from its script', () => {
        expect([languageOfTalk(ENGLISH), languageOfTalk(GERMAN), languageOfTalk(SWEDISH)]).toEqual(['en', 'de', 'sv']);
        expect(languageOfTalk(talk('春天种树篱，谁来付水费？'))).toBe('zh');
    });
    it('is unknown where the words do not say', () => {
        expect(languageOfTalk(talk('Okay. Hmm. 450.'))).toBeNull();
    });
    it('does not take a script several languages share as proof of one of them', () => {
        expect(languageOfTalk(talk('本日の会議資料、事業計画、予算変更事項、担当者一覧を確認。'))).toBe('ja');
        const ukrainian = talk('Ми обговорили наступні кроки.');
        expect([isTranslated(ukrainian, 'uk'), isTranslated(ukrainian, 'en')]).toEqual([false, true]);
    });
    it('a note is a translation only where both are known and differ; no setting is English', () => {
        expect(isTranslated(ENGLISH, 'de')).toBe(true);
        expect(isTranslated(GERMAN, '')).toBe(true);
        expect(isTranslated(ENGLISH, 'auto')).toBe(false);
        expect(isTranslated(GERMAN, 'de')).toBe(false);
        expect(isTranslated(talk('Hmm.'), 'de')).toBe(false);
    });
});

describe('the rules of the levels calls for what long meetings lose', () => {
    it('are in the heads, which are the same on every call', async () => {
        const { CHECK_HEAD } = await import('../src/services/prompts/meetingCheckPrompts');
        const { LEVELS_HEAD } = await import('../src/services/prompts/meetingLevelsPrompts');
        expect(CHECK_HEAD).toContain('Read how each matter ended');
        expect(CHECK_HEAD).toContain('an offer with a condition that others took up');
        expect(LEVELS_HEAD).toContain('Every date, figure, change and announcement');
    });
});
