/**
 * Which files of a meeting note were not used yet (pure): those the person put into the note, or into a note that joined it, and that no
 * property and no app part of the note names. Nothing is remembered elsewhere, so every computer sees the same.
 */
import { AGENDA_KEY, DOCUMENTS_KEY, isAgendaPath, pathListOf, withProperty } from '../agendaLink';
import { PICTURE_EXTENSIONS } from '../meetingDocs/documentSources';
import { TEXT_EXTENSIONS } from '../meetingDocs/textReader';

/** Files used for something other than the reading: an attendee list, a team's task list */
export const OTHER_FILES_KEY = 'aio-other-files';
export const USABLE_EXTENSIONS: readonly string[] = ['pptx', 'docx', 'pdf', 'xlsx', ...TEXT_EXTENSIONS, ...PICTURE_EXTENSIONS];
const extensionOf = (path: string): string => /\.([^./]+)$/.exec(path)?.[1].toLowerCase() ?? '';

export function withOtherFiles(note: string, paths: readonly string[]): string {
    const had = pathListOf(note, OTHER_FILES_KEY, Infinity);
    // A value the person broke is theirs to fix: the file then only shows as not used
    if (had === 'invalid') return note;
    const before = had === 'none' ? [] : had;
    const all = [...new Set([...before, ...paths.filter(isAgendaPath)])];
    return all.length === before.length ? note : withProperty(note, OTHER_FILES_KEY, `${OTHER_FILES_KEY}: [${all.map((p) => `"[[${p}]]"`).join(', ')}]\n`);
}

export interface NoteLink {
    /** The file it leads to */
    path: string;
    /** `![[…]]`: shown in the note */
    embed: boolean;
    /** Inside a part the app writes */
    inApp: boolean;
}

export interface FileFacts {
    note: string;
    /** Links and embeds of the note, and of the My notes file */
    links: readonly NoteLink[];
    /** The pictures the named picture files were read from */
    sources: readonly string[];
    /** Files the app claims for something else: a transcript, a recording */
    claimed: ReadonlySet<string>;
}

export function unusedFiles(f: FileFacts): string[] {
    const named = [AGENDA_KEY, DOCUMENTS_KEY, OTHER_FILES_KEY].flatMap((k) => { const v = pathListOf(f.note, k, Infinity); return typeof v === 'string' ? [] : v; });
    const used = new Set([...named, ...f.sources, ...f.claimed, ...f.links.filter((l) => l.inApp && !l.embed).map((l) => l.path)]);
    const out = new Set<string>();
    for (const l of f.links) {
        const ext = extensionOf(l.path);
        // A link to another note is a reference, not a file added; a note shown whole in this one is
        if (used.has(l.path) || !USABLE_EXTENSIONS.includes(ext) || (ext === 'md' && !l.embed)) continue;
        out.add(l.path);
    }
    return [...out];
}

/** Character ranges of the parts the app writes: from an `<!-- aio:` line to its closing line. */
export function appRanges(text: string): Array<[number, number]> {
    const out: Array<[number, number]> = [];
    const open = new Map<string, number>();
    for (const m of text.matchAll(/^<!-- aio:([\w-]+)[^\n]*-->[^\n]*$|<!-- \/aio:([\w-]+)/gm)) {
        if (m[1] !== undefined) { if (!open.has(m[1])) open.set(m[1], m.index); continue; }
        const from = open.get(m[2]);
        if (from === undefined) continue;
        open.delete(m[2]);
        out.push([from, m.index]);
    }
    return out.sort((a, b) => a[0] - b[0]);
}
