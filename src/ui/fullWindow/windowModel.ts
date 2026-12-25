/**
 * What the full window can show, made once for each opening from the action registry: every action as one row object, the rows of the thing the
 * window was opened for, and the guided jobs. `pages.ts` arranges them by place, `commandPickerViewModel.ts` searches them, and
 * `CommandPickerModal.ts` draws both. No DOM and no Obsidian here.
 */
import type { Translations } from '../../i18n/types';
import type { FeatureId } from '../../core/features';
import type { WorkflowStage } from '../../core/workflowStages';
import type { PlaceId } from '../../core/settingsPlaces';
import type { AIOrganiserSettings } from '../../core/settings';
import { ACTIONS, ACTION_BY_ID, actionListed, type ActionDef, type OwnSettings, type RequirementKind } from '../../core/actionRegistry';
import { actionFeatureOn } from '../../core/actionAvailability';
import { entryOfAction } from '../../core/actionEntries';
import { menuNamesOf } from '../../core/menuNames';
import { legacyHomeAliases } from '../modals/pickerRequirements';
import { sentences } from '../../utils/smallHelpers';
import type { GuideEntry, GuideItemId } from '../../services/guide/featureGuide';

/** One thing that can be chosen: an action, or a row of the window itself. */
export interface PickerCommand {
    id: string;
    name: string;
    icon: string;
    description?: string;
    /** Every word that finds it. */
    aliases?: readonly string[];
    /** Of the aliases, those that name this action; the others (its stage, its place, old homes) count only when nothing else is found. */
    words?: readonly string[];
    callback: () => void | Promise<void>;
    /** Owning feature. Every action has one. */
    feature?: FeatureId;
    stage?: WorkflowStage;
    requires?: RequirementKind;
    /** 'desktop' when the command exists only in the desktop app: on a phone or tablet the row says so and never runs. */
    platform?: 'desktop';
    anyOfFeatures?: readonly FeatureId[];
    alsoRequiresFeatures?: readonly FeatureId[];
    /** Its feature is off now: choosing it opens the window that turns it on, and the command never runs. */
    readonly featureOff?: boolean;
    /** The same, asked at the moment it is chosen. */
    readonly isOff?: () => boolean;
    /** Its own setting hides it now. Only a star the person set still shows it, and it cannot run. */
    readonly hidden?: true;
    /** A row for the thing the window was opened for: the caller already checked that it is ready for it. */
    contextItem?: true;
    /** The action whose row this one replaces in the search: while the window is about a note or file, that action works on it too. */
    sameAs?: string;
    /** Not in the search: it offers what its action still needs, and the row of that action says so there. */
    unsearched?: true;
    /** No menu offers it, only the search: it comes after one that a menu does offer. */
    rare?: true;
    /** A set-up action or a tool: the search lists it with the settings. */
    setupItem?: true;
    /** It works on one kind of note, and the note this window was opened for is another. Choosing it still asks the action, which knows best. */
    otherKind?: true;
    /** What its AI still needs, or null. `open` shows what is missing in place of a run that would fail. */
    ai?: { readonly need: () => string | null; readonly open: () => void };
    /** A guided job: it opens the job window, which checks its own prerequisites. */
    jobItem?: true;
    /** What it still needs, on a line of its own. */
    need?: string;
    /** What choosing it does, drawn as a button at the end of the row. */
    does?: string;
    /** The window stays open when it is chosen. */
    stays?: true;
}

/** One row for the thing the window was opened for: already checked by the caller, run as given. */
export interface PickerContextItem {
    /** It cannot run yet: something has to be turned on or set up, or it needs the computer. */
    readonly missing?: true;
    /** It is none of the rows of the short menu. */
    readonly rest?: true;
    readonly id: string;
    readonly title: string;
    readonly icon: string;
    readonly run: () => void;
    /** Said after the action's own description, such as that the note is opened first. */
    readonly note?: string;
}

