/**
 * The one AI Organiser right-click section: one render per menu instance, the cascading desktop
 * menu, the mobile single item, the flat fallback without a submenu API, the ribbon variant, and
 * the coordinator owning the three events. What goes into the menu is tested in menuPlan.test.ts.
 */
import { describe, it, expect, vi } from 'vitest';
import { TFile, TFolder } from 'obsidian';
import {
    planRows, renderPluginSection, renderRibbonMenu, registerPluginMenu, showRibbonMenu, addMenuProvider, fileTarget, filesTarget,
    MENU_SECTION, mobileSection, type MenuContribution, type MenuDeps,
} from '../src/ui/pluginMenu';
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
const labels = { title: 'AI organiser', mobileTitle: 'AI organiser…', searchAll: 'Search all', opensNote: 'Opens it', groups: en.pluginMenu.groups };
const titles = (m: FakeMenu) => m.titles();
const plan = (top: string[], groups: MenuPlan['groups'] = []): MenuPlan => ({ top: top.map(a), more: [], groups });
const twoGroups: MenuPlan['groups'] = [
    { id: 'meetings', icon: 'mic', onItem: [a('on-1')], anywhere: [a('any-1'), a('any-2')] },
    { id: 'find', icon: 'search', onItem: [], anywhere: [a('any-3')] },
];

describe('planRows (the full window)', () => {
    it('lists the rows of the menu first, in their order, then what else is bound to the thing', () => {
        expect(planRows({ ...plan(['t2', 't1'], twoGroups), more: [a('m1')] }).map((x) => x.id)).toEqual(['t2', 't1', 'm1']);
    });
});

describe('renderPluginSection', () => {
    it('desktop: one root that cascades: the items, the groups as submenus, the search last', () => {
        const menu = new FakeMenu();
        const onSearch = vi.fn();
        renderPluginSection(menu as never, () => plan(['t1', 't2'], twoGroups), labels, onSearch, false);
        expect(titles(menu)).toEqual(['AI organiser']);
        const root = menu.items[0] as FakeItem;
        expect(root.section).toBe(MENU_SECTION);
        expect(titles(root.sub!)).toEqual(['t1', 't2', '—', 'Meetings and audio', 'Find and chat', '—', 'Search all']);
        expect(titles(root.sub!.item('Meetings and audio').sub!)).toEqual(['on-1', '—', 'any-1', 'any-2']);
        expect(titles(root.sub!.item('Find and chat').sub!)).toEqual(['any-3']);
        root.sub!.item('Search all').click!();
        expect(onSearch).toHaveBeenCalled();
    });
    it('says under the rows that the note is opened, only when a row does that', () => {
        const root = (rows: object[]) => { const menu = new FakeMenu(); renderPluginSection(menu as never, () => ({ top: rows, more: [], groups: twoGroups }) as never, labels, vi.fn(), false); return (menu.items[0] as FakeItem).sub!; };
        const sub = root([{ ...a('t1'), opens: true }, a('t2')]);
        expect(titles(sub).slice(0, 4)).toEqual(['t1', 't2', 'Opens it', '—']);
        expect(sub.item('Opens it')).toMatchObject({ label: true });
        expect(titles(root([a('t1')]))).not.toContain('Opens it');
        // A group says it for its own rows
        const menu = new FakeMenu();
        renderPluginSection(menu as never, () => ({ top: [a('t1')], more: [], groups: [{ id: 'find', icon: 'x', onItem: [{ ...a('on'), opens: true }], anywhere: [a('any')] }] }) as never, labels, vi.fn(), false);
        const all = (menu.items[0] as FakeItem).sub!;
        expect(titles(all)).not.toContain('Opens it');
        expect(titles(all.item('Find and chat').sub!)).toEqual(['on', 'Opens it', '—', 'any']);
    });
    it('desktop with nothing to offer still shows the search, with no stray separator', () => {
        const menu = new FakeMenu();
        renderPluginSection(menu as never, () => plan([]), labels, vi.fn(), false);
        expect(titles((menu.items[0] as FakeItem).sub!)).toEqual(['Search all']);
    });
    it('mobile: exactly one "AI organiser…" item that opens the scoped picker, and nothing is planned', () => {
        const menu = new FakeMenu();
        const onSearch = vi.fn();
        const makePlan = vi.fn(() => plan(['a']));
        renderPluginSection(menu as never, makePlan, labels, onSearch, true);
        expect(titles(menu)).toEqual(['AI organiser…']);
        (menu.items[0] as FakeItem).click!();
        expect(onSearch).toHaveBeenCalled();
        expect(makePlan).not.toHaveBeenCalled();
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
            renderPluginSection(menu as never, () => plan([]), labels, vi.fn(), true);
            expect(menu.items.map((i) => i !== 'separator' && i.section)).toEqual([section]);
            expect(menu.sections).toEqual(after);
            expect(sections).toEqual(given); // Obsidian's own list is not changed
            expect(mobileSection(menu as never)).toBe(section); // and asked again, it stays there once
            expect(menu.sections).toEqual(after);
        }
    });
    it('desktop: the order of the menu is left alone', () => {
        const menu = Object.assign(new FakeMenu(), { sections: ['title', 'open'] });
        renderPluginSection(menu as never, () => plan(['a']), labels, vi.fn(), false);
        expect(menu.sections).toEqual(['title', 'open']);
    });
    it('renders once per menu instance, however many events reach it', () => {
        const menu = new FakeMenu();
        renderPluginSection(menu as never, () => plan(['a']), labels, vi.fn(), false);
        renderPluginSection(menu as never, () => plan(['a']), labels, vi.fn(), false);
        expect(titles(menu)).toEqual(['AI organiser']);
    });
    it('without a submenu API: only the top items and the search, flat in one section', () => {
        const menu = new FakeMenu(false);
        const onSearch = vi.fn();
        const p = plan(['a', 'b'], twoGroups);
        renderPluginSection(menu as never, () => p, labels, onSearch, false);
        expect(titles(menu)).toEqual(['a', 'b', 'Search all']);
        expect(menu.items.every((i) => i !== 'separator' && i.section === MENU_SECTION)).toBe(true);
        menu.item('a').click!();
        expect(p.top[0].run).toHaveBeenCalled();
        menu.item('Search all').click!();
        expect(onSearch).toHaveBeenCalled();
    });
    it('without a submenu API and nothing to offer: the search alone', () => {
        const menu = new FakeMenu(false);
        renderPluginSection(menu as never, () => plan([], twoGroups), labels, vi.fn(), false);
        expect(titles(menu)).toEqual(['Search all']);
    });
});

