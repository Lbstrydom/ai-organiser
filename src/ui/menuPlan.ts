/**
 * What the cascading "AI Organiser" menu shows for one clicked target, and what each item runs.
 *
 * Pure: everything about the live app comes in through `MenuPorts` (src/ui/menuPorts.ts), so the
 * safety contract is testable without Obsidian. The contract: an item runs on the thing that
 * was clicked. An action that can only use the open note is left out when something else was
 * clicked, never run on the open note instead.
 */
import { ACTIONS, type ActionDef } from '../core/actionRegistry';
import { MENU_GROUPS, MENU_TOP_MAX, type ActionMenu, type MenuFact, type MenuGroupId } from '../core/menuGroups';
import { FILE_NOTE, MAIN_ACTION, noteKind, rowsOf, stepsOf, takesGlobal, takesRest, UNDER_POINTER, type KindInput, type NoteKind, type PlanTargetKind, type RowSlot } from '../core/noteKind';

export type { PlanTargetKind } from '../core/noteKind';

/** Its feature is off, or no AI can do it with what is filled in. */
export type Missing = 'off' | 'setup';

export interface MenuContribution {
    /** Stable id; contributions with the same id appear once. Usually the action id. */
    readonly id: string;
    readonly title: string;
    readonly icon: string;
    readonly run: () => void | Promise<void>;
}

export interface MenuPorts {
    readonly kind: PlanTargetKind;
    /** Facts about the one clicked file or folder; empty for any other target. */
    readonly facts: ReadonlySet<MenuFact>;
    /** Text is marked in the clicked note. */
    readonly marked: boolean;
    /** A phone or tablet. */
    readonly touch: boolean;
    /** The clicked file is the file that is open. */
    readonly isOpenFile: boolean;
    /** What the feature providers offer for this target, already bound to it. */
    readonly contributions: readonly MenuContribution[];
    /** Feature on, right platform, and what the vault itself must have (notes, an index). */
    readonly offered: (def: ActionDef) => boolean;
    /** Why the main action of a file type cannot run, when the person can change that and wants to hear it. */
    readonly missing: (id: string) => Missing | null;
    /** The action is on, and is done in the desktop app only while this is a phone or tablet. */
    readonly onComputer: (id: string) => boolean;
    /** The name in the menu of this thing, for what a feature offers; null keeps the feature's own. */
    readonly rowName: (id: string) => string | null;
    /** The command is registered and can run now. */
    readonly commandReady: (id: string) => boolean;
    /** The action has a handler that takes the clicked file. */
    readonly acceptsFile: (id: string) => boolean;
    readonly label: (def: ActionDef) => string;
    /** The command is registered, and what it needs is only that the note is open. */
    readonly canOpenFor: (id: string) => boolean;
    readonly runOnFile: (id: string) => void;
    /** Show the clicked note, then run on it; refuses when it is not the open one by then. */
    readonly runOpening: (id: string) => void;
    /** Run on the open note, refusing when it is no longer the clicked one. */
    readonly runOnOpen: (id: string) => void;
    /** Run an action that needs no target; `nothingOpen` refuses when a file has been opened since. */
    readonly runCommand: (id: string, nothingOpen: boolean) => void;
}

export interface PlannedAction {
    readonly id: string;
    readonly title: string;
    readonly icon: string;
    readonly run: () => void | Promise<void>;
    /** The clicked note is opened first. */
    readonly opens?: true;
}

export interface PlannedGroup {
    readonly id: MenuGroupId;
    readonly icon: string;
    /** Actions on the clicked thing. */
    readonly onItem: readonly PlannedAction[];
    /** Actions that need no target. */
    readonly anywhere: readonly PlannedAction[];
}

