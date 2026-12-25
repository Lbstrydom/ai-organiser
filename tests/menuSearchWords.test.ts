/** What people type and what they should find: everyday words, old names, and the names in the menus. */
import { describe, expect, it } from 'vitest';
import words from './fixtures/menu-search-words.json';
import { en } from '../src/i18n/en';
import { ACTIONS, actionListed, type OwnSettings } from '../src/core/actionRegistry';
import { menuNamesOf } from '../src/core/menuNames';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { isFeatureEnabled } from '../src/services/featureService';
import type { FeatureId } from '../src/core/features';
import type { PickerContextItem } from '../src/ui/fullWindow/windowModel';
import { ALL_OWN, about, windowOf } from './helpers/windowFixtures';
import { SEARCH_PARTS, foundAs, prepareActionSearch, searchActions } from '../src/ui/modals/commandPickerViewModel';
import { findSettings } from '../src/ui/modals/settingsResults';
import { noop } from './helpers/testUtils';

/** The rows of the short menu for each kind of note, by the names they have there */
const ROWS: Record<string, readonly string[]> = {
    note: ['enhance-note', 'smart-summarize', 'chat-with-ai', 'find-related', 'make-google-task', 'smart-translate'],
    meeting: ['name-meeting-speakers', 'review-meeting-actions', 'update-meeting-note', 'add-to-meeting', 'share-meeting', 'make-google-task', 'chat-with-ai'],
};
const everything = ALL_OWN;
const row = (id: string): PickerContextItem => ({ id, title: menuNamesOf(en, id)[0] ?? en.commands[ACTIONS.find((a) => a.id === id)!.labelKey], icon: 'x', run: noop });

function finder(open: string, isEnabled: (f: FeatureId) => boolean, settings: OwnSettings): (typed: string) => Record<string, string[]> {
    const items = ROWS[open].filter((id) => { const a = ACTIONS.find((x) => x.id === id)!; return isEnabled(a.feature) && actionListed(a, settings); }).map(row);
    const search = prepareActionSearch(windowOf({ isEnabled, settings, context: about(items) }));
    return (typed) => {
        const { parts } = searchActions(search, typed, null, (c) => !c.otherKind);
        return Object.fromEntries(SEARCH_PARTS.map((p) => [p, parts[p].map((i) => i.command.id.replace(/^context:/, ''))]));
    };
}
/** With everything on, the row that stands for this action */
const rowOf = (id: string): string => foundAs(windowOf({ settings: everything }), id);
const all = { note: finder('note', () => true, everything), meeting: finder('meeting', () => true, everything) };
const fresh = { note: finder('note', (f) => isFeatureEnabled(DEFAULT_SETTINGS, f), DEFAULT_SETTINGS), meeting: finder('meeting', (f) => isFeatureEnabled(DEFAULT_SETTINGS, f), DEFAULT_SETTINGS) };
const asked = words.filter((w): w is { typed: string; action: string; open: 'note' | 'meeting' } => w.action !== null);

describe('everyday words', () => {
    it('are 46, 44 of them for an action', () => {
        expect([words.length, asked.length]).toEqual([46, 44]);
    });

    it.each(words.filter((w) => w.action === null).map((w) => w.typed))('"%s" finds settings', (typed) => {
        const actions = all.note(typed).settings;
        expect(actions.length + findSettings(en, typed, () => true, false, new Set()).rows.length).toBeGreaterThan(0);
    });

    it('an action for another kind of note says so, one that finds its own notes does not', () => {
        expect(all.note('update this meeting note').notReady).toContain('update-meeting-note');
        expect(all.note('name the speakers').ready).toContain('name-meeting-speakers');
    });

    it('news is the newsletter, not something new', () => {
        const found = Object.values(all.note('news')).flat();
        expect(found[0]).toMatch(/^newsletter/);
        expect(found).not.toContain('new-meeting-note');
    });

    it('with everything on: the right action first, at least 42 times, and always in the first three', () => {
        const misses = asked.map((w) => ({ ...w, place: all[w.open](w.typed).ready.indexOf(w.action) + 1, top: all[w.open](w.typed).ready.slice(0, 4) })).filter((w) => w.place !== 1);
        expect(misses.filter((m) => m.place === 0 || m.place > 3)).toEqual([]);
        expect(misses.length, JSON.stringify(misses)).toBeLessThanOrEqual(asked.length - 42);
    });

    it('for a newcomer: first of what works, or first of what can be turned on, at least 38 times', () => {
        const misses = asked.map((w) => { const f = fresh[w.open](w.typed); return { ...w, ready: f.ready.slice(0, 3), off: f.off.slice(0, 3) }; }).filter((w) => w.ready[0] !== w.action && w.off[0] !== w.action);
        expect(misses.length, JSON.stringify(misses)).toBeLessThanOrEqual(asked.length - 38);
    });
});

describe('every name finds its action', () => {
    const listed = ACTIONS.filter((a) => actionListed(a, everything));
    const cases = listed.flatMap((a) => [...new Set([en.commands[a.labelKey], ...(a.synonymKeys ?? []).map((k) => en.commands[k]), ...menuNamesOf(en, a.id)])].map((name) => [name, a.id, a.kind] as const));

    it('in the first three rows of its part', () => {
        const lost = cases.flatMap(([name, id, kind]) => {
            const { ready, notReady, settings } = all.note(name);
            const place = Math.max(...(kind === 'daily' ? [ready, notReady] : [settings]).map((part) => part.indexOf(rowOf(id))));
            return place >= 0 && place < 3 ? [] : [[name, id, place + 1]];
        });
        expect(lost).toEqual([]);
    });

    it.each([['regenerate-meeting-summary', 'update-meeting-note'], ['add-meeting-documents', 'add-to-meeting'], ['add-call-transcript', 'add-to-meeting']])('the old name of %s finds %s', (old, now) => {
        const { ready } = all.meeting(en.commands[ACTIONS.find((a) => a.id === old)!.labelKey]);
        expect(ready.slice(0, 3)).toContain(now);
    });

    it('and every everyday word finds it somewhere', () => {
        const lost = listed.flatMap((a) => (a.synonyms ?? []).filter((w) => !Object.values(all.note(w)).flat().includes(rowOf(a.id))).map((w) => [w, a.id]));
        expect(lost).toEqual([]);
    });
});
