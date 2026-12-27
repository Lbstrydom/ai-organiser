/**
 * The one owned `<!-- aio:names-waiting -->` block on a recording that waits for its speakers' names: a short line and a link that opens the
 * naming window for that note. Pure. Found by the shared owned-block grammar. It is part of `meetingNamesFirst`: with that off, none is
 * written, and a note without the block is returned as the very same string.
 */
import { ok, type Result } from '../../core/result';
import { findMarkedBlock, replaceMarkedBlock, type BlockMarkers } from '../../utils/ownedBlock';

export const NAMES_WAITING_START = '<!-- aio:names-waiting -->';
export const NAMES_WAITING_END = '<!-- /aio:names-waiting -->';
export const NAMES_LINK_ACTION = 'ai-organiser-name-speakers';
export const NAMES_WAITING_MARKERS: BlockMarkers = { start: NAMES_WAITING_START, end: NAMES_WAITING_END, nestedPrefixes: ['<!-- aio:', '<!-- /aio:'] };

/** The text the person reads: what to do, nothing about how it works. */
export const NAMES_WAITING_TEXT = 'Transcribed. Name the speakers to get the summary.';
export const NAMES_WAITING_ACTION = 'Name the speakers';

/** Brackets too: the link stands inside a markdown `(…)`, which an unmatched one would end early. */
const part = (s: string): string => encodeURIComponent(s).replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29'));

/** The link of the block: the vault and the meeting's id, which a rename does not change. It only opens the window. */
export const namesLink = (vaultName: string, meetingId: string): string => `obsidian://${NAMES_LINK_ACTION}?vault=${part(vaultName)}&meeting=${part(meetingId)}`;

export const renderNamesWaiting = (vaultName: string, meetingId: string): string =>
    `${NAMES_WAITING_START}\n> ${NAMES_WAITING_TEXT} [${NAMES_WAITING_ACTION}](${namesLink(vaultName, meetingId)})\n${NAMES_WAITING_END}`;

const split = (text: string): { head: string; body: string } => {
    const m = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(text);
    return m ? { head: m[0], body: text.slice(m[0].length) } : { head: '', body: text };
};

/** `damaged`: the markers are there but cannot be read as one block, so nothing is written or taken as gone. */
export const namesWaitingState = (text: string): 'there' | 'gone' | 'damaged' => {
    const f = findMarkedBlock(text, NAMES_WAITING_MARKERS);
    return !f.ok ? 'damaged' : f.value === null ? 'gone' : 'there';
};

/**
 * The note with the block at the top of its body: replaced where it is, otherwise right below the first heading (or first in the body).
 * `err` for a damaged marker, so nothing is written over it.
 */
export function putNamesWaiting(text: string, block: string): Result<string> {
    const found = findMarkedBlock(text, NAMES_WAITING_MARKERS);
    if (!found.ok) return found;
    if (found.value !== null) return replaceMarkedBlock(text, block, NAMES_WAITING_MARKERS);
    return ok(insertAtTop(text, block));
}

/** The note with `block` right below its first heading, or first in its body */
export function insertAtTop(text: string, block: string): string {
    const { head, body } = split(text);
    const lines = body.split('\n');
    const first = lines.findIndex((l) => l.trim() !== '');
    const at = first !== -1 && /^#{1,6}\s+\S/.test(lines[first]) ? first + 1 : first === -1 ? lines.length : first;
    const before = lines.slice(0, at).join('\n');
    const after = lines.slice(at).join('\n').replace(/^(\r?\n)+/, '');
    const joined = `${before}${before === '' || before.endsWith('\n') ? '' : '\n\n'}${block}\n${after === '' ? '' : `\n${after}`}`;
    return head + joined;
}

/** The note without the block (and the blank line it leaves). The same string when there is none or the markers are damaged. */
export function stripNamesWaiting(text: string): string {
    const found = findMarkedBlock(text, NAMES_WAITING_MARKERS);
    if (!found.ok || found.value === null) return text;
    const { start, end } = found.value;
    const tail = text.slice(end).replace(/^\r?\n(\r?\n)?/, '');
    return text.slice(0, start) + tail;
}
