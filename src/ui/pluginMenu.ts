/**
 * One "AI Organiser" section in every right-click menu (docs/plans/navigation-discoverability.md,
 * decision 6).
 *
 * One owner per menu event: this module registers the only `file-menu`, `files-menu` and
 * `editor-menu` handlers. Feature modules register CONTRIBUTION PROVIDERS instead of menu
 * items, so a feature that is off contributes nothing (its registrar never runs). For each menu
 * the coordinator collects every provider's contributions for the clicked target.
 *
 * Desktop: one "AI Organiser" item that cascades: up to five rows for what was clicked, the
 * subject groups, and "Search all actions…" opening the picker scoped to the target. What is in
 * it is decided in `menuPlan.ts`. Where Obsidian has no submenus, the items for the clicked
 * thing and the search follow flat. The ribbon icon opens the same menu, search first.
 * Mobile: one "AI Organiser…" item opening that picker. Its "For this context" section lists the same rows of the same plan, then
 * what else is bound to the clicked thing (`planRows`), and so does the picker opened by its hotkey or from the ribbon.
 */
import { Menu, MenuItem, Platform, TFile, TFolder, type Editor, type EventRef, type MarkdownFileInfo, type MarkdownView, type TAbstractFile, type Workspace } from 'obsidian';
import type { MenuGroupId } from '../core/menuGroups';
import type { MenuContribution, MenuPlan, PlannedAction, PlannedGroup } from './menuPlan';

export type { MenuContribution } from './menuPlan';

export type MenuTarget =
    /** `link`: the click was on a link to the file or on the picture itself (inside a note), not on the file in a list. */
    | { readonly kind: 'file'; readonly file: TFile; readonly link?: true }
    | { readonly kind: 'folder'; readonly folder: TFolder }
    | { readonly kind: 'files'; readonly files: readonly TFile[] }
    | { readonly kind: 'editor'; readonly file: TFile | null; readonly editor: Editor; readonly selection: string };

export type MenuProvider = (target: MenuTarget) => readonly MenuContribution[];

export const MENU_SECTION = 'ai-organiser';
/**
 * The section of the item on a phone or tablet. A section Obsidian does not know comes last, below the edge of the screen, so ours is put
 * in the menu's own order, directly under the label ("title") and the row of quick buttons ("quick"). Never IN those two: Obsidian adds the
 * label only while "title" is empty, and a phone draws "quick" as small buttons. The order is not in the public typings: without it, "open".
 */
export function mobileSection(menu: Menu): string {
    const known = menu as unknown as { sections?: unknown };
    const order: unknown[] = Array.isArray(known.sections) ? known.sections : [];
    if (order.includes(MENU_SECTION)) return MENU_SECTION;
    const under = Math.max(order.indexOf('title'), order.indexOf('quick'));
    if (under < 0) return 'open';
    known.sections = [...order.slice(0, under + 1), MENU_SECTION, ...order.slice(under + 1)];
    return MENU_SECTION;
}

const providersByPlugin = new WeakMap<object, MenuProvider[]>();

/** Called by a feature's registrar (so only while the feature is on). */
export function addMenuProvider(plugin: object, provider: MenuProvider): void {
    const list = providersByPlugin.get(plugin) ?? [];
    list.push(provider);
    providersByPlugin.set(plugin, list);
}

export function menuProviders(plugin: object): readonly MenuProvider[] {
    return providersByPlugin.get(plugin) ?? [];
}

/** What the full window lists under "For this context": the rows of the menu, in the same order, then what else is bound to the clicked thing. */
export const planRows = (plan: MenuPlan): PlannedAction[] => [...plan.top, ...plan.more];

/** `setSubmenu` exists since Obsidian 1.x but is not in the public typings. */
interface SubmenuCapable { setSubmenu?: () => Menu }

export interface SectionLabels {
    readonly title: string;
    readonly mobileTitle: string;
    readonly searchAll: string;
    /** Under the rows, or under those of a group, when one of them opens the clicked note. */
    readonly opensNote: string;
    readonly groups: Readonly<Record<MenuGroupId, string>>;
}

const fill = (item: MenuItem, a: PlannedAction): MenuItem => item.setTitle(a.title).setIcon(a.icon).onClick(() => { void a.run(); });
const fillSearch = (item: MenuItem, labels: SectionLabels, onSearch: () => void): MenuItem =>
    item.setTitle(labels.searchAll).setIcon('search').onClick(onSearch);

/** Says once under these rows that one of them opens the clicked note. */
function addOpensNote(rows: readonly PlannedAction[], labels: SectionLabels, add: (cb: (i: MenuItem) => void) => void): void {
    if (rows.some((a) => a.opens)) add((i) => i.setTitle(labels.opensNote).setIsLabel(true));
}

