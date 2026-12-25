import { describe, expect, it } from 'vitest';
import { en } from '../src/i18n/en';
import { FEATURE_REGISTRY, type FeatureId } from '../src/core/features';
import { DEFAULT_SETTINGS, type AIOrganiserSettings } from '../src/core/settings';
import { SETUP_SPECS } from '../src/core/setupState';
import { featureGuide, guideStatus, GUIDE_ITEMS, GUIDE_STEPS, type GuideEntry, type GuideItemId } from '../src/services/guide/featureGuide';
import type { AiFacts } from '../src/services/aiJobs';

const nobody: AiFacts = {
    cloud: 'openai', ownServerIsMain: false, mainReady: false, companyKeys: new Set(), ownKeys: new Map(),
    ownServerForSearch: false, builtInAllowed: false, strictSound: false, chosen: {}, azure: null,
};
const geminiOnly: AiFacts = { ...nobody, cloud: 'gemini', mainReady: true, companyKeys: new Set(['gemini']) };
const settingsWith = (over: Partial<AIOrganiserSettings> = {}): AIOrganiserSettings => ({ ...structuredClone(DEFAULT_SETTINGS), ...over });
const guide = (settings = settingsWith(), facts: AiFacts | null = geminiOnly): Map<GuideItemId, GuideEntry> =>
    new Map(featureGuide(en, { settings, facts }).map((e) => [e.id, e]));
const status = (entry: GuideEntry | undefined): string => guideStatus(en, entry!);
const flags = (over: Partial<Record<FeatureId, boolean>>): AIOrganiserSettings => settingsWith({ featureFlags: over });

describe('the list', () => {
    it('explains every feature a person can switch on', () => {
        const entries = guide();
        for (const f of FEATURE_REGISTRY.filter((x) => x.id !== 'provider')) {
            const entry = entries.get(f.id as GuideItemId);
            expect(entry, f.id).toBeDefined();
            expect(entry!.name.length, f.id).toBeGreaterThan(0);
            expect(entry!.sentence.length, f.id).toBeGreaterThan(0);
        }
        expect(Object.keys(GUIDE_ITEMS)).toHaveLength(entries.size);
    });

    it('names every set-up that the plugin describes', () => {
        const named = new Set<string | undefined>(Object.values(GUIDE_ITEMS).map((i) => ('setupId' in i ? i.setupId : undefined)));
        for (const id of Object.keys(SETUP_SPECS).filter((x) => x !== 'protected-folders')) expect(named.has(id), id).toBe(true);
    });

    it('takes each name from its own key, so a rename reaches the list', () => {
        const renamed = structuredClone(en);
        renamed.features.kindle.label = 'New name';
        renamed.features['capture-inbox'].label = 'Other name';
        const entries = new Map(featureGuide(renamed, { settings: settingsWith(), facts: null }).map((e) => [e.id, e]));
        expect(entries.get('kindle')!.name).toBe('New name');
        expect(guideStatus(renamed, entries.get('note-filing')!)).toContain('Other name');
    });

    it('lists by step', () => {
        const steps = featureGuide(en, { settings: settingsWith(), facts: null }).map((e) => GUIDE_STEPS.indexOf(e.step));
        expect(steps).toEqual([...steps].sort((a, b) => a - b));
    });
});

