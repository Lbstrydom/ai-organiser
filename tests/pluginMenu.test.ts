/**
 * The one AI Organiser right-click section: one render per menu instance, beside the item on a computer and on its own on a phone,
 * the flat fallback without a submenu API, and the coordinator owning the three events. What goes into the menu is tested in menuPlan.test.ts.
 */
import { describe, it, expect, vi } from 'vitest';
import { TFile, TFolder } from 'obsidian';
import {
    renderPluginSection, registerPluginMenu, addMenuProvider, menuForTarget, rowsForWindow, fileTarget, filesTarget,
    MENU_SECTION, mobileSection, type MenuContribution, type MenuDeps,
} from '../src/ui/pluginMenu';
import type { MenuRow } from '../src/ui/shortMenu';
import type { MenuPlan } from '../src/ui/menuPlan';
import { en } from '../src/i18n/en';
import { FakeMenu, type FakeItem } from './helpers/fakeMenu';

const shown = vi.hoisted(() => ({ menus: [] as unknown[] }));
vi.mock('obsidian', async (importOriginal) => {
    const { FakeMenu: Fake } = await import('./helpers/fakeMenu');
    return { ...await importOriginal<typeof import('obsidian')>(), Menu: class extends Fake { constructor() { super(); shown.menus.push(this); } } };
});

const c = (id: string): MenuContribution => ({ id, title: id, icon: 'x', run: vi.fn() });
const a = (id: string) => ({ id, title: id, icon: 'x', run: vi.fn() });
const row = (id: string, more: Partial<MenuRow> = {}): MenuRow => ({ kind: 'action', ...a(id), ...more });
const labels = { title: 'AI organiser', mobileTitle: 'AI organiser…', opensNote: 'Opens it', allActions: 'All' };
const titles = (m: FakeMenu) => m.titles();
const EMPTY: MenuPlan = { kind: 'note', next: [], elsewhere: [], offer: null, top: [], more: [], groups: [] };
const drawn = (rows: MenuRow[], name = 'Note') => () => ({ name, rows, tail: [row('More')], failed: vi.fn() });
const last = () => shown.menus[shown.menus.length - 1] as FakeMenu;

describe('renderPluginSection', () => {
    it('computer: one item that opens the menu beside it, the way to the rest last', () => {
        const menu = new FakeMenu();
        renderPluginSection(menu as never, drawn([row('t1'), row('t2')]), labels, false);
        expect(titles(menu)).toEqual(['AI organiser']);
        const root = menu.items[0] as FakeItem;
        expect(root.section).toBe(MENU_SECTION);
        expect(titles(root.sub!)).toEqual(['t1', 't2', '—', 'More']);
    });
    it('says under the rows that the note is opened, only when a row does that', () => {
        const sub = (rows: MenuRow[]) => { const menu = new FakeMenu(); renderPluginSection(menu as never, drawn(rows), labels, false); return (menu.items[0] as FakeItem).sub!; };
        const opening = sub([row('t1', { opens: true }), row('t2')]);
        expect(titles(opening)).toEqual(['t1', 't2', 'Opens it', '—', 'More']);
        expect(opening.item('Opens it')).toMatchObject({ label: true });
        expect(titles(sub([row('t1')]))).not.toContain('Opens it');
    });
    it('with nothing to offer there is still the way to everything, with no stray line', () => {
        const menu = new FakeMenu();
        renderPluginSection(menu as never, drawn([]), labels, false);
        expect(titles((menu.items[0] as FakeItem).sub!)).toEqual(['More']);
    });
    it('phone: one item, and nothing is planned before it is tapped; then the same rows on their own, under the name of the note', () => {
        const menu = new FakeMenu();
        const make = vi.fn(drawn([row('t1')]));
        const before = shown.menus.length;
        renderPluginSection(menu as never, make, labels, true);
        expect(titles(menu)).toEqual(['AI organiser…']);
        expect(make).not.toHaveBeenCalled();
        const tap = { clientX: 5, clientY: 9 };
        (menu.items[0] as FakeItem).click!(tap as never);
        expect(shown.menus).toHaveLength(before + 1);
        expect(titles(last())).toEqual(['Note', 't1', '—', 'More']);
        expect(last().items[0]).toMatchObject({ label: true });
        expect(last().shownAt).toBe(tap);
    });
    it('phone: chosen with a keyboard there is no place of a tap, so it opens in the upper middle', () => {
        vi.stubGlobal('activeWindow', { innerWidth: 300, innerHeight: 600 });
        const menu = new FakeMenu();
        renderPluginSection(menu as never, drawn([row('t1')]), labels, true);
        (menu.items[0] as FakeItem).click!({ key: 'Enter' } as never);
        expect(last().shownAt).toEqual({ x: 150, y: 200 });
        vi.unstubAllGlobals();
    });
    it('mobile: the item stands directly under the label and the quick buttons, whatever menu it is', () => {
        const orders: [string[] | undefined, string, string[] | undefined][] = [
            [['title', 'quick', 'file', 'open'], MENU_SECTION, ['title', 'quick', MENU_SECTION, 'file', 'open']],
            [['title', 'correction', 'open'], MENU_SECTION, ['title', MENU_SECTION, 'correction', 'open']],
            [['action', 'open'], 'open', ['action', 'open']],
            [undefined, 'open', undefined],
        ];
        for (const [sections, section, after] of orders) {
            const given = sections ? [...sections] : undefined;
            const menu = Object.assign(new FakeMenu(), { sections });
            renderPluginSection(menu as never, drawn([]), labels, true);
            expect(menu.items.map((i) => i !== 'separator' && i.section)).toEqual([section]);
            expect(menu.sections).toEqual(after);
            expect(sections).toEqual(given); // Obsidian's own list is not changed
            expect(mobileSection(menu as never)).toBe(section); // and asked again, it stays there once
            expect(menu.sections).toEqual(after);
        }
    });
    it('desktop: the order of the menu is left alone', () => {
        const menu = Object.assign(new FakeMenu(), { sections: ['title', 'open'] });
        renderPluginSection(menu as never, drawn([row('a')]), labels, false);
        expect(menu.sections).toEqual(['title', 'open']);
    });
    it('renders once per menu instance, however many events reach it', () => {
        const menu = new FakeMenu();
        renderPluginSection(menu as never, drawn([row('a')]), labels, false);
        renderPluginSection(menu as never, drawn([row('a')]), labels, false);
        expect(titles(menu)).toEqual(['AI organiser']);
    });
    it('without a submenu API: the same rows, flat in one section under its name', () => {
        const menu = new FakeMenu(false);
        const rows = [row('a'), row('b')];
        renderPluginSection(menu as never, drawn(rows), labels, false);
        expect(titles(menu)).toEqual(['AI organiser', 'a', 'b', 'More']);
        expect(menu.items.every((i) => i !== 'separator' && i.section === MENU_SECTION)).toBe(true);
        menu.item('a').click!();
        expect(rows[0].run).toHaveBeenCalled();
    });
});

