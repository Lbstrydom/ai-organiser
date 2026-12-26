import { describe, it, expect } from 'vitest';
import { FIRST_LINES, findLines, goneLines, matchesQuery, type SearchEntry } from '../src/ui/settings/settingsSearch';
import { sectionTexts } from '../src/ui/settings/sectionTexts';
import { FEATURE_BY_ID, SECTION_FEATURE } from '../src/core/features';
import { en } from '../src/i18n/en';

const { gone, synonyms } = en.settingsSearch;
const entry = (name: string, texts: string[] = [], loose?: string[]): SearchEntry => ({ name, where: 'Somewhere', texts, loose });
const names = (entries: SearchEntry[], query: string) => findLines(entries, query, synonyms).lines.map((e) => e.name);

describe('settings search', () => {
    it('matches every word, case-insensitively', () => {
        expect(matchesQuery(['AI workspaces'], 'workspaces ai')).toBe(true);
        expect(matchesQuery(['AI workspaces'], 'workspace kindle')).toBe(false);
        expect(matchesQuery(['x'], 'constructor')).toBe(false);
    });

    it('a name comes before what only describes it', () => {
        const entries = [entry('Folder', ['Where the voice files go']), entry('Voice')];
        expect(names(entries, 'voice')).toEqual(['Voice', 'Folder']);
        expect(findLines(entries, 'voice')).toMatchObject({ named: true });
        expect(findLines(entries, 'files')).toMatchObject({ named: false });
        expect(names(entries, 'zzz')).toEqual([]);
    });

    it('finds a line by another word for it', () => {
        for (const [word, others] of Object.entries(synonyms)) {
            expect(word).toBe(word.toLowerCase());
            for (const other of others) expect(names([entry(other)], word), word).toEqual([other]);
        }
    });

    it('words scattered over the settings of a feature that is off are no match; one or two letters neither', () => {
        const off = entry('Newsletters', [], ['Script address', 'Home region']);
        expect(names([off], 'home region')).toEqual(['Newsletters']);
        expect(names([off], 'home address')).toEqual([]);
        expect(names([off], 'ho')).toEqual([]);
    });
});

describe('settings search: what is not on the page', () => {
    const off = Object.entries(SECTION_FEATURE).filter(([, feature]) => !FEATURE_BY_ID[feature!].core)
        .map(([id]) => ({ id, ...sectionTexts(en, id) as { title: string; texts: string[] } }));

    it('every section of a feature that can be off is found by its title and by each of its settings', () => {
        expect(off.length).toBeGreaterThan(20);
        const entries = off.map(({ id, title, texts }) => entry(id, [], [title, ...texts]));
        for (const { id, title, texts } of off) {
            expect(title, id).toBeTruthy();
            expect(texts.length, id).toBeGreaterThan(0);
            for (const words of [title, ...texts].filter((w) => w.trim().length > 2)) expect(names(entries, words), words).toContain(id);
        }
    });

    it.each([
        'Azure-first mode', 'Max concurrent requests', 'PDF deployment', 'Gemini model', 'Audit model', 'Flashcard LLM provider', 'Flashcard model', 'Quick peek provider',
        'Quick peek model', 'Reuse YouTube Gemini API key if no dedicated key entered', 'Dynamic filtering', 'Quality scoring', 'Minimum similarity', 'Warn threshold (%)',
        'Enable streaming responses', 'Use main Claude API key', 'Max image dimension', 'Image quality', 'PNG scale', 'Chat with vault', 'Include metadata', 'Chunk size',
        'Chunk overlap', 'Embedding dimension', 'Smart compaction', 'Polish passes', 'Brand toggle default', 'Include model information', 'Connection method',
        'Most folders per pair', 'Most files per pair', 'Time limit per pair (minutes)', 'Characters read per note', 'Words that count as written text', 'Quiet time before a rebuild',
        'Largest file (KB)', 'Settle time (seconds)', 'Longest a run may take (seconds)', 'Maximum document size', 'Maximum document size (multi-source)', 'Default pen colour',
        'Default pen width', 'Interface',
    ])('"%s", a setting that is gone, says what the app does now', (name) => {
        const found = goneLines(gone, name, false);
        expect(found.length).toBeGreaterThan(0);
        for (const { now } of found) expect(now.length).toBeGreaterThan(10);
    });

    it('not beside a setting that has the name today, and not for one or two letters', () => {
        expect(goneLines(gone, 'chunk size', true)).toEqual([]);
        expect(goneLines(gone, 'ch', false)).toEqual([]);
    });

    it('the best name is on top: the same, then the start, then a whole word, then the rest', () => {
        const entries = [entry('Longminutes kept'), entry('Keep the minutes'), entry('Minutes folder'), entry('Minutes')];
        expect(names(entries, 'minutes')).toEqual(['Minutes', 'Minutes folder', 'Keep the minutes', 'Longminutes kept']);
    });

    it('a page or a feature comes before one of its rows, when their names are as close', () => {
        const entries = [{ ...entry('Minutes folder'), row: 'Minutes folder' }, entry('Minutes of meetings')];
        expect(names(entries, 'minutes')).toEqual(['Minutes of meetings', 'Minutes folder']);
    });

    it('shows the ten best first', () => expect(FIRST_LINES).toBe(10));
});
