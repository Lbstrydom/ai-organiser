/**
 * The one reader of the kind prefix of a stored sweep line: `Waiting for <name>: `, the older `Waiting: `, `Project: ` and `Someday: `. The
 * report reader, the name extraction, the routing of a record written before `kind` was stored and the legacy identity keys all take their
 * answer from here, so a change to the form is made once. Tolerant by design: the keyword in any case, spaces around the colon and the words
 * (a line someone retyped by hand still reads as what it was meant to be); every line this plugin ever wrote reads as it did.
 */
import type { SweepItemKind } from '../prompts/sweepPrompts';

/** Longest name between `Waiting for` and the colon that is still taken as a name */
export const MAX_FORM_NAME = 200;

// The name runs to the first colon that is followed by a space or the end: a colon inside a name ("a:b") belongs to it.
const NAME = `(?:(?!:(?:\\s|$))[^\\n]){1,${MAX_FORM_NAME}}?`;
const FORM = new RegExp(`^\\s*(?:waiting\\s+for\\s+(${NAME})\\s*:(?=\\s|$)|(waiting|project|someday)\\s*:)\\s*`, 'i');

export interface SweepLineForm {
    kind: SweepItemKind;
    /** The name as written between `Waiting for` and the colon, trimmed; null for `Waiting:`, for every other kind and for an empty name */
    name: string | null;
    /** The text after the prefix; the whole text for a line with none */
    body: string;
}

export function parseSweepLine(text: string): SweepLineForm {
    const m = FORM.exec(text);
    if (!m) return { kind: 'next_action', name: null, body: text };
    const word = m[2]?.toLowerCase();
    const kind: SweepItemKind = m[1] !== undefined || word === 'waiting' ? 'waiting_for' : word === 'project' ? 'project' : 'someday_maybe';
    const name = m[1]?.trim();
    return { kind, name: name ? name : null, body: text.slice(m[0].length) };
}
