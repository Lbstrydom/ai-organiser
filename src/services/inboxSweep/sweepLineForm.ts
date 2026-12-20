/**
 * The one reader of the kind prefix of a stored sweep line: `Waiting for <name>: `, the older `Waiting: `, `Project: ` and `Someday: `. The
 * report reader, the name extraction, the routing of a record written before `kind` was stored and the legacy identity keys all take their
 * answer from here, so a change to the form is made once. Tolerant by design: the keyword in any case, spaces around the colon and the words
 * (a line someone retyped by hand still reads as what it was meant to be); every line this plugin ever wrote reads as it did.
 */
import type { SweepItemKind } from '../prompts/sweepPrompts';

/** Longest name between `Waiting for` and the colon that is still taken as a name */
export const MAX_FORM_NAME = 200;

// Read by scanning, never by a pattern with a bounded name between open-ended whitespace (that backtracks without end on a long run of spaces).
const WAITING_FOR = /^\s*waiting\s+for\s+/i;
const KEYWORD = /^\s*(waiting|project|someday)\s*:\s*/i;
const isSpace = (c: string): boolean => c === ' ' || c === '\t' || c === '\r' || c === '\u00a0' || c === '\f' || c === '\v';

/** The name and the rest of a `Waiting for <name>:` line; the name runs to the first colon followed by a space or the end ("a:b" is one name). */
function waitingFor(text: string): { name: string; body: string } | null {
    const lead = WAITING_FOR.exec(text);
    if (!lead) return null;
    const from = lead[0].length;
    for (let i = from; i < text.length; i++) {
        const c = text[i];
        if (c === '\n') return null;
        if (c !== ':') continue;
        if (i + 1 < text.length && !isSpace(text[i + 1]) && text[i + 1] !== '\n') continue;
        const name = text.slice(from, i).replace(/\s+$/, '');
        if (name.length === 0 || name.length > MAX_FORM_NAME) return null;
        return { name, body: text.slice(i + 1).replace(/^\s+/, '') };
    }
    return null;
}

export interface SweepLineForm {
    kind: SweepItemKind;
    /** The name as written between `Waiting for` and the colon, trimmed; null for `Waiting:`, for every other kind and for an empty name */
    name: string | null;
    /** The text after the prefix; the whole text for a line with none */
    body: string;
}

export function parseSweepLine(text: string): SweepLineForm {
    const named = waitingFor(text);
    if (named) return { kind: 'waiting_for', name: named.name.trim() || null, body: named.body };
    const m = KEYWORD.exec(text);
    if (!m) return { kind: 'next_action', name: null, body: text };
    const word = m[1].toLowerCase();
    return { kind: word === 'waiting' ? 'waiting_for' : word === 'project' ? 'project' : 'someday_maybe', name: null, body: text.slice(m[0].length) };
}
