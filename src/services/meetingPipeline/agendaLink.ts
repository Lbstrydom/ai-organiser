/**
 * The meeting's agenda file (`aio-agenda`) and the other files read with it (`aio-documents`), named in the note's own frontmatter, so
 * every computer that has the note finds the same files. They are read at every remake; nothing the note shows from them is read back. Pure.
 */
export const AGENDA_KEY = 'aio-agenda';
/** The other files read with the meeting: a deck or a report, for spelling and pointers, never copied into the note. */
export const DOCUMENTS_KEY = 'aio-documents';
/** A long meeting's screenshots and files; the words list and the matching are bounded by size whatever their number. */
export const MAX_MEETING_DOCUMENTS = 20;

/** The opening frontmatter: its inner text, and through its closing line. */
export const FRONTMATTER = /^---\r?\n([\s\S]*?\r?\n)?---(?:\r?\n|$)/;

/** A vault path that can be stored and read back unchanged: no parent-folder step, no character that ends the link or the line. */
export function isAgendaPath(path: string): boolean {
    return path !== '' && path.trim() === path && !/[[\]|#"\r\n]/.test(path) && !path.split('/').some((s) => s === '..' || s === '.' || s === '');
}

/**
 * Where a top-level property lies in the frontmatter's inner text: its key line and every line of its value below it (indented lines, and
 * the `- item` lines of a block list, which may start in the first column). `value`: the text after the colon and those lines.
 */
export function propertyOf(fm: string, key: string): { start: number; end: number; first: string; rest: string[] } | null {
    // Each line with its own line break, so the offsets add up to the text.
    const lines = fm.match(/[^\n]*\n|[^\n]+$/g) ?? [];
    const keyLine = new RegExp(`^["']?${key}["']?[ \\t]*:(.*?)\\r?\\n?$`);
    let at = 0;
    for (let i = 0; i < lines.length; i++) {
        const m = keyLine.exec(lines[i]);
        if (!m) { at += lines[i].length; continue; }
        let end = at + lines[i].length;
        const rest: string[] = [];
        for (let j = i + 1; j < lines.length && /^(?:[ \t]|-(?:[ \t]|\r?\n|$))/.test(lines[j]); j++) {
            rest.push(lines[j].replace(/\r?\n$/, ''));
            end += lines[j].length;
        }
        return { start: at, end, first: m[1].trim(), rest };
    }
    return null;
}

const LINK = /^(["']?)\[\[([^\]\r\n]+)\]\]\1$/;
/** One link in a flow list, quoted or not. */
const FLOW_ITEM = String.raw`(?:"\[\[[^\]\r\n"]+\]\]"|'\[\[[^\]\r\n']+\]\]'|\[\[[^\]\r\n]+\]\])`;

/** The vault path the note names as its agenda; null when it names none or the value is no plain link to a valid path. */
export function agendaPathOf(note: string): string | null {
    const p = propertyOf(FRONTMATTER.exec(note)?.[1] ?? '', AGENDA_KEY);
    if (!p || p.rest.length > 0) return null;
    const path = LINK.exec(p.first)?.[2] ?? '';
    return isAgendaPath(path) ? path : null;
}

/** The note with `aio-agenda` set to `path`, in the opening frontmatter only; a note without one gets one. Null for a path that cannot be stored. */
export function withAgendaPath(note: string, path: string): string | null {
    return isAgendaPath(path) ? withProperty(note, AGENDA_KEY, `${AGENDA_KEY}: "[[${path}]]"\n`) : null;
}

/**
 * The documents the note names: `none` when it names none, `invalid` when the value is not a list of plain links to valid vault paths or
 * names more than {@link MAX_MEETING_DOCUMENTS}. A list is read whole or not at all: no link is picked out of a value that is wrong.
 * Both list forms are read: `["[[a.pdf]]", "[[b.pptx]]"]` and the `- "[[a.pdf]]"` lines the property editor writes.
 */
export const documentListOf = (note: string): string[] | 'none' | 'invalid' => pathListOf(note, DOCUMENTS_KEY, MAX_MEETING_DOCUMENTS);

/** The same for any property that holds files: one link alone counts as a list of one. */
export function pathListOf(note: string, key: string, most: number): string[] | 'none' | 'invalid' {
    const p = propertyOf(FRONTMATTER.exec(note)?.[1] ?? '', key);
    if (!p) return 'none';
    let items: string[];
    if (p.rest.length === 0) {
        if (p.first === '' || p.first === '[]') return 'none';
        const one = key === DOCUMENTS_KEY ? undefined : LINK.exec(p.first)?.[2];
        if (one !== undefined) return isAgendaPath(one) ? [one] : 'invalid';
        // Item by item, so a comma inside a link (a file named "Budget, revised.pdf") is part of its name, not a separator.
        const flow = new RegExp(`^\\[[ \\t]*(${FLOW_ITEM}(?:[ \\t]*,[ \\t]*${FLOW_ITEM})*)?[ \\t]*\\]$`).exec(p.first);
        if (!flow) return 'invalid';
        items = [...(flow[1] ?? '').matchAll(new RegExp(FLOW_ITEM, 'g'))].map((m) => m[0]);
    } else {
        if (p.first !== '') return 'invalid';
        items = [];
        for (const line of p.rest) {
            if (line.trim() === '') continue;
            const item = /^[ \t]*-[ \t]+(.*?)[ \t]*$/.exec(line);
            if (!item) return 'invalid';
            items.push(item[1]);
        }
    }
    const found = new Set<string>();
    for (const item of items) {
        const path = LINK.exec(item)?.[2];
        if (path === undefined || !isAgendaPath(path)) return 'invalid';
        found.add(path);
        if (found.size > most) return 'invalid';
    }
    const paths = [...found];
    if (paths.length === 0) return 'none';
    return paths.length > most ? 'invalid' : paths;
}

/** The note with `aio-documents` set to these paths, as one line; null when one cannot be stored, there are none or too many. */
export function withDocumentPaths(note: string, paths: readonly string[]): string | null {
    const unique = [...new Set(paths)];
    if (unique.length === 0 || unique.length > MAX_MEETING_DOCUMENTS || !unique.every(isAgendaPath)) return null;
    return withProperty(note, DOCUMENTS_KEY, `${DOCUMENTS_KEY}: [${unique.map((p) => `"[[${p}]]"`).join(', ')}]\n`);
}

/** The note without one property and every line of its value. */
export function withoutProperty(note: string, key: string): string {
    const m = FRONTMATTER.exec(note);
    const fm = m?.[1] ?? '';
    const at = m ? propertyOf(fm, key) : null;
    if (!m || !at) return note;
    return `---\n${fm.slice(0, at.start)}${fm.slice(at.end)}${m[0].slice(m[0].lastIndexOf('---'))}${note.slice(m[0].length)}`;
}

/** The note with one property set: its whole value replaced where it is, else added; a note without frontmatter gets some. */
export function withProperty(note: string, key: string, line: string): string {
    const m = FRONTMATTER.exec(note);
    if (!m) return `---\n${line}---\n${note}`;
    const fm = m[1] ?? '';
    const at = propertyOf(fm, key);
    // Slices of the one match, not a replacement string: `---` in a value and `$` in a file name stay as they are.
    const inner = at ? fm.slice(0, at.start) + line + fm.slice(at.end) : fm + line;
    return `---\n${inner}${m[0].slice(m[0].lastIndexOf('---'))}${note.slice(m[0].length)}`;
}
