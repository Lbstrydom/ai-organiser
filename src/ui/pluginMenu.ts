/**
 * One "AI Organiser" section in every right-click menu (docs/plans/navigation-discoverability.md,
 * decision 6).
 *
 * One owner per menu event: this module registers the only `file-menu`, `files-menu` and
 * `editor-menu` handlers. Feature modules register CONTRIBUTION PROVIDERS instead of menu
 * items, so a feature that is off contributes nothing (its registrar never runs). For each menu
 * the coordinator collects every provider's contributions for the clicked target.
 *
 * Desktop: one "AI Organiser" item that cascades: up to four items for what was clicked, the
 * subject groups, and "Search all actions…" opening the picker scoped to the target. What is in
 * it is decided in `menuPlan.ts`. Where Obsidian has no submenus, the items for the clicked
 * thing and the search follow flat. The ribbon icon opens the same menu, search first.
 * Mobile: one "AI Organiser…" item opening that picker, whose "For this context" section lists
 * the items of `planMenuSection`.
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

/**
 * Pure: what the picker scoped to a target lists under "For this context", in order. Cursor items first (all of them, de-duplicated),
 * then ranked items, never one that is already listed.
 */
export function planMenuSection(
    contributions: readonly MenuContribution[],
    ranked: readonly MenuContribution[],
): MenuContribution[] {
    const seen = new Set<string>();
    const out: MenuContribution[] = [];
    const take = (c: MenuContribution): void => { if (!seen.has(c.id)) { seen.add(c.id); out.push(c); } };
    contributions.filter((c) => c.priority === 'cursor').forEach(take);
    [...contributions.filter((c) => c.priority === 'ranked'), ...ranked].forEach(take);
    return out;
}

/** `setSubmenu` exists since Obsidian 1.x but is not in the public typings. */
interface SubmenuCapable { setSubmenu?: () => Menu }

export interface SectionLabels {
    readonly title: string;
    readonly mobileTitle: string;
    readonly searchAll: string;
    readonly groups: Readonly<Record<MenuGroupId, string>>;
}

const fill = (item: MenuItem, a: PlannedAction): MenuItem => item.setTitle(a.title).setIcon(a.icon).onClick(() => { void a.run(); });
const fillSearch = (item: MenuItem, labels: SectionLabels, onSearch: () => void): MenuItem =>
    item.setTitle(labels.searchAll).setIcon('search').onClick(onSearch);

function addGroups(menu: Menu, groups: readonly PlannedGroup[], labels: SectionLabels): void {
    for (const g of groups) {
        menu.addItem((item) => {
            const sub = (item.setTitle(labels.groups[g.id]).setIcon(g.icon) as unknown as SubmenuCapable).setSubmenu?.();
            if (!sub) return;
            for (const a of g.onItem) sub.addItem((i) => fill(i, a));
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
        if (top.length > 0) sub.addSeparator();
        addGroups(sub, groups, labels);
        if (groups.length > 0) sub.addSeparator();
        sub.addItem((i) => fillSearch(i, labels, onSearch));
    });
    if (!flat || top.length === 0) return;
    for (const a of top.slice(1)) menu.addItem((i) => fill(i.setSection(MENU_SECTION), a));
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
    /** Ranked registry actions for a target (ready, accepting the target), for the scoped picker. */
    rankedFor: (target: MenuTarget) => MenuContribution[];
    /** Open the picker scoped to the target, listing these items under "For this context". */
    openScoped: (target: MenuTarget, items: readonly MenuContribution[]) => void;
    /** Open the picker as the command and the hotkey do. */
    openPicker: () => void;
    /** The file that is open, for the ribbon. */
    openFile: () => TFile | null;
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

/** The plan for a target. When planning fails nothing has been checked, so only the search is left. */
function guardedPlan(target: MenuTarget | null, contributions: readonly MenuContribution[], deps: MenuDeps): MenuPlan {
    const guard = (a: PlannedAction): PlannedAction => guarded(a, deps.onError);
    let plan: MenuPlan;
    try { plan = deps.planFor(target, contributions); } catch (e) {
        deps.onError(e);
        plan = { top: [], groups: [] };
    }
    return {
        top: plan.top.map(guard),
        groups: plan.groups.map((g) => ({ ...g, onItem: g.onItem.map(guard), anywhere: g.anywhere.map(guard) })),
    };
}

function showSection(plugin: object, menu: Menu, target: MenuTarget | null, deps: MenuDeps): void {
    if (!target) return;
    const contributions = collectContributions(menuProviders(plugin), target, deps.onError);
    let ranked: MenuContribution[] = [];
    try { ranked = deps.rankedFor(target); } catch (e) { deps.onError(e); }
    // The scoped picker lists every contribution, not only the few above the groups.
    const all = planMenuSection(contributions, ranked).map((c) => guarded(c, deps.onError));
    renderPluginSection(menu, () => guardedPlan(target, contributions, deps), deps.labels(), () => deps.openScoped(target, all));
}

/** The ribbon icon: the same menu beside the icon on desktop, the picker on mobile. */
export function showRibbonMenu(plugin: object, deps: MenuDeps, evt: MouseEvent, isMobile: boolean = Platform.isMobile): void {
    if (isMobile) { deps.openPicker(); return; }
    const file = deps.openFile();
    const target: MenuTarget | null = file ? { kind: 'file', file } : null;
    const contributions = target ? collectContributions(menuProviders(plugin), target, deps.onError) : [];
    const menu = new Menu();
    renderRibbonMenu(menu, guardedPlan(target, contributions, deps), deps.labels(), deps.openPicker);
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
