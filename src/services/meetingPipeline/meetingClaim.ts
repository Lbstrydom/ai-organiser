/**
 * Who owns a note: the pipeline does, exactly when its frontmatter carries `aio-meeting-id`. Two predicates, deliberately different:
 *
 *  - `hasMeetingClaim` is true when the key is present AT ALL. The capture inbox and the sweep use it to leave the note alone. It is
 *    key-based and independent of every setting, so it survives the feature being turned off; only plugin-written notes carry the key,
 *    so a vault without meeting notes behaves byte-identically.
 *  - `isMeetingNote` is strict: a well-formed id AND a known note type. Only it produces sendable rows; Copy and Regenerate need it.
 */
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const ID_LINE = /^aio-meeting-id:[ \t]*(.*)$/m;
const TYPE_LINE = /^aio-note-type:[ \t]*(\S+)[ \t]*$/m;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const frontmatter = (text: string): string | null => FRONTMATTER.exec(text)?.[1] ?? null;

export function hasMeetingClaim(text: string): boolean {
    const fm = frontmatter(text);
    return fm !== null && ID_LINE.test(fm);
}

export interface MeetingIdentity { meetingId: string; kind: 'meeting' | 'voice' }

export function isMeetingNote(text: string): MeetingIdentity | null {
    const fm = frontmatter(text);
    if (fm === null) return null;
    const id = ID_LINE.exec(fm)?.[1].trim().replace(/^["']|["']$/g, '');
    const type = TYPE_LINE.exec(fm)?.[1];
    if (!id || !UUID.test(id) || (type !== 'meeting' && type !== 'voice')) return null;
    return { meetingId: id.toLowerCase(), kind: type };
}