describe('the ribbon', () => {
    const deps = (over: Partial<MenuDeps> = {}): MenuDeps => ({
        openScoped: vi.fn(), openPicker: vi.fn(), openTarget: () => null,
        planFor: () => plan([], twoGroups), labels: () => labels, onError: vi.fn(), ...over,
    });
    const click = () => {
        const icon = { getBoundingClientRect: () => ({ x: 4, y: 90, width: 30 }) };
        return { currentTarget: icon } as unknown as MouseEvent;
    };
    const last = () => shown.menus[shown.menus.length - 1] as FakeMenu;

    it('with nothing open: the search first, then the groups, at the icon', () => {
        const d = deps();
        showRibbonMenu({}, d, click(), false);
        expect(titles(last())).toEqual(['Search all', '—', 'Meetings and audio', 'Find and chat']);
        expect(last().shownAt).toEqual({ x: 4, y: 90, width: 30 });
        last().item('Search all').click!();
        expect(d.openPicker).toHaveBeenCalled();
    });
    it('with a file open: that file is the target and its items come before the groups', () => {
        const file = new TFile();
        const planFor = vi.fn(() => plan(['t1'], twoGroups));
        showRibbonMenu({}, deps({ openTarget: () => ({ kind: 'file', file }), planFor }), click(), false);
        expect(planFor).toHaveBeenCalledWith({ kind: 'file', file }, []);
        expect(titles(last())).toEqual(['Search all', '—', 't1', '—', 'Meetings and audio', 'Find and chat']);
    });
    it('on mobile opens the picker, no menu', () => {
        const before = shown.menus.length;
        const d = deps();
        showRibbonMenu({}, d, click(), true);
        expect(d.openPicker).toHaveBeenCalled();
        expect(shown.menus.length).toBe(before);
    });
    it('without a submenu API: the search and the top items only', () => {
        const menu = new FakeMenu(false);
        renderRibbonMenu(menu as never, plan(['t1'], twoGroups), labels, vi.fn());
        expect(titles(menu)).toEqual(['Search all', '—', 't1']);
    });
});

describe('the coordinator owns the three menu events', () => {
    function setup() {
        const handlers: Record<string, (...a: unknown[]) => void> = {};
        const plugin = {
            registerEvent: () => {},
            app: { workspace: { on: (name: string, fn: (...a: unknown[]) => void) => { handlers[name] = fn; return {}; } } },
        };
        const deps: MenuDeps = { openScoped: vi.fn(), openPicker: vi.fn(), openTarget: () => null, planFor: vi.fn((_t, cs: readonly MenuContribution[]) => ({ more: ['m1', 'm2', 'm3', 'm4'].map(a), top: [...new Map(cs.map((x) => [x.id, x])).values()], groups: [] })), labels: () => labels, onError: vi.fn() };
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
        expect(titles(sub)).toEqual(['p1', 'p2', '—', 'Search all']);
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

    it('the search passes the frozen target and every item, not only the capped ones', () => {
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
    it('reports it and shows only the search, nothing unchecked', () => {
        const handlers: Record<string, (...args: unknown[]) => void> = {};
        const plugin = { registerEvent: () => {}, app: { workspace: { on: (n: string, fn: (...args: unknown[]) => void) => { handlers[n] = fn; return {}; } } } };
        addMenuProvider(plugin, () => [c('a')]);
        const onError = vi.fn();
        registerPluginMenu(plugin as never, {
            openScoped: vi.fn(), openPicker: vi.fn(), openTarget: () => null, labels: () => labels, onError,
            planFor: () => { throw new Error('planning'); },
        });
        const menu = new FakeMenu();
        handlers['file-menu'](menu, Object.assign(new TFile(), { path: 'a.md' }));
        expect(titles((menu.items[0] as FakeItem).sub!)).toEqual(['Search all']);
        expect(onError).toHaveBeenCalledTimes(1);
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
