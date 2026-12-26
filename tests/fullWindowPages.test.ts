/** Which rows stand on which page of the full window. */
import { describe, expect, it, vi } from 'vitest';
import { en } from '../src/i18n/en';
import type { FeatureId } from '../src/core/features';
import { PLACES } from '../src/core/settingsPlaces';
import { ENTRIES, allFormsOf, WITHOUT_ENTRY } from '../src/core/actionEntries';
import { ACTIONS } from '../src/core/actionRegistry';
import { DEFAULT_SETTINGS, type AIOrganiserSettings } from '../src/core/settings';
import { featureGuide, type GuideItemId } from '../src/services/guide/featureGuide';
import { isFeatureEnabled } from '../src/services/featureService';
import { NAV_PAGES, pageRows, placeOfGuide, type PageId, type WindowPart } from '../src/ui/fullWindow/pages';
import { actionChoices, type WindowModel } from '../src/ui/fullWindow/windowModel';
import { ALL_OWN, about, idsOf, namesOf, rowsOf, windowOf } from './helpers/windowFixtures';

const w = en.pluginMenu.window;
const without = (...off: FeatureId[]) => (f: FeatureId): boolean => !off.includes(f);
const placePages = PLACES.map((p) => `place:${p.id}` as const);
/** Every action that is reached by clicking from the places. */
const reached = (m: WindowModel): Set<string> => new Set(placePages.flatMap((p) => rowsOf(p, m)).flatMap((r) => (r.go ? idsOf(r.go, m) : [r.command.id])));

describe('the places', () => {
    it('stand in the order and with the icons of the settings, between the favourites and what can be turned on', () => {
        expect(NAV_PAGES.map((p) => p.page)).toEqual(['note', 'favourites', ...placePages, 'off']);
        expect(NAV_PAGES.slice(2, -1).map((p) => p.icon)).toEqual(PLACES.map((p) => p.icon));
    });
    it('lead to every action that is on, except what the window of another one holds', () => {
        const m = windowOf({ settings: ALL_OWN });
        const held = ENTRIES.flatMap((e) => e.within ?? []);
        expect(ACTIONS.map((a) => a.id).filter((id) => !reached(m).has(id)).sort()).toEqual([...held, ...WITHOUT_ENTRY].sort());
    });
    it('and to what a window holds as soon as that window cannot be used', () => {
        expect(reached(windowOf({ settings: { ...ALL_OWN, meetingNoteChanges: false } }))).toContain('regenerate-meeting-summary');
        // Process my inbox works with either of the two features, so it holds what is on
        expect(reached(windowOf({ settings: ALL_OWN, isEnabled: without('capture-inbox') }))).toContain('process-inbox');
    });
    it('a place with nothing that works still shows what can be turned on, and choosing it runs nothing', () => {
        const execute = vi.fn(), onActivate = vi.fn();
        const m = windowOf({ execute, onActivate, isEnabled: without('newsletter', 'kindle', 'research', 'web-reader', 'audio-narration') });
        const parts = pageRows('place:reading', m);
        expect(parts.map((p) => p.title)).toEqual([w.alsoHere]);
        const names = parts[0].rows.map((r) => r.command.name);
        // One row for each feature: listening to newsletters is the same feature as getting them
        expect(names).toEqual([en.commands.researchWeb, en.commands.webReader, en.commands.newsletterFetch, en.pluginMenu.entries['listen-newsletters'], en.pluginMenu.entries['newsletters-read'], en.commands.kindleSync, en.commands.narrateNote, en.commands.playNarration]);
        for (const r of parts[0].rows) { expect(r.star).toBeUndefined(); void r.command.callback(); }
        expect(execute).not.toHaveBeenCalled();
        expect(onActivate).toHaveBeenCalledWith('kindle-sync');
    });
    it('the set-up of a feature that is off has no row of its own beside the one that turns it on', () => {
        const off = pageRows('place:tasks', windowOf({ isEnabled: without('google-tasks-export') })).find((p) => p.title === w.alsoHere)!;
        expect(off.rows.map((r) => r.command.id)).not.toContain('setup-google-tasks');
    });
});