/** What the window is about. */
export type ContextKind = keyof Translations['pluginMenu']['forThis'];
export interface WindowContext { readonly kind: ContextKind; readonly label: string; readonly items: readonly PickerContextItem[] }

export interface WindowInput {
    readonly t: Translations;
    readonly execute: (commandId: string) => void;
    /** For the favourites, read when a page is made, and for actions behind a setting of their own. */
    readonly settings: OwnSettings & Partial<Pick<AIOrganiserSettings, 'pickerPinnedCommandIds'>>;
    /** Omitted = every feature is on. */
    readonly isEnabled?: (feature: FeatureId) => boolean;
    readonly isMobile?: boolean;
    /** Called instead of running the command when the action of an off feature is chosen. */
    readonly onActivate?: (actionId: string) => void;
    readonly jobs?: readonly { readonly id: string; readonly title: string; readonly desc: string; readonly icon: string }[];
    readonly onJob?: (jobId: string) => void;
    readonly guide?: () => GuidePage;
    /** The way to have one thing of the guide, step by step. */
    readonly onSetUp?: (id: GuideItemId) => void;
    /** Omitted = nothing is open. */
    readonly context?: WindowContext;
    /** What the AI of an action still needs (null: nothing, or not known), and the window that says so. */
    readonly aiNeed?: (actionId: string) => string | null;
    readonly onAiNeed?: (actionId: string) => void;
}

/** What "More you can do" is made of: the shared list, and which of it fits the notes. */
export interface GuidePage { readonly entries: readonly GuideEntry[]; readonly fits: ReadonlySet<GuideItemId> }

export interface WindowModel {
    /** Asked when the page is shown, never when the window opens. */
    readonly guide: () => GuidePage;
    readonly onSetUp: (id: GuideItemId) => void;
    readonly t: Translations;
    readonly settings: WindowInput['settings'];
    readonly isMobile: boolean;
    /** Every action of the registry. */
    readonly actions: ReadonlyMap<string, PickerCommand>;
    readonly context: { readonly kind: ContextKind; readonly label: string; readonly rows: readonly ContextRow[] } | null;
    readonly jobs: readonly PickerCommand[];
    /** Its own setting, if it has one, shows it. */
    readonly listed: (actionId: string) => boolean;
    /** Listed, and its feature is on. */
    readonly on: (actionId: string) => boolean;
    /** The same, and it exists on this device. */
    readonly usable: (actionId: string) => boolean;
}

export interface ContextRow {
    readonly command: PickerCommand;
    readonly place: PlaceId;
    /** The action a star on this row belongs to. */
    readonly star?: string;
    readonly rest: boolean;
}

/** Items of a feature that are no action of the registry stand with the notes, except these. */
const OTHER_PLACES: Readonly<Record<string, PlaceId>> = { 'ask-ai-selection': 'ask', 'protect-folder': 'files' };

export function placeOfAction(id: string): PlaceId {
    return entryOfAction(id)?.place ?? OTHER_PLACES[id] ?? 'notes';
}

function actionRow(def: ActionDef, input: WindowInput, isEnabled: (feature: FeatureId) => boolean): PickerCommand {
    const { t, aiNeed, onAiNeed } = input;
    const words = [...(def.synonymKeys ?? []).map((k) => t.commands[k]), ...(def.synonyms ?? []), ...menuNamesOf(t, def.id)];
    const off = (): boolean => !actionFeatureOn(def, isEnabled);
    const entry = entryOfAction(def.id);
    return {
        id: def.id,
        name: t.commands[def.labelKey],
        icon: def.icon,
        feature: def.feature,
        stage: def.stage,
        // The rows show what was on when the window opened. Asked again when one is chosen: that may have changed since
        callback: () => (off() ? input.onActivate?.(def.id) : input.execute(`ai-organiser:${def.id}`)),
        featureOff: off(),
        isOff: off,
        ...(actionListed(def, input.settings) ? {} : { hidden: true as const }),
        requires: def.requires,
        description: t.modals.commandPicker.descriptions[def.descKey] || def.descFallback,
        words,
        aliases: [...words, ...(def.legacyHomes ?? []).flatMap(legacyHomeAliases), t.workflowStages[def.stage], ...(entry ? [t.settingsPages.pages[entry.place].name] : [])],
        ...(def.kind === 'daily' ? {} : { setupItem: true as const }),
        ...(def.menu === 'search-only' ? { rare: true as const } : {}),
        ...(def.platform ? { platform: def.platform } : {}),
        ...(def.anyOfFeatures ? { anyOfFeatures: def.anyOfFeatures } : {}),
        ...(def.alsoRequiresFeatures ? { alsoRequiresFeatures: def.alsoRequiresFeatures } : {}),
        ...(aiNeed && onAiNeed ? { ai: { need: () => aiNeed(def.id), open: () => onAiNeed(def.id) } } : {}),
    };
}

