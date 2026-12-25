/**
 * One "AI Organiser" section in every right-click menu (docs/plans/navigation-discoverability.md,
 * decision 6).
 *
 * One owner per menu event: this module registers the only `file-menu`, `files-menu` and
 * `editor-menu` handlers. Feature modules register CONTRIBUTION PROVIDERS instead of menu
 * items, so a feature that is off contributes nothing (its registrar never runs). For each menu
 * the coordinator collects every provider's contributions for the clicked target.
 *
 * Computer: one "AI Organiser" item that opens the short menu beside it. Phone and tablet: one "AI Organiser…" item; tapped, it opens the
 * same menu on its own, which Obsidian draws as a sheet on a phone. What stands in it is decided in `menuPlan.ts` and `shortMenu.ts`; here
 * it is only drawn. Its last row opens the full window for the clicked thing, and that window starts with the same rows. The star icon on
 * the left and the hotkey open that window for what is open.
 */
import { Menu, MenuItem, Platform, TFile, TFolder, type Editor, type EventRef, type MarkdownFileInfo, type MarkdownView, type TAbstractFile, type Workspace } from 'obsidian';
import type { MenuContribution, MenuPlan, PlannedAction } from './menuPlan';
import { shortMenu, windowRows, type MenuOfferRow, type MenuRow, type ShortMenuInput } from './shortMenu';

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

/** `setSubmenu` exists since Obsidian 1.x but is not in the public typings. */
interface SubmenuCapable { setSubmenu?: () => Menu }

export interface SectionLabels {
    readonly title: string;
    readonly mobileTitle: string;
    /** Under the rows, when one of them opens the clicked note. */
    readonly opensNote: string;
    /** The one row that is left when a menu could not be made. */
    readonly allActions: string;
}

/** The menu of one clicked thing, ready to be drawn. */
export interface DrawnMenu {
    /** On a phone or tablet the menu stands on its own, so it says what it is about. */
    readonly name: string;
    readonly rows: readonly MenuRow[];
    readonly tail: readonly MenuRow[];
    /** It could not be shown: opens the full window for the same thing instead. */
    readonly failed: (e: unknown) => void;
}

const fill = (item: MenuItem, row: MenuRow): MenuItem => item.setTitle(row.title).setIcon(row.icon).onClick(() => { void row.run(); });

function drawRows(menu: Menu, { rows, tail }: DrawnMenu, labels: SectionLabels, section?: string): void {
    const add = (draw: (i: MenuItem) => MenuItem): void => { menu.addItem((i) => draw(section ? i.setSection(section) : i)); };
    for (const row of rows) add((i) => fill(i, row));
    if (rows.some((row) => row.opens)) add((i) => i.setTitle(labels.opensNote).setIsLabel(true));
    if (rows.length > 0 && !section) menu.addSeparator();
    for (const row of tail) add((i) => fill(i, row));
}

/** The menu on its own, where the finger was. */
function openSheet(made: DrawnMenu, labels: SectionLabels, evt: MouseEvent | KeyboardEvent): void {
    try {
        const menu = new Menu();
        if (made.name) menu.addItem((i) => i.setTitle(made.name).setIsLabel(true));
        drawRows(menu, made, labels);
        if ('clientX' in evt) menu.showAtMouseEvent(evt);
        else menu.showAtPosition({ x: activeWindow.innerWidth / 2, y: activeWindow.innerHeight / 3 });
    } catch (e) { made.failed(e); }
}

/**
 * Render the section on one menu instance, once. A `WeakSet` guards against a second render
 * when Obsidian fires two of our events for the same menu.
 */
