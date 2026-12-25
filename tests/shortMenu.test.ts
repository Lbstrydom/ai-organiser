/** The rows of the short menu (src/ui/shortMenu.ts), and that nothing got lost: what is not a row is behind the last one. */
import { describe, it, expect, vi } from 'vitest';
import { shortMenu, windowRows, type ShortMenuInput } from '../src/ui/shortMenu';
import type { MenuPlan } from '../src/ui/menuPlan';
import { ACTIONS } from '../src/core/actionRegistry';
import { NAMED_IDS, rowNameKey } from '../src/core/menuNames';
import { MENU_FACTS } from '../src/core/menuGroups';
import { buildCommandCategories, type PickerCommand } from '../src/ui/modals/CommandPickerModal';
import { en } from '../src/i18n/en';

const a = (id: string) => ({ id, title: id, icon: 'x', run: vi.fn() });
const plan = (over: Partial<MenuPlan> = {}): MenuPlan => ({ kind: 'note', next: [], elsewhere: [], offer: null, top: [], more: [], groups: [], ...over });
const m = en.pluginMenu;
const input = (over: Partial<ShortMenuInput> = {}): ShortMenuInput => ({
    touch: false, stars: [], waiting: null, openAll: vi.fn(), tellComputer: vi.fn(), openOffer: vi.fn(),
    text: { onComputer: m.onComputer, turnOn: m.turnOnRow, setUp: m.setUpRow, more: m.more, allActions: m.allActions, waiting: m.waiting }, ...over,
});
const titles = (xs: readonly { title: string }[]) => xs.map((x) => x.title);

describe('shortMenu', () => {
    it('what waits on the computer, then what is missing, then the rows', () => {
        const made = shortMenu(plan({ elsewhere: [{ id: 's', title: 'Name the speakers' }], offer: { id: 'o', title: 'Read the text in it', missing: 'off' }, top: [a('t1')], next: ['t1'] }), input());
        expect(titles(made.rows)).toEqual(['On your computer: name the speakers', 'Read the text in it: turn on…', 't1']);
        expect(made.rows.map((r) => r.kind)).toEqual(['computer', 'offer', 'next']);
    });
    it('two stars at most, in the person\'s order, each once, only what fits and is no row', () => {
        const made = shortMenu(plan({ top: [a('t')], more: [a('m1'), a('m2'), a('m3')] }), input({ stars: ['t', 'm3', 'unknown', 'm3', 'm1', 'm2'] }));
        expect(titles(made.tail)).toEqual(['m3', 'm1', m.more.note]);
    });
    it('the last row says what it leads to: more for this thing, or all actions when the stars were all there was', () => {
        expect(titles(shortMenu(plan(), input()).tail)).toEqual([m.allActions]);
        expect(titles(shortMenu(plan({ more: [a('m')] }), input({ stars: ['m'] })).tail)).toEqual(['m', m.allActions]);
        expect(titles(shortMenu(plan({ kind: 'meeting', more: [a('m')] }), input()).tail)).toEqual([m.more.meeting]);
        const i = input();
        void shortMenu(plan(), i).tail[0].run();
        expect(i.openAll).toHaveBeenCalledTimes(1);
    });
    it('what waits in all notes: on touch only, and only while something waits', () => {
        const waiting = { count: 5, open: vi.fn() };
        expect(titles(shortMenu(plan(), input({ touch: true, waiting })).tail)).toEqual([m.allActions, "What's waiting, in all notes (5)"]);
        expect(titles(shortMenu(plan(), input({ waiting })).tail)).toEqual([m.allActions]);
        expect(titles(shortMenu(plan(), input({ touch: true, waiting: { ...waiting, count: 0 } })).tail)).toEqual([m.allActions]);
    });
    it('the full window lists the same rows, then all the rest', () => {
        const p = plan({ top: [a('t')], more: [a('m1'), a('m2')], elsewhere: [{ id: 's', title: 'S' }] });
        const rows = shortMenu(p, input()).rows;
        const all = windowRows(p, input({ stars: ['m1'] }));
        expect(titles(all)).toEqual([...titles(rows), 'm1', 'm2']);
    });
});

describe('nothing is removed', () => {
    it('every action is in the full window under its own name, whatever the menu calls it', () => {
        const settings = { meetingDocuments: true, meetingAddTranscript: true, meetingNoteChanges: true, meetingReadWhole: true } as never;
        const flat = (cs: readonly PickerCommand[]): PickerCommand[] => cs.flatMap((c) => [c, ...flat(c.subCommands ?? [])]);
        const listed = new Set(buildCommandCategories(en, vi.fn(), [], { settings }).flatMap((c) => flat(c.commands)).map((c) => c.id.replace(/^ai-organiser:/, '')));
        const missing = ACTIONS.filter((d) => !d.shownWhen || d.shownWhen(settings)).map((d) => d.id).filter((id) => !listed.has(id));
        expect(missing).toEqual([]);
    });
    it('every name in the menu belongs to a registry action or a feature\'s own item, and is used', () => {
        const own = new Set(['ask-ai-selection', 'translate-selection', ...ACTIONS.map((d) => d.id)]);
        expect(NAMED_IDS.filter((id) => !own.has(id))).toEqual([]);
        const used = new Set(NAMED_IDS.flatMap((id) => [new Set<never>(), ...MENU_FACTS.map((f) => new Set([f]))].flatMap((facts) =>
            [{ marked: false, several: false }, { marked: true, several: false }, { marked: false, several: true }].map((on) => rowNameKey(id, facts, on)))));
        expect(Object.keys(m.rows).filter((key) => !used.has(key as never))).toEqual([]);
    });
});
