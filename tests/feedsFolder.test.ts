/** The Feeds folder: one resolver, four helpers that fall back exactly to today's paths, managed folders and the output-conflict check. Names are invented. */
import { describe, it, expect, beforeEach } from 'vitest';
import {
    DEFAULT_SETTINGS, OUTPUT_ROOT_SETTING_KEYS, feedsConfiguredPaths, feedsState, getAudioNarrationFullPath, getKindleOutputFullPath, getNewsletterOutputFullPath,
    getPluginManagedFolders, getWebReaderOutputFullPath, migrateOldSettings, resolveOutputPath, type AIOrganiserSettings,
} from '../src/core/settings';
import { enforceOutputDisjointness, outputConflicts, unregisterProtectedFolders } from '../src/commands/protectedFolderCommands';
import { en } from '../src/i18n/en';

const base = (over: Partial<AIOrganiserSettings> = {}): AIOrganiserSettings => ({ ...structuredClone(DEFAULT_SETTINGS), ...over });
const helpers = (s: AIOrganiserSettings) => [getNewsletterOutputFullPath(s), getAudioNarrationFullPath(s), getKindleOutputFullPath(s), getWebReaderOutputFullPath(s)];
const legacy = (s: AIOrganiserSettings) => [
    resolveOutputPath(s, s.newsletterOutputFolder, 'Newsletter Inbox'), resolveOutputPath(s, s.audioNarrationOutputFolder, 'Narrations'),
    resolveOutputPath(s, s.kindleOutputFolder, 'Kindle'), resolveOutputPath(s, s.webReaderOutputFolder, 'Web Reader'),
];

describe('off path: byte-identical', () => {
    it('with no Feeds folder the four helpers are the pinned output-root paths, and the managed list is unchanged', () => {
        const s = base({ outputRootFolder: 'Output' });
        expect(helpers(s)).toEqual(['Output/Newsletter Inbox', 'Output/Narrations', 'Output/Kindle', 'Output/Web Reader']);
        expect(helpers(s)).toEqual(legacy(s));
        expect(feedsState(s)).toEqual({ off: true });
        expect(feedsConfiguredPaths(s)).toEqual([]);
        expect(getPluginManagedFolders(base())).toEqual([DEFAULT_SETTINGS.pluginFolder]);
    });
    it('a blank or non-text persisted value is off', () => {
        for (const feedsFolder of ['', '   ', undefined as unknown as string, 42 as unknown as string]) {
            const s = base({ outputRootFolder: 'Output', feedsFolder });
            expect(feedsState(s), String(feedsFolder)).toEqual({ off: true });
            expect(helpers(s)).toEqual(legacy(s));
        }
    });
    it('the default and a migrated vault have the setting off', () => {
        expect(DEFAULT_SETTINGS.feedsFolder).toBe('');
        expect(DEFAULT_SETTINGS.laterFolder).toBe('');
        expect(DEFAULT_SETTINGS.laterDeviceId).toBe('');
        const m = migrateOldSettings({ feedsFolder: 7, laterFolder: null, laterDeviceId: {} }) as unknown as AIOrganiserSettings;
        expect([m.feedsFolder, m.laterFolder, m.laterDeviceId]).toEqual(['', '', '']);
        const kept = migrateOldSettings({ feedsFolder: '7 Streams', laterFolder: 'Later', laterDeviceId: 'aaaa1111-2222' }) as unknown as AIOrganiserSettings;
        expect([kept.feedsFolder, kept.laterFolder, kept.laterDeviceId]).toEqual(['7 Streams', 'Later', 'aaaa1111-2222']);
    });
});

describe('a Feeds folder in use', () => {
    it('the four helpers resolve under it, keeping each folder\'s own name', () => {
        const s = base({ outputRootFolder: 'Output', feedsFolder: '7 Streams/' });
        expect(feedsState(s)).toEqual({ ok: true, root: '7 Streams' });
        expect(helpers(s)).toEqual(['7 Streams/Newsletter Inbox', '7 Streams/Narrations', '7 Streams/Kindle', '7 Streams/Web Reader']);
        expect(feedsConfiguredPaths(s)).toEqual(['7 Streams', ...helpers(s)]);
    });
    it('keeps a renamed folder and drops a legacy output-root prefix', () => {
        const s = base({ outputRootFolder: 'Output', feedsFolder: 'Streams', kindleOutputFolder: 'Books', newsletterOutputFolder: 'Output/Digest' });
        expect(helpers(s)).toEqual(['Streams/Digest', 'Streams/Narrations', 'Streams/Books', 'Streams/Web Reader']);
    });
    it('managed folders include the four paths in both branches', () => {
        const same = base({ feedsFolder: 'Streams' });
        expect(getPluginManagedFolders(same)).toEqual(expect.arrayContaining(['Streams/Newsletter Inbox', 'Streams/Narrations', 'Streams/Kindle', 'Streams/Web Reader']));
        const split = base({ outputRootFolder: 'Output', feedsFolder: 'Streams' });
        const list = getPluginManagedFolders(split);
        expect(list).toEqual(expect.arrayContaining(helpers(split)));
        expect(list).not.toContain('Output/Kindle');
    });
    it('feedsFolder is an output-root setting, so a save rolls it back like the others', () => {
        expect(OUTPUT_ROOT_SETTING_KEYS).toContain('feedsFolder');
    });
});