/** What the plugin gives besides the plan. */
const rest = (over: Partial<MenuDeps> = {}): Omit<MenuDeps, 'planFor'> => ({
    openScoped: vi.fn(), openTarget: () => null, labels: () => labels, onError: vi.fn(), nameOf: () => 'Note', openOffer: vi.fn(), stale: vi.fn(),
    shortInput: (openAll) => ({ touch: false, text: { onComputer: 'PC: {action}', nextStep: 'Next: {action}', turnOn: '{action} on', setUp: '{action} set', more: en.pluginMenu.more, allActions: 'All', waiting: '{count}' }, stars: [], waiting: null, openAll, tellComputer: vi.fn() }),
    ...over,
});

describe('the coordinator owns the three menu events', () => {
    function setup() {
        const handlers: Record<string, (...a: unknown[]) => void> = {};
        const plugin = {
            registerEvent: () => {},
            app: { workspace: { on: (name: string, fn: (...a: unknown[]) => void) => { handlers[name] = fn; return {}; } } },
        };
        const deps: MenuDeps = {
            ...rest(),
            planFor: vi.fn((_t, cs: readonly MenuContribution[]) => ({ ...EMPTY, more: ['m1', 'm2', 'm3', 'm4'].map(a), top: [...new Map(cs.map((x) => [x.id, x])).values()] })),
        };
        return { handlers, plugin, deps };
    }
    const file = (path: string, extension: string) => Object.assign(new TFile(), { path, extension, name: path });

    it('registers exactly file-menu, files-menu and editor-menu', () => {
        const { handlers, plugin, deps } = setup();
        registerPluginMenu(plugin as never, deps);
        expect(Object.keys(handlers).sort()).toEqual(['editor-menu', 'file-menu', 'files-menu']);
    });

    it('three providers contributing to the same menu yield ONE root, and a broken provider is reported', () => {
        const { handlers, plugin, deps } = setup();
        addMenuProvider(plugin, () => [c('p1')]);
        addMenuProvider(plugin, () => [c('p2'), c('p1')]);
        addMenuProvider(plugin, () => { throw new Error('a broken provider'); });
        registerPluginMenu(plugin as never, deps);
        const menu = new FakeMenu();
        handlers['file-menu'](menu, file('a.md', 'md'));
        expect(titles(menu)).toEqual(['AI organiser']);
        const sub = (menu.items[0] as FakeItem).sub!;
        expect(titles(sub)).toEqual(['p1', 'p2', '—', en.pluginMenu.more.note]);
        expect(deps.onError).toHaveBeenCalled();
    });

    it('a failing item is reported, not lost (sync throw and rejected promise)', async () => {
        const { handlers, plugin, deps } = setup();
        addMenuProvider(plugin, () => [
            { id: 'boom', title: 'boom', icon: 'x', run: () => { throw new Error('sync'); } },
            { id: 'later', title: 'later', icon: 'x', run: () => Promise.reject(new Error('async')) },
        ]);
        registerPluginMenu(plugin as never, deps);
        const menu = new FakeMenu();
        handlers['file-menu'](menu, file('a.md', 'md'));
        const sub = (menu.items[0] as FakeItem).sub!;
        (sub.items[0] as FakeItem).click!();
        (sub.items[1] as FakeItem).click!();
        await new Promise((r) => setTimeout(r, 0));
        expect(deps.onError).toHaveBeenCalledTimes(2);
    });

    it('the last row passes the frozen target and every item, not only the capped ones', () => {
        const { handlers, plugin, deps } = setup();
        registerPluginMenu(plugin as never, deps);
        const menu = new FakeMenu();
        const f = file('Team sync.m4a', 'm4a');
        handlers['file-menu'](menu, f);
        const sub = (menu.items[0] as FakeItem).sub!;
        (sub.items[sub.items.length - 1] as FakeItem).click!();
        const [target, items] = (deps.openScoped as ReturnType<typeof vi.fn>).mock.calls[0];
        expect(target).toEqual({ kind: 'file', file: f });
        expect((items as MenuContribution[]).length).toBe(4);
    });
});