export interface MenuPlan {
    readonly kind: NoteKind;
    /** Rows that are the next step. */
    readonly next: readonly string[];
    /** Steps that wait and are done on the computer; they come before the rows. */
    readonly elsewhere: readonly { readonly id: string; readonly title: string }[];
    /** The main action of this file type, while something is missing for it; it comes before the rows. */
    readonly offer: { readonly id: string; readonly title: string; readonly missing: Missing } | null;
    /** The rows for the clicked thing, the same and in the same order on every way in. */
    readonly top: readonly PlannedAction[];
    /** What else is bound to the clicked thing, for the full window. */
    readonly more: readonly PlannedAction[];
    readonly groups: readonly PlannedGroup[];
}

interface Resolved {
    readonly action: PlannedAction;
    readonly onItem: boolean;
}

const menuOf = (def: ActionDef): ActionMenu | null => (def.menu && def.menu !== 'search-only' ? def.menu : null);

/** One action for one target, or null when it must not be offered there. */
export function resolveAction(def: ActionDef, menu: ActionMenu, ports: MenuPorts): Resolved | null {
    if (!ports.offered(def)) return null;
    const as = (run: PlannedAction['run'], onItem: boolean): Resolved =>
        ({ action: { id: def.id, title: ports.label(def), icon: def.icon, run }, onItem });

    const contributed = ports.contributions.find((c) => c.id === def.id);
    if (contributed) return as(contributed.run, true);
    if (menu.boundOnly) return null;

    const single = ports.kind === 'file' || ports.kind === 'editor';
    const onOpen = (): Resolved | null => (single && ports.isOpenFile && ports.commandReady(def.id) ? as(() => ports.runOnOpen(def.id), true) : null);

    // The clicked note is not open, or open for reading while the command needs it open for writing
    const opening = (): Resolved | null => {
        if (!menu.opens || !single || !ports.facts.has('note') || !ports.canOpenFor(def.id)) return null;
        return { action: { id: def.id, title: ports.label(def), icon: def.icon, run: () => ports.runOpening(def.id), ...(ports.isOpenFile ? {} : { opens: true as const }) }, onItem: true };
    };

    const suits = single && !!menu.on?.some((fact) => ports.facts.has(fact));
    const onFile = suits && ports.acceptsFile(def.id) ? as(() => ports.runOnFile(def.id), true) : null;
    if (menu.scope === 'aware') {
        if (ports.kind === 'none') return ports.commandReady(def.id) ? as(() => ports.runCommand(def.id, true), false) : null;
        const open = onOpen();
        // An open PDF, picture or canvas has no text to take: such an action is not about it
        return onFile ?? (open && !ports.facts.has('note') ? { ...open, onItem: false } : open) ?? opening();
    }
    if (suits) {
        // In the editor the command also sees the selection; elsewhere the file's own handler is the direct route.
        const found = (ports.kind === 'editor' ? onOpen() ?? onFile : onFile ?? onOpen()) ?? opening();
        if (found) return found;
    }
    if (menu.scope === 'global' && ports.commandReady(def.id)) return as(() => ports.runCommand(def.id, false), false);
    return null;
}

/**
 * The rows of the one table (src/core/noteKind.ts) that can really run on the clicked thing, five at most. A row that cannot run is left
 * out; nothing takes its place. "File this note" is never the one that falls off.
 */
function planTop(ports: MenuPorts, kind: NoteKind, rows: readonly RowSlot[], resolved: ReadonlyMap<string, Resolved>, max: number): PlannedAction[] {
    const bound = new Map<string, PlannedAction>();
    for (const c of ports.contributions) if (!bound.has(c.id)) bound.set(c.id, c);
    // An action that needs no note may still offer to put its result in the open one: on another note it is left to the groups.
    const global = takesGlobal(kind) && (ports.kind === 'folder' || ports.isOpenFile);
    const find = (id: string): PlannedAction | undefined => {
        const own = bound.get(id);
        if (own) return own;
        const r = resolved.get(id);
        return r && (r.onItem || global) ? r.action : undefined;
    };
    const top = new Map<string, PlannedAction>();
    const take = (a: PlannedAction | undefined): boolean => { if (a && !top.has(a.id)) top.set(a.id, a); return a !== undefined; };
    // With text marked, that text is what the person means, and what lies under it comes after
    const pointer = (): void => { if (ports.kind === 'editor') UNDER_POINTER.forEach((id) => take(bound.get(id))); };
    if (kind !== 'marked') pointer();
    for (const slot of rows) {
        if (typeof slot === 'string') take(find(slot));
        else slot.some((id) => take(find(id)));
    }
    if (kind === 'marked') pointer();
    if (takesRest(kind)) ports.contributions.forEach(take);
    const all = [...top.values()];
    if (all.length <= max) return all;
    const kept = all.slice(0, max);
    const filing = all.find((a) => a.id === FILE_NOTE);
    return filing && !kept.includes(filing) ? [...kept.slice(0, -1), filing] : kept;
}

