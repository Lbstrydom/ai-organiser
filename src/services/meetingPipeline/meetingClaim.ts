/**
 * Who owns a note: the pipeline does, exactly when its frontmatter carries `aio-meeting-id`. Two predicates, deliberately different:
 *
 *  - `hasMeetingClaim` is true when the key is present AT ALL. The capture inbox and the sweep use it to leave the note alone. It is
 *    key-based and independent of every setting, so it survives the feature being turned off; only plugin-written notes carry the key,
 *    so a vault without meeting notes behaves byte-identically.
 *  - `isMeetingNote` is strict: a well-formed id AND a known note type. Only it produces sendable rows; Copy and Regenerate need it.
 */
import * as yaml from 'js-yaml';

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID_KEY = 'aio-meeting-id';
const TYPE_KEY = 'aio-note-type';

const frontmatter = (text: string): string | null => FRONTMATTER.exec(text)?.[1] ?? null;

/** The top-level properties as YAML reads them (block or flow, quoted or not); null when the block is not a readable mapping. */
function properties(fm: string): Record<string, unknown> | null {
    try {
        const v = yaml.load(fm, { schema: yaml.JSON_SCHEMA });
        return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
    } catch {
        return null;
    }
}

/** Fallback for a block YAML cannot read (a typo elsewhere in it): the key line alone still claims the note. */
const keyLine = (fm: string, key: string): string | undefined => new RegExp(`^["']?${key}["']?[ \\t]*:[ \\t]*(.*)$`, 'm').exec(fm)?.[1];

export function hasMeetingClaim(text: string): boolean {
    const fm = frontmatter(text);
    // Cheap pre-filter first: the scanners call this for every note.
    if (fm === null || !fm.includes(ID_KEY)) return false;
    const props = properties(fm);
    if (props && Object.prototype.hasOwnProperty.call(props, ID_KEY)) return true;
    return keyLine(fm, ID_KEY) !== undefined;
}

export interface MeetingIdentity { meetingId: string; kind: 'meeting' | 'voice' }

export function isMeetingNote(text: string): MeetingIdentity | null {
    const fm = frontmatter(text);
    if (fm === null || !fm.includes(ID_KEY)) return null;
    // Strict: a block YAML cannot read (a duplicate key, say) is ambiguous, so it never yields a sendable identity.
    const props = properties(fm);
    return props ? meetingIdentityOf(props) : null;
}

/** The same strict test over properties that are already parsed (the metadata cache's frontmatter), so no note is read. */
export function meetingIdentityOf(props: Record<string, unknown>): MeetingIdentity | null {
    const rawId = props[ID_KEY];
    const rawType = props[TYPE_KEY];
    const id = typeof rawId === 'string' ? rawId.trim() : '';
    if (!id || !UUID.test(id) || (rawType !== 'meeting' && rawType !== 'voice')) return null;
    return { meetingId: id.toLowerCase(), kind: rawType };
}