describe('one row for one job', () => {
    it('with one way that works the row runs it under the name of the job; a side way keeps its full name', () => {
        const m = windowOf({ settings: ALL_OWN, isMobile: true });
        const row = (id: string, page: PageId) => rowsOf(page, m).find((r) => r.command.id === id);
        // The transcript import needs the computer, so there the row still offers both and says so
        expect(rowsOf('entry:make-meeting-note', m).map((r) => r.command.platform)).toEqual([undefined, 'desktop']);
        expect(row('chat-with-ai', 'place:ask')!.command.name).toBe('Ask AI');
        const alone = windowOf({ settings: ALL_OWN, isEnabled: without('minutes') });
        expect(rowsOf('place:meetings', alone).find((r) => r.command.id === 'import-meeting-transcript')!.command.name).toBe(en.commands.importMeetingTranscript);
        const main = windowOf({ settings: ALL_OWN, isEnabled: without('plaud-import') });
        expect(rowsOf('place:meetings', main).find((r) => r.command.id === 'create-meeting-minutes')!.command.name).toBe(en.pluginMenu.entries['make-meeting-note']);
    });
    it('a row with a choice names its ways, has no star, and its page has them all with a star each', () => {
        const m = windowOf();
        const row = rowsOf('place:notes', m).find((r) => r.go === 'entry:tags')!;
        expect([row.command.name, row.command.description, row.star]).toEqual(['Tags', 'Tag notes · Remove tags', undefined]);
        expect(rowsOf('entry:tags', m).map((r) => [r.command.name, r.star])).toEqual([['Tag notes', 'smart-tag'], ['Remove tags', 'clear-tags']]);
    });
    it('a page of choices is never left with one', () => {
        for (const e of ENTRIES) for (const m of [windowOf({ settings: ALL_OWN }), windowOf({ settings: ALL_OWN, isMobile: true })]) {
            const row = rowsOf(`place:${e.place}`, m).find((r) => r.go === `entry:${e.id}`);
            if (row) expect(rowsOf(row.go!, m).length, e.id).toBeGreaterThan(1);
        }
    });
});

describe('this note', () => {
    const run = vi.fn();
    const context = about([
        { id: 'enhance-note', title: 'Improve this note', icon: 'x', run }, { id: 'smart-summarize', title: 'Summarize this note', icon: 'x', run },
        { id: 'export-note', title: 'Export this note', icon: 'x', run, rest: true }, { id: 'protect-folder', title: 'Protect this folder', icon: 'x', run, rest: true }, { id: 'smart-translate', title: 'Translate', icon: 'x', run, rest: true },
    ], { label: 'Garden plan' });
    it('has the rows of the short menu first, then the rest under the names of the places', () => {
        expect(pageRows('note', windowOf({ context })).map((p) => [p.title, p.rows.map((r) => r.command.name)])).toEqual([
            ['For "Garden plan"', ['Improve this note', 'Summarize this note']],
            [en.settingsPages.pages.notes.name, ['Translate']], [en.settingsPages.pages.files.name, ['Protect this folder']], [en.settingsPages.pages.making.name, ['Export this note']],
        ]);
    });
    it('a row runs what the menu runs, and its star belongs to the action', () => {
        const [first] = rowsOf('note', windowOf({ context }));
        void first.command.callback();
        expect(run).toHaveBeenCalledOnce();
        expect(first.star).toBe('enhance-note');
        expect(rowsOf('note', windowOf({ context })).find((r) => r.command.name === 'Protect this folder')!.star).toBeUndefined();
    });
    it('a file with nothing for it says so and shows the favourites', () => {
        const [say, fav] = pageRows('note', windowOf({ context: about([], { kind: 'file', label: 'a.zip' }) }));
        expect([say.title, say.text, fav.title]).toEqual(['For "a.zip"', w.nothingForThis, w.toStartWith]);
    });
});

describe('favourites', () => {
    it('to start with: a meeting note, a recording and a question to all notes, as far as they are on; else Summarize', () => {
        expect(idsOf('favourites', windowOf({ settings: ALL_OWN }))).toEqual(['new-meeting-note', 'record-audio', 'ask-all-notes']);
        expect(idsOf('favourites', windowOf({ isEnabled: without('plaud-import', 'semantic-search') }))).toEqual(['record-audio']);
        expect(pageRows('favourites', windowOf()).map((p) => p.title)).toEqual([w.toStartWith]);
    });
    it('their own: all of them, in their order, with the full name, also one that is off or on the computer; an unknown one is not shown', () => {
        const seven = ['add-to-pending-integration', 'smart-tag', 'gone-in-this-version', 'kindle-sync', 'build-context-canvas', 'enhance-note', 'sweep-inbox', 'narrate-note'];
        const m = windowOf({ settings: { pickerPinnedCommandIds: seven }, isEnabled: without('kindle'), isMobile: true });
        expect(idsOf('favourites', m)).toEqual(seven.filter((id) => id !== 'gone-in-this-version'));
        expect(namesOf('favourites', m)[0]).toBe(en.commands.addToPendingIntegration);
        for (const r of rowsOf('favourites', m)) expect(r.star).toBe(r.command.id);
        expect(rowsOf('favourites', m)[2].command.featureOff).toBe(true);
    });
    it('can be any action that these settings show, by name', () => {
        const choices = actionChoices(en, {});
        expect(choices.map((c) => c.name)).toEqual([...choices.map((c) => c.name)].sort((a, b) => a.localeCompare(b)));
        expect(choices.map((c) => c.id)).not.toContain('update-meeting-note');
        expect(choices.map((c) => c.id)).toContain('ask-all-notes');
    });
});