describe('an invalid Feeds folder falls back to today\'s paths and says so', () => {
    const cases: Array<[string, Partial<AIOrganiserSettings>]> = [
        ['inside an inbox folder', { feedsFolder: '0 Inbox/Feeds', sweepInboxFolders: ['0 Inbox'] }],
        ['equal to an inbox folder', { feedsFolder: '0 Inbox', sweepInboxFolders: ['0 Inbox'] }],
        ['containing an inbox folder', { feedsFolder: 'Work', sweepInboxFolders: ['Work/Inbox'] }],
        ['inside a protected folder', { feedsFolder: 'Vault Private/Feeds', protectedFolders: ['Vault Private'] }],
        ['containing a protected folder', { feedsFolder: 'Vault', protectedFolders: ['Vault/Private'] }],
        ['a destination inside a protected folder', { feedsFolder: 'Streams', protectedFolders: ['Streams/Kindle'] }],
        ['inside the Later folder', { feedsFolder: 'Later/Feeds', laterFolder: 'Later' }],
        ['equal to the Later folder', { feedsFolder: 'Later', laterFolder: 'Later' }],
        ['a path outside the vault', { feedsFolder: 'C:/Streams' }],
        ['an inbox folder that is the vault root', { feedsFolder: 'Streams', sweepInboxFolders: [''] }],
    ];
    for (const [name, over] of cases) {
        it(name, () => {
            const s = base({ outputRootFolder: 'Output', ...over });
            expect(feedsState(s)).toEqual({ ok: false, code: 'feeds-folder-invalid' });
            expect(helpers(s)).toEqual(legacy(s));
            expect(helpers(s)).toEqual(['Output/Newsletter Inbox', 'Output/Narrations', 'Output/Kindle', 'Output/Web Reader']);
            expect(getPluginManagedFolders(s)).not.toContain(`${(s.feedsFolder).replace(/\/$/, '')}/Kindle`);
        });
    }
});

describe('a feed folder that leaves the Feeds root', () => {
    it('is invalid, the helpers keep today\'s paths, and the conflict check sees where it really points', () => {
        for (const over of [{ newsletterOutputFolder: '../0 Inbox/Newsletters' }, { kindleOutputFolder: 'D:/Books' }, { webReaderOutputFolder: 'a/../../x' }]) {
            const s = base({ outputRootFolder: 'Output', feedsFolder: 'Streams', ...over });
            expect(feedsState(s), JSON.stringify(over)).toEqual({ ok: false, code: 'feeds-folder-invalid' });
            expect(helpers(s)).toEqual(legacy(s));
        }
        const s = base({ outputRootFolder: 'Output', feedsFolder: 'Streams', newsletterOutputFolder: '../0 Inbox/Newsletters', protectedFolders: ['0 Inbox'] });
        expect(feedsConfiguredPaths(s)).toContain('0 Inbox/Newsletters');
    });
});

describe('the output-conflict check', () => {
    beforeEach(() => { unregisterProtectedFolders(); });
    const plugin = (s: AIOrganiserSettings) => ({ settings: s, t: en, settingTab: { display: () => undefined }, saveSettings: async () => undefined }) as never;

    it('always includes a configured Feeds folder and its destinations, valid or not', () => {
        const s = base({ outputRootFolder: 'Output', feedsFolder: 'Streams', protectedFolders: ['Streams/Kindle'] });
        expect(feedsState(s)).toEqual({ ok: false, code: 'feeds-folder-invalid' });
        const hit = outputConflicts(plugin(s), s.protectedFolders);
        expect(hit.map((c) => c.path)).toEqual(expect.arrayContaining(['Streams']));
        expect(hit.every((c) => c.protectedFolder === 'Streams/Kindle')).toBe(true);
    });
    it('is empty for a harmless Feeds folder, and for none', () => {
        const s = base({ outputRootFolder: 'Output', feedsFolder: 'Streams', protectedFolders: ['Courses'] });
        expect(outputConflicts(plugin(s), s.protectedFolders)).toEqual([]);
        expect(outputConflicts(plugin(base({ protectedFolders: ['Courses'] })), ['Courses'])).toEqual([]);
    });
    it('a save that puts the Feeds folder inside a protected folder is rolled back', () => {
        const s = base({ outputRootFolder: 'Output', protectedFolders: ['Courses/Live'] });
        const p = plugin(s) as { settings: AIOrganiserSettings };
        enforceOutputDisjointness(p as never);
        p.settings.feedsFolder = 'Courses/Live/Feeds';
        expect(enforceOutputDisjointness(p as never)).toBe(true);
        expect(p.settings.feedsFolder).toBe('');
    });
});
