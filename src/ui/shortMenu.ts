/**
 * The short menu of one clicked thing: at most five rows with the next step first, up to two of the person's own stars, and the way to
 * everything else. Decides the rows; `pluginMenu.ts` draws them, as a submenu on a computer and as a sheet on a phone or tablet.
 */
import type { NoteKind } from '../core/noteKind';
import { lowerFirst } from '../utils/smallHelpers';
import type { MenuPlan, PlannedAction } from './menuPlan';

export const MAX_STARS = 2;

export interface MenuRow {
    readonly kind: 'action' | 'next' | 'computer' | 'offer' | 'star' | 'more' | 'waiting';
    readonly id: string;
    readonly title: string;
    readonly icon: string;
    readonly run: () => void | Promise<void>;
    readonly opens?: true;
    /** It is no row of the short menu. */
    readonly rest?: true;
}

export type MoreKey = 'note' | 'meeting' | 'pdf' | 'picture' | 'sound' | 'folder' | 'files' | 'text' | 'file';

export interface ShortMenuText {
    readonly onComputer: string;
    readonly nextStep: string;
    readonly turnOn: string;
    readonly setUp: string;
    readonly more: Readonly<Record<MoreKey, string>>;
    readonly allActions: string;
    readonly waiting: string;
}

export type MenuOfferRow = NonNullable<MenuPlan['offer']>;

export interface ShortMenuInput {
    readonly touch: boolean;
    readonly text: ShortMenuText;
    /** The person's own stars, in their order. */
    readonly stars: readonly string[];
    readonly waiting: { readonly count: number; readonly open: () => void } | null;
    readonly openAll: () => void;
    readonly tellComputer: (title: string) => void;
    readonly openOffer: (offer: MenuOfferRow) => void;
}

const MORE_OF: Partial<Record<NoteKind, MoreKey>> = { marked: 'text', files: 'files', folder: 'folder', picture: 'picture', pdf: 'pdf', sound: 'sound', canvas: 'file', other: 'file', meeting: 'meeting' };

const plain = (a: PlannedAction, kind: MenuRow['kind'], icon = a.icon): MenuRow => ({ kind, id: a.id, title: a.title, icon, run: a.run, ...(a.opens ? { opens: true as const } : {}) });

/** The rows that are about the clicked thing; the full window starts with the same ones. */
export function shortRows(plan: MenuPlan, input: ShortMenuInput): MenuRow[] {
    const { text } = input;
    const filled = (pattern: string, action: string): string => pattern.replace('{action}', () => action);
    return [
        ...plan.elsewhere.map(({ id, title }): MenuRow => ({ kind: 'computer', id, title: filled(text.onComputer, lowerFirst(title)), icon: 'monitor', run: () => input.tellComputer(title) })),
        ...(plan.offer ? [{ kind: 'offer' as const, id: plan.offer.id, title: filled(plan.offer.missing === 'off' ? text.turnOn : text.setUp, plan.offer.title), icon: 'power', run: openOffer(plan.offer, input) }] : []),
        ...plan.top.map((a) => plan.next.includes(a.id) ? { ...plain(a, 'next'), title: filled(text.nextStep, lowerFirst(a.title)) } : plain(a, 'action')),
    ];
}

const openOffer = (offer: MenuOfferRow, input: ShortMenuInput) => (): void => input.openOffer(offer);

/** What the full window lists for the clicked thing: the same rows, then everything else that fits it. */
export const windowRows = (plan: MenuPlan, input: ShortMenuInput): MenuRow[] => [...shortRows(plan, input), ...plan.more.map((a) => ({ ...plain(a, 'action'), rest: true as const }))];

/** The rows, and below the line the stars, the way to the rest, and on touch what waits in all notes. */
export function shortMenu(plan: MenuPlan, input: ShortMenuInput): { readonly rows: readonly MenuRow[]; readonly tail: readonly MenuRow[] } {
    const { text } = input;
    const stars = [...new Set(input.stars)].flatMap((id) => plan.more.filter((a) => a.id === id)).slice(0, MAX_STARS);
    const rest = plan.more.length > stars.length;
    const all: MenuRow = { kind: 'more', id: 'more', title: rest ? text.more[MORE_OF[plan.kind] ?? 'note'] : text.allActions, icon: 'layout-list', run: input.openAll };
    const waiting = input.touch && input.waiting && input.waiting.count > 0
        ? [{ kind: 'waiting' as const, id: 'waiting', title: text.waiting.replace('{count}', String(input.waiting.count)), icon: 'list-todo', run: input.waiting.open }] : [];
    return { rows: shortRows(plan, input), tail: [...stars.map((a) => plain(a, 'star', 'star')), all, ...waiting] };
}
