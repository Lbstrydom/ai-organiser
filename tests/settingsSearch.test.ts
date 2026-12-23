import { describe, it, expect } from 'vitest';
import { matchesQuery, planSearch, type SearchableSection } from '../src/ui/settings/settingsSearch';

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