describe('when planning fails', () => {
    it('reports it and shows only the way to all actions, nothing unchecked', () => {
        const handlers: Record<string, (...args: unknown[]) => void> = {};
        const plugin = { registerEvent: () => {}, app: { workspace: { on: (n: string, fn: (...args: unknown[]) => void) => { handlers[n] = fn; return {}; } } } };
        addMenuProvider(plugin, () => [c('a')]);
        const onError = vi.fn();
        registerPluginMenu(plugin as never, {
            ...rest({ onError }),
            planFor: () => { throw new Error('planning'); },
        });
        const menu = new FakeMenu();
        handlers['file-menu'](menu, Object.assign(new TFile(), { path: 'a.md' }));
        expect(titles((menu.items[0] as FakeItem).sub!)).toEqual(['All']);
        expect(onError).toHaveBeenCalledTimes(1);
    });
});

describe('when the menu cannot be made or shown', () => {
    const tapped = (over: Partial<MenuDeps>, mobile: boolean) => {
        const plugin = {};
        const onError = vi.fn(), openScoped = vi.fn();
        const deps: MenuDeps = { ...rest({ onError, openScoped }), planFor: () => ({ ...EMPTY, top: [a('t1')] }), ...over };
        const file = Object.assign(new TFile(), { path: 'a.md' });
        const menu = new FakeMenu();
        renderPluginSection(menu as never, () => menuForTarget(plugin, { kind: 'file', file }, deps), deps.labels(), mobile);
        return { menu, onError, openScoped, file };
    };
    it('made: the error is told and the way to all actions is left', () => {
        const { menu, onError, openScoped, file } = tapped({ nameOf: () => { throw new Error('name'); } }, false);
        const { sub } = menu.items[0] as FakeItem;
        expect(titles(sub!)).toEqual(['All']);
        expect(onError).toHaveBeenCalledTimes(1);
        sub!.item('All').click!();
        expect(openScoped).toHaveBeenCalledWith({ kind: 'file', file }, []);
    });
    it('the rows of the full window: it is told, and the window opens with all actions', () => {
        const onError = vi.fn();
        const deps: MenuDeps = { ...rest({ onError }), planFor: () => EMPTY, shortInput: () => { throw new Error('input'); } };
        const file = Object.assign(new TFile(), { path: 'a.md' });
        expect(rowsForWindow({}, { kind: 'file', file }, deps)).toEqual([]);
        expect(onError).toHaveBeenCalledTimes(1);
    });
    it('shown on a phone: the full window opens for the same thing, with the same rows', () => {
        const { menu, onError, openScoped } = tapped({}, true);
        const spy = vi.spyOn(FakeMenu.prototype, 'showAtMouseEvent').mockImplementation(() => { throw new Error('gone'); });
        (menu.items[0] as FakeItem).click!({ clientX: 1, clientY: 1 });
        spy.mockRestore();
        expect(onError).toHaveBeenCalledTimes(1);
        expect(openScoped).toHaveBeenCalledTimes(1);
        expect((openScoped.mock.calls[0][1] as MenuRow[]).map((r) => r.id)).toEqual(['t1']);
    });
});
describe('targets', () => {
    it('a folder (not the root), a file, and only a real multi-selection', () => {
        const folder = Object.assign(new TFolder(), { path: 'x', isRoot: () => false });
        const root = Object.assign(new TFolder(), { path: '', isRoot: () => true });
        expect(fileTarget(folder as never)?.kind).toBe('folder');
        expect(fileTarget(root as never)).toBeNull();
        expect(fileTarget(Object.assign(new TFile(), { path: 'a.md' }))?.kind).toBe('file');
        expect(filesTarget([Object.assign(new TFile(), { path: 'a.md' })])).toBeNull();
    });
});
