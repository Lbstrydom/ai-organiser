/** The steps of "Set up" in "More you can do". */
import { describe, expect, it } from 'vitest';
import { en } from '../src/i18n/en';
import { ACTION_BY_ID } from '../src/core/actionRegistry';
import type { FeatureId } from '../src/core/features';
import { DEFAULT_SETTINGS, type AIOrganiserSettings } from '../src/core/settings';
import { featureGuide, GUIDE_ITEMS, type GuideItemId } from '../src/services/guide/featureGuide';
import { decides, FIRST_ACTION, isGuideItem, setUpSteps, type SetUpList } from '../src/services/guide/setUpSteps';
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
    it('a chosen folder that is gone is not told as "choose your folders"', () => {
        const settings = flags({ 'capture-inbox': true }, { sweepInboxFolders: ['Inbox'], sweepExcludedFolders: ['Gone'], featureSetupCompletedAt: { 'capture-inbox': '2026-01-01' } });
        const step = setUpSteps(en, { settings, facts: gemini, existingFolders: new Set(['inbox']) }, 'capture-inbox').steps.find((s) => s.kind === 'setup')!;
        expect(step).toMatchObject({ done: false, name: en.guide.setUp.stepSetUp, text: en.setup.reasons['missing-folder'] });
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
    it('a failure decides before all, and only what all did counts as worked', () => {
        const t = (state: 'worked' | 'failed' | 'no-answer' | 'testing') => ({ job: 'text' as const, state, text: state });
        expect(decides([t('worked'), t('failed')])?.state).toBe('failed');
        expect(decides([t('worked'), t('no-answer')])?.state).toBe('no-answer');
        expect(decides([t('worked'), t('worked')])?.state).toBe('worked');
        expect(decides([])).toBeNull();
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