const rendered = new WeakSet<Menu>();
export function renderPluginSection(menu: Menu, make: () => DrawnMenu, labels: SectionLabels, isMobile: boolean = Platform.isMobile): void {
    if (rendered.has(menu)) return;
    rendered.add(menu);
    if (isMobile) {
        menu.addItem((item) => item.setSection(mobileSection(menu)).setTitle(labels.mobileTitle).setIcon('ai-organiser').onClick((evt) => openSheet(make(), labels, evt)));
        return;
    }
    const made = make();
    let flat = false;
    menu.addItem((item: MenuItem) => {
        item.setSection(MENU_SECTION);
        const sub = (item as unknown as SubmenuCapable).setSubmenu?.();
        if (sub) {
            item.setTitle(labels.title).setIcon('ai-organiser');
            drawRows(sub, made, labels);
            return;
        }
        // No submenu API: this item names the section, and its rows follow flat
        flat = true;
        item.setTitle(labels.title).setIsLabel(true);
    });
    if (flat) drawRows(menu, made, labels, MENU_SECTION);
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
    openScoped: (target: MenuTarget, rows: readonly MenuRow[]) => void;
    /** What the short menu needs besides the plan. */
    shortInput: (openAll: () => void) => Omit<ShortMenuInput, 'openOffer'>;
    /** Say what the main action of a file needs; `run` is for when it needs nothing any more. */
    openOffer: (offer: MenuOfferRow, run: () => void) => void;
    /** Say that what was offered no longer fits. */
    stale: () => void;
    /** What the menu is about, in words. */
    nameOf: (target: MenuTarget) => string;
    /** What is open: the marked text, else the file. For every way in that is not a click on something. */
    openTarget: () => MenuTarget | null;
    labels: () => SectionLabels;
    onError: (e: unknown) => void;
}

/** Every item runs inside one error boundary: a throw or a rejected promise is reported, never lost. */
function guarded<T extends PlannedAction | MenuRow>(item: T, onError: (e: unknown) => void): T {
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
        plan = { kind: 'other', next: [], elsewhere: [], offer: null, top: [], more: [], groups: [] };
    }
    return {
        ...plan,
        top: plan.top.map(guard),
        more: plan.more.map(guard),
        groups: plan.groups.map((g) => ({ ...g, onItem: g.onItem.map(guard), anywhere: g.anywhere.map(guard) })),
    };
}

function inputFor(plugin: object, target: MenuTarget, deps: MenuDeps, openAll: () => void): ShortMenuInput {
    // Asked again when the person comes back to it: by then the file, the settings and the AI may have changed
    const run = (id: string): void => {
        const now = planForTarget(plugin, target, deps);
        const found = [...now.top, ...now.more].find((a) => a.id === id);
        if (found) void found.run(); else deps.stale();
    };
    return { ...deps.shortInput(openAll), openOffer: (offer) => deps.openOffer(offer, () => run(offer.id)) };
}

/** The rows of the full window for a plan. When they cannot be made it is told, and the window opens with all actions. */
function listedOf(plan: MenuPlan, input: ShortMenuInput, deps: MenuDeps): MenuRow[] {
    try { return windowRows(plan, input).map((row) => guarded(row, deps.onError)); } catch (e) { deps.onError(e); return []; }
}

/** What the full window lists first for a target. */
export function rowsForWindow(plugin: object, target: MenuTarget, deps: MenuDeps): MenuRow[] {
    const plan = planForTarget(plugin, target, deps);
    try { return listedOf(plan, inputFor(plugin, target, deps, () => {}), deps); } catch (e) { deps.onError(e); return []; }
}

/** The menu of a target. Whatever fails, there is a way to every action. */
export function menuForTarget(plugin: object, target: MenuTarget, deps: MenuDeps): DrawnMenu {
    const own = (row: MenuRow): MenuRow => guarded(row, deps.onError);
    let listed: () => readonly MenuRow[] = () => [];
    const openAll = (): void => deps.openScoped(target, listed());
    const failed = (e: unknown): void => { deps.onError(e); openAll(); };
    try {
        const plan = planForTarget(plugin, target, deps);
        const input = inputFor(plugin, target, deps, openAll);
        const { rows, tail } = shortMenu(plan, input);
        const menu = { name: deps.nameOf(target), rows: rows.map(own), tail: tail.map(own), failed };
        listed = () => listedOf(plan, input, deps);
        return menu;
    } catch (e) {
        deps.onError(e);
        return { name: '', rows: [], tail: [own({ kind: 'more', id: 'more', title: deps.labels().allActions, icon: 'layout-list', run: openAll })], failed };
    }
}

function showSection(plugin: object, menu: Menu, target: MenuTarget | null, deps: MenuDeps): void {
    // Planned when it is needed: at once on a computer, on a phone only when the item is tapped. Obsidian's own menu waits for nothing.
    if (target) renderPluginSection(menu, () => menuForTarget(plugin, target, deps), deps.labels());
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
