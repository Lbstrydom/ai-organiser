/**
 * The pages of the full window: which rows stand on each, in which order and under which name. The order never changes: this note, the
 * favourites, the eight places of the settings, what can be turned on, the settings. Pure: `CommandPickerModal.ts` draws the rows and runs them.
 */
import { PLACES, type PlaceId } from '../../core/settingsPlaces';
import { GUIDE_ACTION, allFormsOf, entriesOf, entryById, formsNow, type ActionEntry } from '../../core/actionEntries';
import { TO_START_ELSE, TO_START_WITH, favouriteIds } from '../../core/favourites';
import { featureToActivate } from '../../services/featureActivation';
import { sentences } from '../../utils/smallHelpers';
import { guideStatus, type GuideEntry, type GuideItemId } from '../../services/guide/featureGuide';
import { FIRST_ACTION } from '../../services/guide/setUpSteps';
import type { ContextRow, PickerCommand, WindowModel } from './windowModel';

/** `home` is what a narrow window opens with; `more` is the rest of its rows for the open thing. */
export type PageId = 'home' | 'note' | 'more' | 'favourites' | `place:${PlaceId}` | `entry:${string}` | 'off' | 'jobs';

export interface WindowRow {
    readonly command: PickerCommand;
    /** It opens this page and runs nothing. */
    readonly go?: PageId;
    /** The action its star belongs to; without one the row has no star. */
    readonly star?: string;
    /** The place it is from, where rows of several places stand together. */
    readonly from?: string;
}

export interface WindowPart {
    readonly title: string | null;
    readonly rows: readonly WindowRow[];
    /** Said in place of rows. */
    readonly text?: string;
}

const noop = (): void => {};
const row = (command: PickerCommand): WindowRow => ({ command, ...(command.featureOff ? {} : { star: command.id }) });
const pageRow = (go: PageId, name: string, icon: string, description?: string): WindowRow => ({ go, command: { id: `page:${go}`, name, icon, callback: noop, ...(description ? { description } : {}) } });
const some = (title: string | null, rows: readonly WindowRow[]): WindowPart[] => (rows.length > 0 ? [{ title, rows }] : []);

export function placeName(m: WindowModel, id: PlaceId): string {
    return m.t.settingsPages.pages[id].name;
}

export function entryName(m: WindowModel, entry: ActionEntry): string {
    return m.t.pluginMenu.entries[entry.id] ?? m.actions.get(entry.forms[0])!.name;
}

export function pageName(m: WindowModel, page: PageId): string {
    const w = m.t.pluginMenu.window;
    if (page.startsWith('place:')) return placeName(m, page.slice('place:'.length) as PlaceId);
    if (page.startsWith('entry:')) { const entry = entryById(page.slice('entry:'.length)); return entry ? entryName(m, entry) : ''; }
    switch (page) {
        case 'home': return m.t.modals.commandPicker.title;
        case 'note': return m.t.pluginMenu.forThis[m.context?.kind ?? 'note'];
        case 'more': return w.everythingElse;
        case 'favourites': return w.favourites;
        case 'off': return w.moreYouCanDo;
        default: return w.jobs;
    }
}

/** The pages beside a wide window, in their order. */
export const NAV_PAGES: readonly { readonly page: PageId; readonly icon: string }[] = [
    { page: 'note', icon: 'crosshair' }, { page: 'favourites', icon: 'star' },
    ...PLACES.map((p) => ({ page: `place:${p.id}` as const, icon: p.icon })),
    { page: 'off', icon: 'circle-plus' },
];

/** Where the window opens. */
export function startPage(m: WindowModel, narrow: boolean): PageId {
    if (narrow) return 'home';
    return m.context ? 'note' : 'favourites';
}

export function pageRows(page: PageId, m: WindowModel): WindowPart[] {
    if (page.startsWith('place:')) return placeRows(m, page.slice('place:'.length) as PlaceId);
    if (page.startsWith('entry:')) return entryRows(m, page.slice('entry:'.length));
    switch (page) {
        case 'home': return homeRows(m);
        case 'note': return [...noteRows(m), ...(m.context?.rows.length ? restRows(m) : favouriteRows(m))];
        case 'more': return restRows(m);
        case 'favourites': return favouriteRows(m);
        case 'off': return guideRows(m);
        default: return some(null, m.jobs.map((command) => ({ command })));
    }
}