describe('what each still needs', () => {
    it('on and complete says only On', () => {
        expect(status(guide().get('summarize'))).toBe('On.');
    });

    it('a feature that is off is to be switched on', () => {
        expect(status(guide().get('web-reader'))).toBe('Off.');
    });

    it('a job nobody can do names who could', () => {
        const entry = guide(settingsWith(), nobody).get('youtube')!;
        expect(status(entry)).toBe('On. Needs an AI: set up your AI first.');
        expect(entry.needs[0]).toMatchObject({ kind: 'ai', job: 'text' });
    });

    it('with the main AI there, only the special job is missing', () => {
        const claude: AiFacts = { ...nobody, cloud: 'claude', mainReady: true, companyKeys: new Set(['claude']) };
        expect(guide(settingsWith(), claude).get('youtube')!.needs).toEqual([{ kind: 'ai', job: 'youtube', text: 'Needs a key from Gemini (Google)' }]);
    });

    it('claims nothing about an AI it could not look up', () => {
        expect(status(guide(settingsWith(), null).get('youtube'))).toBe('On.');
    });

    it('PDF is on while summaries or translate are', () => {
        expect(guide(flags({ summarize: false, translate: true })).get('pdf')!.on).toBe(true);
        expect(guide(flags({ summarize: false, translate: false })).get('pdf')!.on).toBe(false);
        expect(guide(flags({ summarize: false })).get('youtube')!.on).toBe(false);
    });

    it('a set-up step is said until it is done', () => {
        const on = { 'inbox-sweep': true, 'google-tasks-export': true, newsletter: true, 'claude-import': true, 'ai-workspaces': true, 'agent-index': true, 'vault-upkeep': true, 'cloud-inventory': true, 'capture-inbox': true } as const;
        for (const id of Object.keys(on) as (keyof typeof on)[]) {
            expect(guide(flags(on)).get(id)!.needs.some((n) => n.kind === 'setup'), id).toBe(true);
        }
        expect(guide(flags(on)).get('newsletter')!.needs).toContainEqual({ kind: 'setup', step: 'newsletter', text: en.settingsPages.needs.newsletter.short });
        const done = settingsWith({ featureFlags: on, newsletterScriptUrl: 'https://example.com/s', claudeImportSourceFolder: 'G:/x' });
        expect(status(guide(done).get('newsletter'))).toBe('On.');
        expect(status(guide(done).get('claude-import'))).toBe('On. Computer only.');
    });

    it('the capture inbox is not ready without its keep-out decision', () => {
        const base = { featureFlags: { 'capture-inbox': true }, sweepInboxFolders: ['Inbox'], featureSetupCompletedAt: { 'capture-inbox': '2026-01-01' } };
        expect(guide(settingsWith(base)).get('capture-inbox')!.needs.some((n) => n.kind === 'setup')).toBe(true);
        expect(status(guide(settingsWith({ ...base, sweepNothingToExclude: true })).get('capture-inbox'))).toBe('On.');
    });

    it('says which step is left, by its own name: a folder that is gone, a keep-out list, a set-up that was not finished', () => {
        const done = { featureFlags: { 'capture-inbox': true, 'agent-index': true }, sweepInboxFolders: ['Inbox'], featureSetupCompletedAt: { 'capture-inbox': '2026-01-01' } };
        const said = (over: Partial<AIOrganiserSettings>, folders: string[], id: GuideItemId): string | undefined =>
            featureGuide(en, { settings: settingsWith({ ...done, ...over }), facts: null, existingFolders: new Set(folders) }).find((e) => e.id === id)!.needs[0]?.text;
        expect(said({ sweepExcludedFolders: ['Gone'] }, ['inbox'], 'capture-inbox')).toBe(en.setup.reasons['missing-folder']);
        expect(said({}, ['inbox'], 'capture-inbox')).toBe(en.guidance['capture-keepout-required'].message);
        expect(said({}, ['inbox'], 'agent-index')).toBe(en.setup.reasons.incomplete);
        expect(said({ sweepNothingToExclude: true }, ['inbox'], 'capture-inbox')).toBeUndefined();
    });

    it('the two inbox switches need an inbox first', () => {
        expect(status(guide().get('note-filing'))).toBe(`Off. First turn on ${en.features['capture-inbox'].label}, ${en.features['inbox-sweep'].label} or ${en.features['plaud-import'].label}. ${en.settingsPages.needs['inbox-folders'].short}.`);
        const fed = settingsWith({ featureFlags: { 'plaud-import': true }, noteFiling: true, weeklyRhythm: true, sweepInboxFolders: ['Inbox'] });
        expect(status(guide(fed).get('note-filing'))).toBe('On.');
        expect(status(guide(fed).get('weekly-rhythm'))).toBe('On.');
    });

    it('says what works only on a computer', () => {
        const entries = guide();
        for (const id of ['plaud-import', 'claude-import', 'onedrive-link', 'cloud-offload'] as const) expect(entries.get(id)!.computerOnly, id).toBe(true);
        for (const id of ['summarize', 'sketch', 'chat', 'youtube'] as const) expect(entries.get(id)!.computerOnly, id).toBe(false);
    });
});
