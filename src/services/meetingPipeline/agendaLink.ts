/**
 * The meeting's agenda file, named in the note's own frontmatter (`aio-agenda`), so every computer that has the note finds the same file.
 * The agenda line is made from this file at every remake; the line itself is never read back. Pure.
 */
export const AGENDA_KEY = 'aio-agenda';

const FRONTMATTER = /^---\r?\n([\s\S]*?\r?\n)?---(?:\r?\n|$)/;
const KEY_LINE = /^["']?aio-agenda["']?[ \t]*:[^\r\n]*\r?\n/m;

/** The vault path the note names as its agenda; null when it names none or the value is not a plain link. */
export function agendaPathOf(note: string): string | null {
    const fm = FRONTMATTER.exec(note)?.[1] ?? '';
    const m = /^["']?aio-agenda["']?[ \t]*:[ \t]*["']?\[\[([^\]|#\r\n]+)\]\]["']?[ \t]*$/m.exec(fm);
    const path = m?.[1].trim() ?? '';
    return path === '' || path.includes('..') ? null : path;
}

/** The note with `aio-agenda` set to `path`, in the opening frontmatter only; a note without one gets one. */
export function withAgendaPath(note: string, path: string): string {
    const line = `${AGENDA_KEY}: "[[${path.replace(/[\]\r\n"]/g, '')}]]"\n`;
    const m = FRONTMATTER.exec(note);
    if (!m) return `---\n${line}---\n${note}`;
    const fm = m[1] ?? '';
    const next = KEY_LINE.test(fm) ? fm.replace(KEY_LINE, line) : `${fm}${line}`;
    const head = m[0].replace(/^---\r?\n[\s\S]*?(?=---)/, `---\n${next}`);
    return head + note.slice(m[0].length);
}
