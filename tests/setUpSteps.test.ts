/** The steps of "Set up" in "More you can do". */
import { describe, expect, it } from 'vitest';
import { en } from '../src/i18n/en';
import { ACTION_BY_ID } from '../src/core/actionRegistry';
import type { FeatureId } from '../src/core/features';
import { DEFAULT_SETTINGS, type AIOrganiserSettings } from '../src/core/settings';
import { featureGuide, GUIDE_ITEMS, type GuideItemId } from '../src/services/guide/featureGuide';
import { FIRST_ACTION, isGuideItem, setUpSteps, type SetUpList } from '../src/services/guide/setUpSteps';
import { fitsNotes, LOOK_AT } from '../src/services/guide/fitsNotes';
import { hasSetUp } from '../src/ui/modals/SetUpStepsModal';
import type { AiFacts } from '../src/services/aiJobs';

const nobody: AiFacts = {
    cloud: 'openai', ownServerIsMain: false, mainReady: false, companyKeys: new Set(), ownKeys: new Map(),
    ownServerForSearch: false, builtInAllowed: false, strictSound: false, chosen: {}, azure: null,
};
const claude: AiFacts = { ...nobody, cloud: 'claude', mainReady: true, companyKeys: new Set(['claude']) };
const gemini: AiFacts = { ...nobody, cloud: 'gemini', mainReady: true, companyKeys: new Set(['gemini']) };
const flags = (featureFlags: Partial<Record<FeatureId, boolean>>, over: Partial<AIOrganiserSettings> = {}): AIOrganiserSettings => ({ ...structuredClone(DEFAULT_SETTINGS), featureFlags, ...over });
const list = (id: GuideItemId, settings: AIOrganiserSettings, facts: AiFacts | null = gemini): SetUpList => setUpSteps(en, { settings, facts }, id);
const open = (l: SetUpList) => l.steps.filter((s) => !s.done).map((s) => (s.job ? `${s.kind}:${s.job}` : s.kind));
const ids = Object.keys(GUIDE_ITEMS) as GuideItemId[];

describe('the steps', () => {
    it('YouTube from an empty plugin: the main AI, then the key that reads videos, then ready', () => {
        const settings = flags({});
        expect(open(list('youtube', settings, nobody))).toEqual(['ai:text']);
        expect(open(list('youtube', settings, claude))).toEqual(['ai:youtube']);
        expect(list('youtube', settings, gemini).ready).toBe(true);
    });
    it('is never ready while the guide still says a need, for each thing, on or off, with and without an AI', () => {
        for (const on of [true, false]) for (const facts of [nobody, claude, gemini]) {
            const settings = flags(Object.fromEntries(ids.map((id) => [id, on])));
            for (const e of featureGuide(en, { settings, facts })) {
                const l = list(e.id, settings, facts);
                expect(open(l).length, `${e.id} ${on}`).toBe(e.needs.length);
                expect(l.ready, e.id).toBe(e.needs.length === 0);
            }
        }
    });
    it('says when nobody knows what the AI can do, and is not ready then', () => {
        const l = list('summarize', flags({}), null);
        expect(l.ready).toBe(false);
        expect(open(l)).toEqual(['look-up']);
        expect(list('sketch', flags({ sketch: true }), null).ready).toBe(true);
    });
    it('turning on comes before the set-up, and an inbox before both', () => {
        expect(open(list('newsletter', flags({ newsletter: false })))).toEqual(['switch-on', 'setup']);
        expect(open(list('note-filing', flags({})))).toEqual(['first', 'switch-on', 'setup']);
        const fed = flags({ 'plaud-import': true }, { noteFiling: true });
        expect(open(list('note-filing', fed))).toEqual(['setup']);
        expect(list('note-filing', { ...fed, sweepInboxFolders: ['Inbox'] }).ready).toBe(true);
        expect(list('weekly-rhythm', { ...fed, weeklyRhythm: true }).ready).toBe(true);
    });
    it('every step has a name and a text, and every set-up step has a window', () => {
        for (const id of ids) {
            const { steps } = list(id, flags({}), nobody);
            for (const s of steps) { expect(s.name, id).not.toMatch(/^$|[{}]/); expect(s.text, id).not.toMatch(/^$|[{}]/); }
            expect(steps.some((s) => s.kind === 'setup'), id).toBe(hasSetUp(id));
        }
    });
    it('ends with an action that exists', () => {
        for (const id of ids) { const a = FIRST_ACTION[id]; if (a) expect(ACTION_BY_ID.has(a), a).toBe(true); }
        expect(isGuideItem('youtube')).toBe(true);
        for (const x of ['toString', 'constructor', 'provider', '']) expect(isGuideItem(x), x).toBe(false);
    });
});

describe('what fits the notes', () => {
    const file = (path: string, props?: Record<string, unknown>) => ({ path, extension: path.split('.').at(-1)!, props });
    const look = (files: ReturnType<typeof file>[]) => [...fitsNotes(files, (f) => f.props, () => 0)].sort();
    it('knows by the ending and by the addresses in the properties', () => {
        expect(look([file('a.PDF'), file('b.m4a'), file('c.jpg'), file('d.zip'), file('e.md')])).toEqual(['digitisation', 'minutes', 'pdf']);
        expect(look([file('a.md', { source: 'https://youtu.be/dQw4w9WgXcQ' })])).toEqual(['youtube']);
        expect(look([file('a.md', { links: ['x', 'https://example.com/a'], n: 3, none: null })])).toEqual(['web-reader']);
    });
    it('many notes fit the search', () => {
        expect(look(Array.from({ length: 499 }, (_, i) => file(`${i}.md`)))).toEqual([]);
        expect(look(Array.from({ length: 500 }, (_, i) => file(`${i}.md`)))).toEqual(['semantic-search']);
    });
    it('looks at so many files and no more, and has no order when it takes too long', () => {
        expect(look([...Array.from({ length: LOOK_AT }, (_, i) => file(`${i}.zip`)), file('a.pdf')])).toEqual([]);
        let t = 0;
        expect([...fitsNotes([file('a.pdf'), ...Array.from({ length: 300 }, (_, i) => file(`${i}.zip`))], () => undefined, () => (t += 60))]).toEqual([]);
    });
});
