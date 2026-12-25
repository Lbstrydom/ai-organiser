/**
 * The id a meeting action is sent to Google Tasks under (pure). The person's script makes one task per id and answers "that one exists" for an
 * id it knows, also when the task was finished or deleted since. So every device must come to the same id for the same send: it is made from
 * the meeting, the action and which send this is, never at random.
 */
import { sha256Hex } from '../attachmentDuplicateService';
import type { Revision } from './meetingActionsLedger';

const PREFIX = 'ai-organiser meeting action 1';

const hash = (parts: readonly string[]): Promise<string> => sha256Hex(new TextEncoder().encode(JSON.stringify(parts)).buffer);

/** `send`: 1 for the first time the person sends the action, 2 for "Send as new" after that, and so on. The form is the one the script accepts. */
export async function exportIdFor(meetingId: string, blockId: string, send: number): Promise<string> {
    const h = await hash([PREFIX, meetingId, blockId, String(send)]);
    return `aio-${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/** The id a line without one gets, the same on every device. `copy`: which of the equal lines it is, and higher when an id is taken. */
export async function blockIdFor(meetingId: string, line: string, copy: number): Promise<string> {
    const h = await hash([PREFIX, 'line', meetingId, line, String(copy)]);
    return `aio-${parseInt(h.slice(0, 12), 16).toString(36).padStart(6, '0').slice(-6)}`;
}

/** A task with this id is in Google Tasks: it was made, or the script said that the id is taken. */
const taskExists = (r: Revision): boolean => r.state === 'sent' || (r.state === 'failed' && r.code === 'tasks-conflict');

/**
 * Which send comes next for an action, and the id it must have when that is settled already. A send whose outcome is not known (it never left,
 * or another device was sending it) is made again under its own id, so a retry cannot make a second task. Older sends have no number; they
 * count in their order.
 */
export function nextSend(revisions: readonly Revision[]): { send: number; exportId: string | null } {
    const legacy: string[] = [];
    let done = 0;
    let open: { send: number; exportId: string } | null = null;
    for (const r of revisions) {
        if (!r.exportId) continue;
        if (r.send === undefined && !legacy.includes(r.exportId)) legacy.push(r.exportId);
        const send = r.send ?? legacy.indexOf(r.exportId) + 1;
        if (taskExists(r)) done = Math.max(done, send);
        else if (open === null || send >= open.send) open = { send, exportId: r.exportId };
    }
    return open !== null && open.send > done ? open : { send: done + 1, exportId: null };
}
