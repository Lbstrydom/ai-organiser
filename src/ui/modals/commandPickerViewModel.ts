/**
 * The search of the full window: what can be found, and in which part of the results it stands. Pure, no DOM and no Obsidian.
 */
import type { FeatureId } from '../../core/features';
import { ACTIONS } from '../../core/actionRegistry';
import { WORKFLOW_STAGES } from '../../core/workflowStages';
import { entryOfAction, heldBy } from '../../core/actionEntries';
import { ActionSearch, type LooseMatch } from '../../core/actionSearch';
import type { PickerCommand, WindowModel } from '../fullWindow/windowModel';
import { placeName, type WindowRow } from '../fullWindow/pages';

/** The parts of the search, in the order they are shown. */
export const SEARCH_PARTS = ['ready', 'notReady', 'off', 'settings'] as const;
export type SearchPart = typeof SEARCH_PARTS[number];

export interface ActionResults {
    readonly parts: Readonly<Record<SearchPart, readonly WindowRow[]>>;
    /** An action has every typed word in its name */
    readonly named: boolean;
    /** Features that a found action would turn on */
    readonly off: ReadonlySet<FeatureId>;
}

/** The action whose row stands for this one. While both are off, one row turns the feature on, and that is the one of the window. */
export function foundAs(m: WindowModel, id: string): string {
    if (m.on(id)) return heldBy(id, m.usable) ?? id;
    const feature = (x: string): string | undefined => m.actions.get(x)?.feature;
    return heldBy(id, (x) => m.listed(x) && !m.on(x) && feature(x) === feature(id)) ?? id;
}

/**
 * Every action once. The row for the open thing stands in place of its action (`sameAs`). An action that the window of another one holds is found
 * as that other one, for as long as that window can be used here. An action behind a setting of its own is not found while that setting is off.
 */
export function searchableRows(m: WindowModel): WindowRow[] {
    const context = (m.context?.rows ?? []).filter((r) => !r.command.unsearched);
    const taken = new Set(context.map((r) => r.command.sameAs));
    const stage = new Map(WORKFLOW_STAGES.map((s, i) => [s, i]));
    const held = (id: string): boolean => foundAs(m, id) !== id;
    /** With the words of the actions that its window holds */
    const whole = (c: PickerCommand, id: string): PickerCommand => {
        const entry = entryOfAction(id);
        const extra = entry?.forms[0] === id ? (entry.within ?? []).filter((w) => held(w) && m.listed(w)).flatMap((w) => { const a = m.actions.get(w)!; return [a.name, ...(a.words ?? [])]; }) : [];
        return extra.length > 0 ? { ...c, words: [...(c.words ?? []), ...extra] } : c;
    };
    const ordered = ACTIONS.map((def, i) => ({ def, i })).sort((a, b) => (stage.get(a.def.stage) ?? 0) - (stage.get(b.def.stage) ?? 0) || a.i - b.i);
    const own = ordered.filter(({ def: { id } }) => m.listed(id) && !taken.has(id) && !held(id)).map(({ def: { id } }) => {
        const command = whole(m.actions.get(id)!, id);
        const entry = entryOfAction(id);
        return { command, ...(command.featureOff ? {} : { star: id }), ...(entry ? { from: placeName(m, entry.place) } : {}) };
    });
    const isOff = (r: WindowRow): boolean => r.command.featureOff === true;
    return [
        ...context.map(({ command, star }) => ({ command: whole(command, command.sameAs ?? ''), ...(star ? { star } : {}), from: m.t.pluginMenu.forThis[m.context!.kind] })),
        ...m.jobs.map((command) => ({ command, from: m.t.pluginMenu.window.jobs })),
        ...own.filter((r) => !isOff(r) && !r.command.setupItem),
        ...own.filter(isOff),
        ...own.filter((r) => !isOff(r) && r.command.setupItem),
    ];
}

/** Made once for an open window: the words of every action are prepared here. */
export function prepareActionSearch(m: WindowModel): ActionSearch<WindowRow> {
    return new ActionSearch(searchableRows(m), ({ command: c }) => ({
        name: c.name,
        words: c.words ?? c.aliases ?? [],
        more: [c.description ?? '', ...(c.aliases ?? [])],
    }), ({ command: c }) => (c.contextItem ? 4 : c.rare ? -1 : 0));
}

/** What a typed text finds: first what can run, then what is not ready, then what is turned off, then set-up and tools. */
export function searchActions(search: ActionSearch<WindowRow>, query: string, loose: LooseMatch | null, isReady: (command: PickerCommand) => boolean): ActionResults {
    const parts: Record<SearchPart, WindowRow[]> = { ready: [], notReady: [], off: [], settings: [] };
    const found = search.find(query, loose);
    const off = new Set<FeatureId>();
    for (const { item } of found) {
        const c = item.command;
        if (c.featureOff) {
            parts.off.push(item);
            if (c.feature) off.add(c.feature);
        } else if (c.setupItem) parts.settings.push(item);
        else parts[isReady(c) ? 'ready' : 'notReady'].push(item);
    }
    // Set-up and tools last here too
    parts.off.sort((a, b) => Number(!!a.command.setupItem) - Number(!!b.command.setupItem));
    return { parts, named: found.some((f) => f.named), off };
}