function addGroups(menu: Menu, groups: readonly PlannedGroup[], labels: SectionLabels): void {
    for (const g of groups) {
        menu.addItem((item) => {
            const sub = (item.setTitle(labels.groups[g.id]).setIcon(g.icon) as unknown as SubmenuCapable).setSubmenu?.();
            if (!sub) return;
            for (const a of g.onItem) sub.addItem((i) => fill(i, a));
            addOpensNote(g.onItem, labels, (cb) => sub.addItem(cb));
            if (g.onItem.length > 0 && g.anywhere.length > 0) sub.addSeparator();
            for (const a of g.anywhere) sub.addItem((i) => fill(i, a));
        });
    }
}

/**
 * Render the section on one menu instance, once. A `WeakSet` guards against a second render
 * when Obsidian fires two of our events for the same menu.
 */
const rendered = new WeakSet<Menu>();
export function renderPluginSection(
    menu: Menu,
    makePlan: () => MenuPlan,
    labels: SectionLabels,
    onSearch: () => void,
    isMobile: boolean = Platform.isMobile,
): void {
    if (rendered.has(menu)) return;
    rendered.add(menu);
    if (isMobile) {
        menu.addItem((item) => item.setSection(mobileSection(menu)).setTitle(labels.mobileTitle).setIcon('ai-organiser').onClick(onSearch));
        return;
    }
    const plan = makePlan();
    const { top, groups } = plan;
    let flat = false;
    menu.addItem((item: MenuItem) => {
        item.setSection(MENU_SECTION);
        const sub = (item as unknown as SubmenuCapable).setSubmenu?.();
        if (!sub) {
            // No submenu API: this item becomes the first of a flat list, without the groups.
            flat = true;
            if (top.length > 0) fill(item, top[0]); else fillSearch(item, labels, onSearch);
            return;
        }
        item.setTitle(labels.title).setIcon('ai-organiser');
        for (const a of top) sub.addItem((i) => fill(i, a));
        addOpensNote(top, labels, (cb) => sub.addItem(cb));
        if (top.length > 0) sub.addSeparator();
        addGroups(sub, groups, labels);
        if (groups.length > 0) sub.addSeparator();
        sub.addItem((i) => fillSearch(i, labels, onSearch));
    });
    if (!flat || top.length === 0) return;
    for (const a of top.slice(1)) menu.addItem((i) => fill(i.setSection(MENU_SECTION), a));
    addOpensNote(top, labels, (cb) => menu.addItem((i) => cb(i.setSection(MENU_SECTION))));
    menu.addItem((i) => fillSearch(i.setSection(MENU_SECTION), labels, onSearch));
}

/** The ribbon's menu: the search first, then the items for the open file and the groups. */
export function renderRibbonMenu(menu: Menu, plan: MenuPlan, labels: SectionLabels, onSearch: () => void): void {
    let cascades = false;
    menu.addItem((item) => {
        cascades = typeof (item as unknown as SubmenuCapable).setSubmenu === 'function';
        fillSearch(item, labels, onSearch);
    });
    if (plan.top.length > 0) menu.addSeparator();
    for (const a of plan.top) menu.addItem((i) => fill(i, a));
    if (!cascades || plan.groups.length === 0) return;
    menu.addSeparator();
    addGroups(menu, plan.groups, labels);
}

/** Build the target from what Obsidian passes to each event. */
export function fileTarget(file: TAbstractFile, source?: string): MenuTarget | null {
    if (file instanceof TFolder) return file.isRoot() ? null : { kind: 'folder', folder: file };
    if (file instanceof TFile) return { kind: 'file', file, ...(source === 'link-context-menu' ? { link: true as const } : {}) };
    return null;
}

export function filesTarget(files: readonly TAbstractFile[]): MenuTarget | null {
    const onlyFiles = files.filter((f): f is TFile => f instanceof TFile);
    return onlyFiles.length > 1 ? { kind: 'files', files: onlyFiles } : null;
}

/** Every provider's contributions for one target; a throwing provider is skipped, not fatal. */
export function collectContributions(providers: readonly MenuProvider[], target: MenuTarget, onError: (e: unknown) => void): MenuContribution[] {
    const out: MenuContribution[] = [];
    for (const p of providers) {
        try { out.push(...p(target)); } catch (e) { onError(e); }
    }
    return out;
}

// ── The coordinator: the only handlers of the three menu events ──────────────────────────

