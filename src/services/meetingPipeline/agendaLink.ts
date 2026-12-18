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
    if (!isAgendaPath(path)) return null;
    const line = `${AGENDA_KEY}: "[[${path}]]"\n`;
    const m = FRONTMATTER.exec(note);
    if (!m) return `---\n${line}---\n${note}`;
    const fm = m[1] ?? '';
    const at = KEY_LINE.exec(fm);
    // Slices of the one match, not a second search or a replacement string: `---` in a value and `$` in a file name stay as they are.
    const inner = at ? fm.slice(0, at.index) + line + fm.slice(at.index + at[0].length) : fm + line;
    return `---\n${inner}${m[0].slice(m[0].lastIndexOf('---'))}${note.slice(m[0].length)}`;
}
