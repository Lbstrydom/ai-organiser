/**
 * `aio-update`: something was added to the meeting that its summary has not read yet (pure). Each addition sets a new revision; a remake takes
 * the mark off only when the note still has the revision the remake started from, so an older one that ends late leaves a newer addition marked.
 */
import { readFrontmatterRecord } from '../../../utils/frontmatterKeys';
import { withoutProperty, withProperty } from '../agendaLink';

export const UPDATE_KEY = 'aio-update';

export function pendingOf(note: string): string | null {
    const v = readFrontmatterRecord(note)?.[UPDATE_KEY];
    return typeof v === 'string' && v !== '' ? v : null;
}

/** Something was added that a summary already written has not read. A note that waits for its first summary reads it then. */
export const updateWaits = (text: string): boolean => pendingOf(text) !== null && text.includes('<!-- aio:meeting-glance');

export const withPending = (note: string, revision: string): string => withProperty(note, UPDATE_KEY, `${UPDATE_KEY}: r${revision.replace(/[^a-z0-9]/gi, '')}\n`);

/** `seen`: the revision the summary was made with; null: it knew of none. */
export const withoutPending = (note: string, seen: string | null): string => (seen !== null && pendingOf(note) === seen ? withoutProperty(note, UPDATE_KEY) : note);
