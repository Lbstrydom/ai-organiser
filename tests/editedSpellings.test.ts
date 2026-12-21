/** Spellings corrected by hand in a meeting note: found in code, and only what the person typed. */
import { describe, expect, it } from 'vitest';
import { editedSpellings, writtenTexts } from '../src/services/meetingPipeline/editedSpellings';

const WROTE = ['We met with Kelvaro about the engines.', 'The team will ask Kelvero for a new date and check with Zürich.', 'Decision: the plan stays.'];
const HEARD = 'we met with Kelvaro about the engines. Kelvero will send a date. Zurik has the engines.';
const NOTE = (body: string): string => `---\naio-meeting-id: x\ntitle: Kelvaro review\n---\n${body}`;

describe('editedSpellings', () => {
    it('finds each wrong spelling of one word, with how often the new one is in the note', () => {
        const note = NOTE('We met with Kalvero about the engines.\n- The team will ask Kalvero for a new date and check with Zürich.\n- Decision: the plan stays.');
        expect(editedSpellings(WROTE, HEARD, note)).toEqual([{ from: 'Kelvaro', to: 'Kalvero', count: 2 }, { from: 'Kelvero', to: 'Kalvero', count: 2 }]);
    });
    it('a note nobody corrected gives nothing, also where the app spelled a word better than the transcript', () => {
        expect(editedSpellings(WROTE, HEARD, NOTE(WROTE.join('\n')))).toEqual([]);
    });
    it('a word still in the note was not corrected; a word the transcript has was not typed by the person', () => {
        expect(editedSpellings(WROTE, HEARD, NOTE('We met with Kalvero and Kelvaro about it. Ask Kelvero.'))).toEqual([]);
        expect(editedSpellings(['We met Smit today.'], 'we met Smith today', NOTE('We met Smith today.'))).toEqual([]);
    });
    it('reworded text, another form of a word, and a word only at the start of a sentence are not spellings', () => {
        expect(editedSpellings(['The delay is long.'], '', NOTE('The slip is long.'))).toEqual([]);
        expect(editedSpellings(['Next we Decide on it.'], '', NOTE('Next we Decision on it.'))).toEqual([]);
        expect(editedSpellings(['We met Kelvaro.'], '', NOTE('Kalvero was there.'))).toEqual([]);
    });
    it('the properties are not the note, and one old word corrected two ways is left out', () => {
        expect(editedSpellings(['We met Kelvaro.'], '', '---\ntitle: We met Kalvero\n---\nWe met them.')).toEqual([]);
        expect(editedSpellings(['We met Kelvaro.'], '', NOTE('We met Kalvero and later Kelvaru.'))).toEqual([]);
    });
    it('twelve corrections are offered; thirteen is a rewritten note and offers nothing', () => {
        const OLD = ['Abernathy', 'Bellingham', 'Castellano', 'Dorchester', 'Eriksson', 'Fairweather', 'Galbraith', 'Hollister', 'Iverson', 'Jefferies', 'Kowalski', 'Lindqvist', 'Montague'];
        const NEW = OLD.map((w) => w.slice(0, -2) + 'zz');
        const wrote = [`We met ${OLD.join(' and ')} today.`];
        const fix = (n: number): string => NOTE(`We met ${OLD.map((w, i) => (i < n ? NEW[i] : w)).join(' and ')} today.`);
        expect(editedSpellings(wrote, '', fix(12)).map((p) => p.from).sort()).toEqual(OLD.slice(0, 12).sort());
        expect(editedSpellings(wrote, '', fix(13))).toEqual([]);
    });
    it('the first word of a table cell starts a sentence', () => {
        expect(editedSpellings(['| Owner | Status |', '| Kelvaro | Open |'], '', NOTE('| Holder | State |\n| Kalvero | Open |'))).toEqual([]);
    });
    it('code spans of any number of backticks are not text', () => {
        for (const code of ['`Kalvero`', '``We met Kalvero``', '```a `Kalvero` b```']) expect(editedSpellings(['We met Kelvaro.'], '', NOTE(`We met them, see ${code} here.`)), code).toEqual([]);
        expect(editedSpellings(['We met Kelvaro.'], '', NOTE('We met `x` and Kalvero.'))).toHaveLength(1);
    });
    it('a link counts by what it shows, and an address is not text', () => {
        expect(editedSpellings(['We met Kelvaro and Kelvero.'], '', NOTE('We met [[Kelvaro]] and Kalvero.'))).toEqual([{ from: 'Kelvero', to: 'Kalvero', count: 1 }]);
        expect(editedSpellings(['We met Kelvaro.'], '', NOTE('We met [[Partners/Kalvero|Kalvero]].'))).toEqual([{ from: 'Kelvaro', to: 'Kalvero', count: 1 }]);
        expect(editedSpellings(['We met Kelvaro.'], '', NOTE('We met them, see [details](https://Kalvero.example) and [[Kalvero report|the report]].'))).toEqual([]);
        expect(editedSpellings(['We met Kelvaro.'], '', NOTE('We met [Kalvero](https://example.com) today.'))).toEqual([{ from: 'Kelvaro', to: 'Kalvero', count: 1 }]);
        expect(editedSpellings(['We met Kelvaro.'], '', NOTE('We met them.\n\`\`\`\nAsk Kalvero\n\`\`\`'))).toEqual([]);
    });
    it('reads every text of the content it was written from', () => {
        expect(writtenTexts({ kind: 'meeting', glance: { keyFacts: [{ text: 'a', at: '1' }] }, actions: [{ text: 'b', owner: 'c' }] })).toEqual(['meeting', 'a', '1', 'b', 'c']);
    });
});
