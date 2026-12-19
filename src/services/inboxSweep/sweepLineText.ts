/**
 * The words of one item as the review writes them into the report and the task title. A waiting item with a name carries the name in the
 * form the meeting actions use (`Waiting for <name>: <text>`) only while the weekly rhythm is on and the name reads back exactly from the line
 * the report will hold; otherwise, and for every other kind, the line is what it always was.
 */
import type { SweepItemKind } from '../prompts/sweepPrompts';
import { sanitizeInline, waitingNameOf } from './sweepReport';

const PREFIX: Record<SweepItemKind, string> = { next_action: '', waiting_for: 'Waiting: ', project: 'Project: ', someday_maybe: 'Someday: ' };

export const MAX_WAITING_NAME = 60;

export interface SweepLineItem { kind: SweepItemKind; text: string; waitingOn?: string }

/** Does this name come back unchanged from the line the report will hold? */
export function nameReadsBack(name: string, text: string): boolean {
    const clean = name.trim();
    if (clean === '' || clean.length > MAX_WAITING_NAME || clean.includes(': ') || /[\r\n[\]\\|]/.test(clean)) return false;
    return waitingNameOf(sanitizeInline(`Waiting for ${clean}: ${text}`)) === clean;
}

export function sweepLineText(item: SweepLineItem, nameOn: boolean): string {
    const text = item.text.trim();
    if (nameOn && item.kind === 'waiting_for' && item.waitingOn && nameReadsBack(item.waitingOn, text)) return `Waiting for ${item.waitingOn.trim()}: ${text}`;
    return `${PREFIX[item.kind]}${text}${item.kind === 'waiting_for' && item.waitingOn ? ` (${item.waitingOn})` : ''}`;
}