const contextRows = (rows: readonly ContextRow[]): WindowRow[] => rows.map(({ command, star }) => ({ command, ...(star ? { star } : {}) }));

/** The rows of the short menu, in the same order and with the same names. */
function noteRows(m: WindowModel): WindowPart[] {
    const w = m.t.pluginMenu.window;
    if (!m.context) return [{ title: m.t.pluginMenu.forThis.note, rows: [], text: w.openFirst }];
    const title = m.t.modals.commandPicker.contextFor.replace('{name}', () => m.context!.label);
    if (m.context.rows.length === 0) return [{ title, rows: [], text: w.nothingForThis }];
    return some(title, contextRows(m.context.rows.filter((r) => !r.rest)));
}

function restRows(m: WindowModel): WindowPart[] {
    const rest = m.context?.rows.filter((r) => r.rest) ?? [];
    return PLACES.flatMap((p) => some(placeName(m, p.id), contextRows(rest.filter((r) => r.place === p.id))));
}

/** One row for each stored action, also one that cannot be used now: it keeps its star, so that it can be taken off. */
function favouriteRows(m: WindowModel): WindowPart[] {
    const w = m.t.pluginMenu.window;
    const own = favouriteIds(m.settings).flatMap((id) => { const c = m.actions.get(id); return c ? [{ command: c.featureOff ? offCommand(m, c) : c, star: id }] : []; });
    if (own.length > 0) return [{ title: w.favourites, rows: own }];
    const start = TO_START_WITH.filter(m.usable);
    return some(w.toStartWith, (start.length > 0 ? start : [TO_START_ELSE].filter(m.on)).map((id) => row(m.actions.get(id)!)));
}

function homeRows(m: WindowModel): WindowPart[] {
    const w = m.t.pluginMenu.window;
    const [first, ...others] = noteRows(m);
    const rest = m.context?.rows.filter((r) => r.rest).length ?? 0;
    const more = rest > 0 ? [pageRow('more', `${w.everythingElse} (${rest})`, 'layout-list')] : [];
    return [
        ...(first ? [{ ...first, rows: [...first.rows, ...more] }] : some(null, more)), ...others,
        ...favouriteRows(m),
        { title: w.allActions, rows: PLACES.map((p) => pageRow(`place:${p.id}`, placeName(m, p.id), p.icon, m.t.settingsPages.pages[p.id].desc)) },
        { title: null, rows: [pageRow('off', w.moreYouCanDo, 'circle-plus'), settingsRow(m)] },
    ];
}

/** The shell knows what it opens. */
export const SETTINGS_ROW = 'open-settings';
const settingsRow = (m: WindowModel): WindowRow => ({ command: { id: SETTINGS_ROW, name: m.t.modals.commandPicker.categorySettings, icon: 'settings', callback: noop } });

/** What works, what is turned off, and the set-up. */
function placeRows(m: WindowModel, id: PlaceId): WindowPart[] {
    const w = m.t.pluginMenu.window;
    const works = (part: ActionEntry['part']): WindowRow[] => entriesOf(id).filter((e) => e.part === part).flatMap((e) => entryRow(m, e));
    return [...some(null, works('daily')), ...some(w.alsoHere, offRows(m, id)), ...some(w.setUp, works('setup'))];
}

/** The forms to offer: what can be used here, then what is on but needs the computer. */
function offered(m: WindowModel, entry: ActionEntry): readonly string[] {
    const here = formsNow(entry, m.usable);
    const elsewhere = formsNow(entry, m.on).filter((id) => !m.usable(id));
    return here.length > 0 ? [...here, ...elsewhere] : elsewhere.slice(0, 1);
}

function entryRow(m: WindowModel, entry: ActionEntry): WindowRow[] {
    const forms = offered(m, entry);
    if (forms.length > 1) return [pageRow(`entry:${entry.id}`, entryName(m, entry), m.actions.get(entry.forms[0])!.icon, forms.map((id) => formName(m, id)).join(' · '))];
    return forms.map((id) => {
        const command = m.actions.get(id)!;
        // The name of the entry promises what its main form does
        return id === entry.forms[0] ? { ...row(command), command: named(command, entryName(m, entry)) } : row(command);
    });
}

/** The same action under another name; its feature is still asked when it is chosen. */
const named = (command: PickerCommand, name: string): PickerCommand => (name === command.name ? command : { ...command, name });