function contextRow(item: PickerContextItem, actions: ReadonlyMap<string, PickerCommand>): ContextRow {
    const leaf = actions.get(item.id);
    const description = sentences([leaf?.description, item.note]);
    return {
        place: placeOfAction(item.id),
        rest: item.rest === true,
        ...(leaf && !item.missing ? { star: item.id } : {}),
        command: {
            id: `context:${item.id}`,
            name: item.title,
            icon: item.icon,
            callback: item.run,
            contextItem: true,
            ...(leaf ? { feature: leaf.feature, stage: leaf.stage } : {}),
            ...(description ? { description } : {}),
            // Its name everywhere else finds it too
            ...(leaf ? { words: [leaf.name, ...(leaf.words ?? [])], aliases: leaf.aliases ?? [], sameAs: leaf.id } : {}),
            // One that is missing something says so itself when it is chosen, the first thing first
            ...(leaf?.ai && !item.missing ? { ai: leaf.ai } : {}),
            ...(item.missing && leaf ? { unsearched: true as const } : {}),
        },
    };
}

export function buildWindow(input: WindowInput): WindowModel {
    const isEnabled = input.isEnabled ?? (() => true);
    const actions = new Map(ACTIONS.map((def) => [def.id, actionRow(def, input, isEnabled)] as const));
    const shown = new Set(input.context?.items.map((i) => i.id));
    for (const { id, menu, requires } of ACTIONS) {
        // One that needs no open note finds its own ("Name the speakers" lists the meetings that wait)
        const oneKind = requires !== 'none' && typeof menu === 'object' && menu.scope === 'item' && menu.on !== undefined && !menu.on.includes('note');
        if (shown.size > 0 && oneKind && !shown.has(id)) actions.get(id)!.otherKind = true;
    }
    const listed = (id: string): boolean => { const def = ACTION_BY_ID.get(id); return def !== undefined && actionListed(def, input.settings); };
    const on = (id: string): boolean => listed(id) && !actions.get(id)?.featureOff;
    const { context } = input;
    return {
        t: input.t,
        settings: input.settings,
        guide: input.guide ?? (() => ({ entries: [], fits: new Set() })),
        onSetUp: (id) => input.onSetUp?.(id),
        isMobile: input.isMobile === true,
        actions,
        context: context ? { kind: context.kind, label: context.label, rows: context.items.map((item) => contextRow(item, actions)) } : null,
        jobs: (input.jobs ?? []).map((j) => ({ id: `job:${j.id}`, name: j.title, icon: j.icon, description: j.desc, callback: () => input.onJob?.(j.id), jobItem: true as const })),
        listed,
        on,
        usable: (id) => on(id) && !(input.isMobile && actions.get(id)?.platform === 'desktop'),
    };
}

/** What can be a favourite: every action that these settings show, by name. */
export function actionChoices(t: Translations, settings: OwnSettings): { readonly id: string; readonly name: string }[] {
    return ACTIONS.filter((a) => actionListed(a, settings)).map((a) => ({ id: a.id, name: t.commands[a.labelKey] })).sort((a, b) => a.name.localeCompare(b.name));
}
