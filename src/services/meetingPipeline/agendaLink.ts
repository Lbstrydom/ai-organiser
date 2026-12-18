/**
 * The meeting's agenda file, named in the note's own frontmatter (`aio-agenda`), so every computer that has the note finds the same file.
 * The agenda line is made from this file at every remake; the line itself is never read back. Pure.
 */
export const AGENDA_KEY = 'aio-agenda';

/** The opening frontmatter: its inner text, and through its closing line. */
const FRONTMATTER = /^---\r?\n([\s\S]*?\r?\n)?---(?:\r?\n|$)/;
const KEY_LINE = /^["']?aio-agenda["']?[ \t]*:[^\r\n]*(?:\r?\n|$)/m;

/** A vault path that can be stored and read back unchanged: no parent-folder step, no character that ends the link or the line. */
export function isAgendaPath(path: string): boolean {
    return path !== '' && path.trim() === path && !/[[\]|#"\r\n]/.test(path) && !path.split('/').some((s) => s === '..' || s === '.' || s === '');
}

/** The vault path the note names as its agenda; null when it names none or the value is no plain link to a valid path. */
export function agendaPathOf(note: string): string | null {
    const fm = FRONTMATTER.exec(note)?.[1] ?? '';
    const m = /^["']?aio-agenda["']?[ \t]*:[ \t]*["']?\[\[([^\]\r\n]+)\]\]["']?[ \t]*$/m.exec(fm);
    const path = m?.[1] ?? '';
    return isAgendaPath(path) ? path : null;
}

/** The note with `aio-agenda` set to `path`, in the opening frontmatter only; a note without one gets one. Null for a path that cannot be stored. */
export function withAgendaPath(note: string, path: string): string | null {
    return isAgendaPath(path) ? withKeyLine(note, KEY_LINE, `${AGENDA_KEY}: "[[${path}]]"\n`) : null;
}

/** The other files read with the meeting (`aio-documents`): a deck or a report, for spelling and pointers, never copied into the note. */
export const DOCUMENTS_KEY = 'aio-documents';
/** More is no set of documents for one meeting; the reading and the matching stay bounded. */
export const MAX_MEETING_DOCUMENTS = 6;
const DOCUMENTS_LINE = /^["']?aio-documents["']?[ \t]*:[^\r\n]*(?:\r?\n|$)/m;

/** The vault paths the note names as its documents, in order, without repeats; none when the value is not a list of plain links. */
export function documentPathsOf(note: string): string[] {
    const fm = FRONTMATTER.exec(note)?.[1] ?? '';
    const m = /^["']?aio-documents["']?[ \t]*:[ \t]*\[(.*)\][ \t]*$/m.exec(fm);
    if (!m) return [];
    const paths = [...m[1].matchAll(/["']?\[\[([^\]\r\n]+)\]\]["']?/g)].map((x) => x[1]).filter(isAgendaPath);
    return [...new Set(paths)].slice(0, MAX_MEETING_DOCUMENTS);
}

/** The note with `aio-documents` set to these paths (at most {@link MAX_MEETING_DOCUMENTS}); null when one cannot be stored or there are too many. */
export function withDocumentPaths(note: string, paths: readonly string[]): string | null {
    const unique = [...new Set(paths)];
    if (unique.length === 0 || unique.length > MAX_MEETING_DOCUMENTS || !unique.every(isAgendaPath)) return null;
    return withKeyLine(note, DOCUMENTS_LINE, `${DOCUMENTS_KEY}: [${unique.map((p) => `"[[${p}]]"`).join(', ')}]\n`);
}

/** The note with one frontmatter line set: replaced where `key` finds it, else added; a note without frontmatter gets some. */
function withKeyLine(note: string, key: RegExp, line: string): string {
    const m = FRONTMATTER.exec(note);
    if (!m) return `---\n${line}---\n${note}`;
    const fm = m[1] ?? '';
    const at = key.exec(fm);
    // Slices of the one match, not a second search or a replacement string: `---` in a value and `$` in a file name stay as they are.
    const inner = at ? fm.slice(0, at.index) + line + fm.slice(at.index + at[0].length) : fm + line;
    return `---\n${inner}${m[0].slice(m[0].lastIndexOf('---'))}${note.slice(m[0].length)}`;
}
