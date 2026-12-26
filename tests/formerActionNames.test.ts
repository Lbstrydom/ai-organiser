/** People who know the plugin type the names it had. Each finds its action, or the one whose window holds it now, and no text still sends them to an old name. */
import { describe, expect, it } from 'vitest';
import former from './fixtures/former-action-names.json';
import { en } from '../src/i18n/en';
import { ACTIONS, ACTION_BY_ID, REPLACED_IDS, actionName } from '../src/core/actionRegistry';
import { foundAs, prepareActionSearch, searchActions } from '../src/ui/modals/commandPickerViewModel';
import type { WindowModel } from '../src/ui/fullWindow/windowModel';
import { stringLeaves } from '../src/utils/smallHelpers';
import { ALL_OWN, windowOf } from './helpers/windowFixtures';

/** An id that was replaced is looked for as the one that does its work now. */
const names = Object.entries(former as Record<string, string>).map(([id, name]) => [REPLACED_IDS[id] ?? id, name] as const);

function lost(m: WindowModel): unknown[] {
    const search = prepareActionSearch(m);
    return names.filter(([id]) => m.listed(id)).flatMap(([id, name]) => {
        const { parts } = searchActions(search, name, null, () => true);
        const now = foundAs(m, id);
        const first = [parts.ready, parts.off, parts.settings].map((p) => p.slice(0, 3).map((r) => r.command.id));
        return first.some((ids) => ids.includes(now)) ? [] : [[name, now, first]];
    });
}

describe('the names of before', () => {
    it('are all of them, and every action is still there', () => {
        expect(names).toHaveLength(115);
        expect(names.filter(([id]) => !ACTION_BY_ID.has(id))).toEqual([]);
    });
    it('find their action among the first three', () => {
        expect(lost(windowOf({ settings: ALL_OWN }))).toEqual([]);
    });
    it.each([
        ['nothing is held: the settings of their own are off', windowOf()],
        ['the inbox and the meetings are off', windowOf({ settings: ALL_OWN, isEnabled: (f) => f !== 'capture-inbox' && f !== 'plaud-import' })],
        ['on a phone', windowOf({ settings: ALL_OWN, isMobile: true })],
        ['everything is off', windowOf({ settings: ALL_OWN, isEnabled: () => false })],
    ])('also when %s', (_when, m) => expect(lost(m)).toEqual([]));
});

describe('no text sends a person to a name that is gone', () => {
    const now = new Set(Object.values(en.commands).map((n) => n.toLowerCase()));
    const gone = names.filter(([id, name]) => name.toLowerCase() !== actionName(en, id).toLowerCase() && name.split(' ').length > 1 && !now.has(name.toLowerCase()));
    /** Ordinary words for a thing, also after the action got another name */
    const ORDINARY = ['Newsletter audio', 'Fetch newsletters', 'Set up Google Tasks'];

    it('an old name of two words or more is nowhere', () => {
        // The settings search holds the old names on purpose
        const texts = stringLeaves({ ...en, settingsSearch: null });
        const found = gone.filter(([, name]) => !ORDINARY.includes(name)).flatMap(([, name]) => texts.filter((s) => s.toLowerCase().includes(name.toLowerCase())).map((s) => `${name}  <-  ${s.slice(0, 160)}`));
        expect(found).toEqual([]);
    });

    it('a set-up action is called after its feature', () => {
        const pairs = ACTIONS.filter((a) => en.commands[a.labelKey].startsWith('Set up: ')).map((a) => [a.id, en.commands[a.labelKey], `Set up: ${en.features[a.feature].label}`]);
        expect(pairs).toHaveLength(9);
        for (const [id, name, expected] of pairs) expect(name, id).toBe(expected);
    });
});
