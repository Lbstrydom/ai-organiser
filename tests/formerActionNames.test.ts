/** People who know the plugin type the names it had. Each finds its action, or the one whose window holds it now, and no text still sends them to an old name. */
import { describe, expect, it } from 'vitest';
import former from './fixtures/former-action-names.json';
import { en } from '../src/i18n/en';
import { ACTION_BY_ID, actionName } from '../src/core/actionRegistry';
import { foundAs, prepareActionSearch, searchActions } from '../src/ui/modals/commandPickerViewModel';
import type { WindowModel } from '../src/ui/fullWindow/windowModel';
import { stringLeaves } from '../src/utils/smallHelpers';
import { ALL_OWN, windowOf } from './helpers/windowFixtures';

const names = Object.entries(former as Record<string, string>);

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
        expect(names).toHaveLength(116);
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
    /** Texts that hold the words for another reason. */
    const MEANT_ELSE: readonly string[] = [];

    it('an old name of two words or more is nowhere', () => {
        const texts = stringLeaves(en).filter((s) => !MEANT_ELSE.includes(s));
        const found = gone.flatMap(([, name]) => texts.filter((s) => s.toLowerCase().includes(name.toLowerCase())).map((s) => `${name}  <-  ${s.slice(0, 160)}`));
        expect(found).toEqual([]);
    });
});