export interface MenuDeps {
    /** What the cascading menu shows for a target; `null` is the ribbon with no file open. */
    planFor: (target: MenuTarget | null, contributions: readonly MenuContribution[]) => MenuPlan;
    /** Open the picker scoped to the target, listing these items under "For this context". */
    openScoped: (target: MenuTarget, items: readonly PlannedAction[]) => void;
    /** Open the picker as the command and the hotkey do. */
    openPicker: () => void;
    /** What is open: the marked text, else the file. For every way in that is not a click on something. */
    openTarget: () => MenuTarget | null;
    labels: () => SectionLabels;
    onError: (e: unknown) => void;
}

/** Every item runs inside one error boundary: a throw or a rejected promise is reported, never lost. */
function guarded<T extends PlannedAction>(item: T, onError: (e: unknown) => void): T {
    return {
        ...item,
        run: () => {
            try {
                const r = item.run();
                if (r instanceof Promise) r.catch(onError);
            } catch (e) { onError(e); }
        },
    };
}

/**
 * What the features offer for a target. A click in the text with nothing marked is about the note, so what they offer for the file itself
 * counts there too: the list does not depend on where in the note, or on which list of files, the person clicked.
 */
function offeredFor(plugin: object, target: MenuTarget | null, deps: MenuDeps): MenuContribution[] {
    if (!target) return [];
    const own = collectContributions(menuProviders(plugin), target, deps.onError);
    if (target.kind !== 'editor' || !target.file || target.selection.trim() !== '') return own;
    return [...own, ...collectContributions(menuProviders(plugin), { kind: 'file', file: target.file }, deps.onError)];
}

/** The plan for a target; the one place every way in gets it from. When planning fails nothing has been checked, so only the search is left. */
export function planForTarget(plugin: object, target: MenuTarget | null, deps: MenuDeps): MenuPlan {
    const contributions = offeredFor(plugin, target, deps);
    const guard = (a: PlannedAction): PlannedAction => guarded(a, deps.onError);
    let plan: MenuPlan;
    try { plan = deps.planFor(target, contributions); } catch (e) {
        deps.onError(e);
        plan = { top: [], more: [], groups: [] };
    }
    return {
        top: plan.top.map(guard),
        more: plan.more.map(guard),
        groups: plan.groups.map((g) => ({ ...g, onItem: g.onItem.map(guard), anywhere: g.anywhere.map(guard) })),
    };
}

function showSection(plugin: object, menu: Menu, target: MenuTarget | null, deps: MenuDeps): void {
    if (!target) return;
    // Planned when it is needed: at once for the cascade, on a phone only when the item is tapped. Obsidian's own menu waits for nothing.
    let made: MenuPlan | null = null;
    const plan = (): MenuPlan => (made ??= planForTarget(plugin, target, deps));
    renderPluginSection(menu, plan, deps.labels(), () => deps.openScoped(target, planRows(plan())));
}

/** The ribbon icon: the same menu beside the icon on desktop, the picker on mobile. */
export function showRibbonMenu(plugin: object, deps: MenuDeps, evt: MouseEvent, isMobile: boolean = Platform.isMobile): void {
    if (isMobile) { deps.openPicker(); return; }
    const menu = new Menu();
    renderRibbonMenu(menu, planForTarget(plugin, deps.openTarget(), deps), deps.labels(), deps.openPicker);
    const icon = evt.currentTarget as HTMLElement | null;
    if (icon) {
        const { x, y, width } = icon.getBoundingClientRect();
        menu.showAtPosition({ x, y, width });
    } else menu.showAtMouseEvent(evt);
}

/** Register the three menu events once. Feature modules call `addMenuProvider` instead. */
export function registerPluginMenu(
    plugin: { registerEvent: (ref: EventRef) => void; app: { workspace: Workspace } },
    deps: MenuDeps,
): void {
    const ws = plugin.app.workspace;
    plugin.registerEvent(ws.on('file-menu', (menu: Menu, file: TAbstractFile, source?: string) => showSection(plugin, menu, fileTarget(file, source), deps)));
    plugin.registerEvent(ws.on('files-menu', (menu: Menu, files: TAbstractFile[]) => showSection(plugin, menu, filesTarget(files), deps)));
    plugin.registerEvent(ws.on('editor-menu', (menu: Menu, editor: Editor, info: MarkdownView | MarkdownFileInfo) => {
        const file = info.file instanceof TFile ? info.file : null;
        showSection(plugin, menu, { kind: 'editor', file, editor, selection: editor.getSelection() }, deps);
    }));
}

/** The name the picker header shows for a target ("For: Team sync.m4a"). */
export function targetLabel(target: MenuTarget): string {
    if (target.kind === 'file') return target.file.name;
    if (target.kind === 'folder') return target.folder.name;
    if (target.kind === 'files') return String(target.files.length);
    return target.file?.name ?? '';
}