describe('more you can do', () => {
    const page = (settings: AIOrganiserSettings, fits: GuideItemId[] = []) => () => ({ entries: featureGuide(en, { settings, facts: null }), fits: new Set(fits) });
    const fresh = structuredClone(DEFAULT_SETTINGS);
    const guideIds = (parts: readonly WindowPart[]): string[] => parts.flatMap((p) => p.rows).map((r) => r.command.id).filter((id) => id.startsWith('guide:'));
    it('has each thing that is off or needs something once, by place, and nothing that is complete', () => {
        const parts = pageRows('off', windowOf({ guide: page(fresh) }));
        const open = page(fresh)().entries.filter((e) => !e.on || e.needs.length > 0).map((e) => `guide:${e.id}`);
        expect(open.length).toBeGreaterThan(20);
        expect(guideIds(parts).sort()).toEqual(open.sort());
        const order = PLACES.map((p) => en.settingsPages.pages[p.id].name);
        const titles = parts.slice(1).map((p) => order.indexOf(p.title!));
        expect(titles).toEqual([...titles].sort((x, y) => x - y));
        expect(titles).not.toContain(-1);
    });
    it('every thing of the guide has a place', () => {
        for (const e of page(fresh)().entries) expect(placeOfGuide(e), e.id).toBeDefined();
    });
    it('says what it is, what it needs and what choosing it does, and opens its steps', () => {
        const onSetUp = vi.fn(), execute = vi.fn();
        const [row] = rowsOf('off', windowOf({ guide: page(fresh), onSetUp, execute })).filter((r) => r.command.id === 'guide:newsletter');
        expect(row.command).toMatchObject({ name: en.features.newsletter.label, description: en.features.newsletter.desc, need: `Off. ${en.settingsPages.needs.newsletter.short}.`, does: en.guide.setUp.setUp });
        void row.command.callback();
        expect(onSetUp).toHaveBeenCalledWith('newsletter');
        expect(execute).not.toHaveBeenCalled();
    });
    it('what fits the notes comes first, at most three, and not again below', () => {
        const parts = pageRows('off', windowOf({ guide: page(fresh, ['web-reader', 'digitisation', 'kindle', 'sketch', 'summarize']) }));
        expect(parts[1].title).toBe(en.guide.setUp.fits);
        expect(parts[1].rows).toHaveLength(3);
        // On and complete: it fits, but there is nothing to set up
        expect(guideIds(parts)).not.toContain('guide:summarize');
        expect(new Set(guideIds(parts)).size).toBe(guideIds(parts).length);
    });
    it('on a phone a thing for the computer says so, has no button and is not put first', () => {
        const parts = pageRows('off', windowOf({ guide: page(fresh, ['onedrive-link']), isMobile: true }));
        expect(parts[1].title).not.toBe(en.guide.setUp.fits);
        const { command } = parts.flatMap((p) => p.rows).find((r) => r.command.id === 'guide:onedrive-link')!;
        expect(command.platform).toBe('desktop');
        expect(command.does).toBeUndefined();
    });
    it('starts with the guide note, which runs its own command, also when nothing is left', () => {
        for (const guide of [page(fresh), undefined]) {
            const execute = vi.fn();
            const m = windowOf({ execute, ...(guide ? { guide } : {}) });
            const [first] = rowsOf('off', m);
            expect(first.command.name).toBe(en.commands.openFeatureGuide);
            expect(first.star).toBe('open-feature-guide');
            void first.command.callback();
            expect(execute).toHaveBeenCalledWith('ai-organiser:open-feature-guide');
            if (!guide) expect(pageRows('off', m).slice(1)).toEqual([{ title: null, rows: [], text: w.allOn }]);
        }
    });
    it('the notes are not looked at before the page is shown', () => {
        const guide = vi.fn(page(fresh));
        const m = windowOf({ guide });
        for (const p of ['home', 'note', 'favourites', 'place:notes'] as const) pageRows(p, m);
        expect(guide).not.toHaveBeenCalled();
    });
});

it('the two guided jobs have a page', () => {
    const onJob = vi.fn();
    const [job] = rowsOf('jobs', windowOf({ jobs: [{ id: 'a', title: 'A', desc: 'd', icon: 'x' }], onJob }));
    void job.command.callback();
    expect(onJob).toHaveBeenCalledWith('a');
    expect(job.star).toBeUndefined();
});
