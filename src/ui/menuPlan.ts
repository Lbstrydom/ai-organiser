/**
 * What the cascading "AI Organiser" menu shows for one clicked target, and what each item runs.
 *
 * Pure: everything about the live app comes in through `MenuPorts` (src/ui/menuPorts.ts), so the
 * safety contract is testable without Obsidian. The contract: an item runs on the thing that
 * was clicked. An action that can only use the open note is left out when something else was
 * clicked, never run on the open note instead.
 */
import { ACTIONS, type ActionDef } from '../core/actionRegistry';
import {
    CURSOR_ORDER, MENU_FACTS, MENU_GROUPS, MENU_TOP_MAX, TOP_ACTIONS, TOP_MEETING_WITH_FILING,
    type ActionMenu, type MenuFact, type MenuGroupId,
} from '../core/menuGroups';

export interface MenuContribution {
    /** Stable id; contributions with the same id appear once. Usually the action id. */
    readonly id: string;
    readonly title: string;
    readonly icon: string;
    /** 'cursor' items are specific to where the user clicked and always come first. */
    readonly priority: 'cursor' | 'ranked';
    readonly run: () => void | Promise<void>;
}

/** 'none' is the ribbon with no file open. */
export type PlanTargetKind = 'file' | 'files' | 'folder' | 'editor' | 'none';

export interface MenuPorts {
    readonly kind: PlanTargetKind;
    /** Facts about the one clicked file; empty for any other target. */
    readonly facts: ReadonlySet<MenuFact>;
    /** The clicked file is the file that is open. */
    readonly isOpenFile: boolean;
    /** What the feature providers offer for this target, already bound to it. */
    readonly contributions: readonly MenuContribution[];
    /** Feature on, right platform, and what the vault itself must have (notes, an index). */
    readonly offered: (def: ActionDef) => boolean;
    /** The command is registered and can run now. */
    readonly commandReady: (id: string) => boolean;
    /** The action has a handler that takes the clicked file. */
    readonly acceptsFile: (id: string) => boolean;
    readonly label: (def: ActionDef) => string;
    readonly runOnFile: (id: string) => void;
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
    readonly top: readonly PlannedAction[];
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

    if (menu.scope === 'aware') {
        if (ports.kind === 'none') return ports.commandReady(def.id) ? as(() => ports.runCommand(def.id, true), false) : null;
        return onOpen();
    }
    if (single && menu.on?.some((fact) => ports.facts.has(fact))) {
        const onFile = ports.acceptsFile(def.id) ? as(() => ports.runOnFile(def.id), true) : null;
        // In the editor the command also sees the selection; elsewhere the file's own handler is the direct route.
        const found = ports.kind === 'editor' ? onOpen() ?? onFile : onFile ?? onOpen();
        if (found) return found;
    }
    if (menu.scope === 'global' && ports.commandReady(def.id)) return as(() => ports.runCommand(def.id, false), false);
    return null;
}

/**
 * Cursor items first in their fixed order, then the declared order for what the file is, then any other contribution. A cursor item that
 * the file's declared order names (a meeting note's own items) takes its place in that order, whichever provider offered it first.
 */
function planTop(ports: MenuPorts, onItem: ReadonlyMap<string, PlannedAction>): PlannedAction[] {
    // A meeting note's top items are its own: a slot it leaves free is not filled with what any note offers (summarize, enhance).
    const order = MENU_FACTS.filter((f) => ports.facts.has(f) && !(f === 'note' && ports.facts.has('meeting'))).flatMap((f) => (f === 'meeting' && onItem.has('file-note') ? TOP_MEETING_WITH_FILING : TOP_ACTIONS[f] ?? []));
    const rank = (id: string): number => {
        const i = CURSOR_ORDER.indexOf(id);
        if (i >= 0) return i;
        const j = order.indexOf(id);
        return CURSOR_ORDER.length + (j < 0 ? order.length : j);
    };
    // A meeting note's own items are all cursor items and come first; File this note, offered as a ranked one, joins them when the
    // meeting order with filing applies, so that order is what the menu shows.
    const withFiling = order.includes('file-note');
    const placed = (c: MenuContribution): boolean => c.priority === 'cursor' || (withFiling && c.id === 'file-note');
    const cursor = ports.contributions.filter(placed).sort((a, b) => rank(a.id) - rank(b.id));
    const declared = order.flatMap((id) => onItem.get(id) ?? []);
    const top = new Map<string, PlannedAction>();
    for (const a of [...cursor, ...declared, ...ports.contributions]) if (!top.has(a.id)) top.set(a.id, a);
    return [...top.values()].slice(0, MENU_TOP_MAX);
}

/** Promoted actions lead their group in the same order; the rest keep registry order. */
const PROMOTED = [...new Set([...MENU_FACTS.flatMap((f) => TOP_ACTIONS[f] ?? []), ...TOP_MEETING_WITH_FILING])];
const promotedRank = (a: PlannedAction): number => { const i = PROMOTED.indexOf(a.id); return i < 0 ? PROMOTED.length : i; };

export function planMenu(live: MenuPorts, defs: readonly ActionDef[] = ACTIONS): MenuPlan {
    // A provider registered while its feature was on stays until the reload, so what it offers is
    // checked here too. An id that is no registry action (highlight, protect folder) is its provider's to decide.
    const byId = new Map(defs.map((d) => [d.id, d]));
    const ports: MenuPorts = {
        ...live,
        contributions: live.contributions.filter((c) => { const def = byId.get(c.id); return !def || live.offered(def); }),
    };
    const resolved = defs.flatMap((def) => {
        const menu = menuOf(def);
        const r = menu ? resolveAction(def, menu, ports) : null;
        return menu && r ? [{ ...r, menu }] : [];
    });
    const onMeeting = ports.facts.has('meeting');
    const groups = MENU_GROUPS.flatMap(({ id, icon }) => {
        // On a meeting note the Meetings group is about this meeting, then what starts a new one. An action that would turn the open note
        // itself into minutes stays out: this note already is them.
        const mine = resolved.filter((r) => r.menu.group === id && !(onMeeting && id === 'meetings' && r.onItem && !r.menu.on?.includes('meeting')));
        if (mine.length === 0) return [];
        const onItem = mine.filter((r) => r.onItem).map((r) => r.action).sort((a, b) => promotedRank(a) - promotedRank(b));
        return [{ id, icon, onItem, anywhere: mine.filter((r) => !r.onItem).map((r) => r.action) }];
    });
    return { top: planTop(ports, new Map(resolved.filter((r) => r.onItem).map((r) => [r.action.id, r.action]))), groups };
}
