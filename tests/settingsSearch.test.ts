import { describe, it, expect } from 'vitest';
import { matchesQuery, planAside, planSearch, type SearchableSection } from '../src/ui/settings/settingsSearch';
import { sectionTexts } from '../src/ui/settings/sectionTexts';
import { FEATURE_BY_ID, SECTION_FEATURE } from '../src/core/features';
import { en } from '../src/i18n/en';

const sections: SearchableSection[] = [
    { id: 'ai-provider', texts: ['AI provider', 'API key'], children: [] },
    { id: 'integrations', texts: ['Integrations'], children: [
        { id: 'sub-ai-workspaces', texts: ['AI workspaces', 'Folders AI apps may see'] },
        { id: 'sub-google-tasks', texts: ['Google Tasks export', 'Your lists'] },
    ] },
];

describe('settings search', () => {
    it('matches every word, case-insensitively', () => {
        expect(matchesQuery(['AI workspaces'], 'workspaces ai')).toBe(true);
        expect(matchesQuery(['AI workspaces'], 'workspace kindle')).toBe(false);
        expect(matchesQuery(['x'], '   ')).toBe(true);
    });
    it('finds AI workspaces settings inside Integrations, opening only that sub-section', () => {
        const plan = planSearch(sections, 'workspaces');
        expect([...plan.visible]).toEqual(['integrations']);
        expect(plan.open.has('sub-ai-workspaces')).toBe(true);
        expect(plan.open.has('sub-google-tasks')).toBe(false);
    });
    it('no match: nothing visible (the tab then says so)', () => {
        expect(planSearch(sections, 'zzz').visible.size).toBe(0);
    });
});

describe('settings search: where it goes', () => {
    const many: SearchableSection[] = [
        { id: 'capture', texts: ['Capture inbox', 'Folders'], children: [
            { id: 'sub-web', texts: ['Web reader', 'Import a list of links'] },
            { id: 'sub-voice', texts: ['Voice notes', 'Recordings from Plaud are transcribed'] },
        ] },
        { id: 'integrations', texts: ['Integrations'], children: [
            { id: 'sub-kindle', texts: ['Kindle', 'Import highlights'] },
            { id: 'sub-plaud', texts: ['Import Plaud meetings', 'Command line tool'] },
        ] },
    ];
    it('leaves out sections where the words are only scattered, and picks the sub-section named by them', () => {
        const plan = planSearch(many, 'import plaud');
        expect([...plan.visible]).toEqual(['integrations']);
        expect(plan.best).toBe('sub-plaud');
        expect([...plan.hidden]).toEqual(['sub-kindle']);
    });
    it('keeps scattered matches when nothing holds the words in one place', () => {
        const plan = planSearch(many, 'highlights command');
        expect([...plan.visible]).toEqual(['integrations']);
        expect(plan.hidden.size).toBe(0);
        expect(plan.best).toBeNull();
    });
    it('opens the sub-sections that hold the scattered words', () => {
        expect([...planSearch(many, 'highlights command').open]).toEqual(['integrations', 'sub-kindle', 'sub-plaud']);
    });
    it('hides nothing when the section title matches, and prefers a sub-section as best', () => {
        const nested: SearchableSection[] = [
            { id: 'tasks', texts: ['Tasks'], children: [] },
            { id: 'more', texts: ['Tasks and more'], children: [{ id: 'sub-tasks', texts: ['Google Tasks'] }, { id: 'sub-other', texts: ['Other'] }] },
        ];
        const plan = planSearch(nested, 'tasks');
        expect(plan.best).toBe('sub-tasks');
        expect(plan.hidden.size).toBe(0);
    });
});

describe('settings search: what is not on the page', () => {
    const { gone } = en.settingsSearch;
    const off = Object.entries(SECTION_FEATURE).filter(([, feature]) => !FEATURE_BY_ID[feature!].core)
        .map(([id]) => ({ id, ...sectionTexts(en, id) as { title: string; texts: string[] } }));

    it('every section of a feature that can be off is found by its title and by each of its settings', () => {
        expect(off.length).toBeGreaterThan(20);
        for (const { id, title, texts } of off) {
            expect(title, id).toBeTruthy();
            expect(texts.length, id).toBeGreaterThan(0);
            for (const words of [title, ...texts]) expect(planAside(off, gone, words, false).off.map((o) => o.id), words).toContain(id);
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
        const found = planAside([], gone, name, false).gone;
        expect(found.length).toBeGreaterThan(0);
        for (const { now } of found) expect(now.length).toBeGreaterThan(10);
    });

    it('a setting on the page with these words in its name comes first: then only a section named by them is offered beside it', () => {
        const sections = [{ title: 'Newsletter', texts: ['Folder Where they go'] }, { title: 'Folder boards', texts: [] }];
        expect(planAside(sections, [{ was: 'Folder of old' }], 'folder', true)).toEqual({ off: [sections[1]], gone: [] });
        expect(planAside(sections, [{ was: 'Folder of old' }], 'folder', false)).toEqual({ off: sections, gone: [{ was: 'Folder of old' }] });
    });

    it('one or two letters are not a search yet', () => {
        expect(planAside(off, gone, 'ai', false)).toEqual({ off: [], gone: [] });
    });
});
