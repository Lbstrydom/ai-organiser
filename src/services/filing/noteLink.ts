/**
 * The link a meeting task carries when filing is on: the plugin's own address with the meeting id, so the link still finds the note after
 * it was filed, and stays short in a task. Links made before also carry the path at the time (`file=`), which is still read as a fallback.
 * The handler only reads and opens; it takes a well-formed id and never makes a note.
 */
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const NOTE_LINK_ACTION = 'ai-organiser-note';

export const buildNoteLink = (vaultName: string, meetingId: string): string =>
    `obsidian://${NOTE_LINK_ACTION}?vault=${encodeURIComponent(vaultName)}&id=${encodeURIComponent(meetingId)}`;

export function parseNoteLink(params: Readonly<Record<string, string | undefined>>): { id: string; file: string } | null {
    const id = params.id;
    if (typeof id !== 'string' || !ID.test(id)) return null;
    return { id: id.toLowerCase(), file: typeof params.file === 'string' ? params.file : '' };
}

export type NoteLinkTarget = { kind: 'open'; path: string } | { kind: 'several' } | { kind: 'missing' };

/** One note with the id opens; none: the path is tried; several: nothing opens. */
export function resolveNoteLink(link: { id: string; file: string }, notes: ReadonlyArray<{ path: string; meetingId: string }>, exists: (path: string) => boolean): NoteLinkTarget {
    const withId = notes.filter((n) => n.meetingId.toLowerCase() === link.id);
    if (withId.length > 1) return { kind: 'several' };
    if (withId.length === 1) return { kind: 'open', path: withId[0].path };
    return link.file !== '' && exists(link.file) ? { kind: 'open', path: link.file } : { kind: 'missing' };
}

/** The link a new meeting task carries: nothing when links are off; by id while filing is on; the plain open link, byte for byte as before, otherwise. */
export function taskNoteLink(o: { linkOn: boolean; filingOn: boolean; vaultName: string; meetingId: string; path: string }): string | null {
    if (!o.linkOn) return null;
    return o.filingOn ? buildNoteLink(o.vaultName, o.meetingId) : `obsidian://open?vault=${encodeURIComponent(o.vaultName)}&file=${encodeURIComponent(o.path)}`;
}