export function planMenu(live: MenuPorts, defs: readonly ActionDef[] = ACTIONS): MenuPlan {
    // A provider registered while its feature was on stays until the reload, so what it offers is
    // checked here too. An id that is no registry action (highlight, protect folder) is its provider's to decide.
    const byId = new Map(defs.map((d) => [d.id, d]));
    const ports: MenuPorts = {
        ...live,
        contributions: live.contributions.filter((c) => { const def = byId.get(c.id); return !def || live.offered(def); }).map((c) => ({ ...c, title: live.rowName(c.id) ?? c.title })),
    };
    const resolved = defs.flatMap((def) => {
        const menu = menuOf(def);
        const r = menu ? resolveAction(def, menu, ports) : null;
        return menu && r ? [{ ...r, menu }] : [];
    });
    const input: KindInput = { target: ports.kind, facts: ports.facts, marked: ports.marked, touch: ports.touch };
    const kind = noteKind(input);
    const rows = rowsOf(kind, input);
    const order = rows.flat();
    // The rows lead their group too, in the same order; the rest keep registry order.
    const rank = (a: PlannedAction): number => { const i = order.indexOf(a.id); return i < 0 ? order.length : i; };
    const onMeeting = ports.facts.has('meeting');
    const groups = MENU_GROUPS.flatMap(({ id, icon }) => {
        // On a meeting note the Meetings group is about this meeting, then what starts a new one. An action that would turn the open note
        // itself into minutes stays out: this note already is them.
        const mine = resolved.filter((r) => r.menu.group === id && !(onMeeting && id === 'meetings' && r.onItem && !r.menu.on?.includes('meeting')));
        if (mine.length === 0) return [];
        const onItem = mine.filter((r) => r.onItem).map((r) => r.action).sort((a, b) => rank(a) - rank(b));
        return [{ id, icon, onItem, anywhere: mine.filter((r) => !r.onItem).map((r) => r.action) }];
    });
    const byAction = new Map(resolved.map((r) => [r.action.id, r]));
    const named = (id: string): string => { const def = byId.get(id); return def ? ports.label(def) : id; };
    const steps = stepsOf(kind, ports.facts);
    const bound = new Set(ports.contributions.map((c) => c.id));
    const elsewhere = steps.filter((id) => !bound.has(id) && !byAction.has(id) && ports.onComputer(id)).map((id) => ({ id, title: named(id) }));
    const main = MAIN_ACTION[kind];
    const missing = main && !bound.has(main) && !byAction.get(main)?.onItem ? ports.missing(main) : null;
    const offer = main && missing ? { id: main, title: named(main), missing } : null;
    const top = planTop(ports, kind, rows, byAction, MENU_TOP_MAX - elsewhere.length - (offer ? 1 : 0));
    const shown = new Set(top.map((a) => a.id));
    const more = new Map<string, PlannedAction>();
    for (const a of [...ports.contributions, ...groups.flatMap((g) => g.onItem)]) {
        if (!shown.has(a.id) && !more.has(a.id)) more.set(a.id, a);
    }
    return { kind, next: top.map((a) => a.id).filter((id) => steps.includes(id)), elsewhere, offer, top, more: [...more.values()], groups };
}