function entryRows(m: WindowModel, id: string): WindowPart[] {
    const entry = entryById(id);
    if (!entry) return [];
    return some(null, offered(m, entry).map((form) => { const c = m.actions.get(form)!; return { ...row(c), command: named(c, formName(m, form)) }; }));
}

/** The short name of a form, under the name of its entry. */
const formName = (m: WindowModel, id: string): string => m.t.pluginMenu.forms[id] ?? m.actions.get(id)!.name;

/** What of a place is turned off: one row for each feature of an entry, and its set-up only when no other row turns that feature on. */
function offRows(m: WindowModel, id: PlaceId): WindowRow[] {
    const offered = new Set<string>();
    const rows: WindowRow[] = [];
    for (const entry of entriesOf(id)) {
        const listed = allFormsOf(entry).filter(m.listed);
        const none = !listed.some(m.on);
        const own = new Set<string>();
        for (const form of listed.filter((f) => !m.on(f))) {
            const feature = featureToActivate(form);
            if (feature === null || own.has(feature) || (entry.part === 'setup' && offered.has(feature))) continue;
            const command = m.actions.get(form)!;
            rows.push({ command: offCommand(m, none && own.size === 0 ? named(command, entryName(m, entry)) : command) });
            own.add(feature);
        }
        own.forEach((f) => offered.add(f));
    }
    return rows;
}

/** Where the things of the guide stand that are no card of a place. */
const GUIDE_PLACES: Readonly<Partial<Record<GuideItemId, PlaceId>>> = { 'visual-search': 'ask', 'folder-holds': 'files', 'note-filing': 'tasks', 'weekly-rhythm': 'tasks' };
const FITS_SHOWN = 3;

export function placeOfGuide({ id, featureId }: GuideEntry): PlaceId | undefined {
    return GUIDE_PLACES[id] ?? PLACES.find((p) => p.cards.some((c) => c.feature === featureId))?.id;
}

/** The guide note, then each thing that is off or still needs something: what fits the notes first, the rest by place. */
function guideRows(m: WindowModel): WindowPart[] {
    const { entries, fits } = m.guide();
    const open = entries.filter((e) => !e.on || e.needs.length > 0);
    const first = open.filter((e) => fits.has(e.id) && !(e.computerOnly && m.isMobile)).slice(0, FITS_SHOWN);
    const rest = open.filter((e) => !first.includes(e));
    const rows = (of: readonly GuideEntry[]): WindowRow[] => of.map((e) => ({ command: guideCommand(m, e) }));
    return [
        ...some(null, [row(m.actions.get(GUIDE_ACTION)!)]),
        ...some(m.t.guide.setUp.fits, rows(first)),
        ...PLACES.flatMap((p) => some(placeName(m, p.id), rows(rest.filter((e) => placeOfGuide(e) === p.id)))),
        ...(open.length > 0 ? [] : [{ title: null, rows: [], text: m.t.pluginMenu.window.allOn }]),
    ];
}

function guideCommand(m: WindowModel, e: GuideEntry): PickerCommand {
    const action = FIRST_ACTION[e.id];
    const elsewhere = e.computerOnly && m.isMobile;
    return {
        id: `guide:${e.id}`, name: e.name, icon: GUIDE_ICONS[e.id] ?? (action ? m.actions.get(action)!.icon : 'circle-plus'),
        description: e.sentence, need: guideStatus(m.t, e), callback: () => m.onSetUp(e.id),
        ...(elsewhere ? { platform: 'desktop' as const } : { does: m.t.guide.setUp.setUp }),
    };
}
const GUIDE_ICONS: Readonly<Partial<Record<GuideItemId, string>>> = { 'cloud-offload': 'cloud-upload', 'folder-holds': 'lock', pdf: 'file-text', youtube: 'video', 'visual-search': 'image' };

/** An action of a feature that is off says what it takes to have it. */
export function offCommand(m: WindowModel, command: PickerCommand): PickerCommand {
    const cp = m.t.modals.commandPicker;
    const feature = featureToActivate(command.id);
    return { ...command, description: sentences([command.description, feature ? cp.turnsOn.replace('{feature}', () => m.t.features[feature].label) : null,
        command.platform === 'desktop' && m.isMobile ? cp.requiresReasonDesktop : command.ai?.need()]) };
}
