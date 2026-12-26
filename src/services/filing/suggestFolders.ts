/**
 * Up to three folders for a note, best first, each with the reason. Pure: the caller hands in the note's title, the folder of its
 * project, where earlier notes were filed, and the folders that are allowed. No match gives nothing: a guess is never shown as a
 * suggestion. People files and note text are never input. `mergeSuggestions` adds the folders of similar notes (`similarFolders.ts`) after them.
 */
import { isInsideOrEqual } from '../../core/protectedPaths';

export type SuggestionReason = 'beside' | 'project' | 'earlier' | 'title' | 'similar';

export interface Suggestion { folder: string; reason: SuggestionReason; /** How many similar notes are there (reason 'similar') */ count?: number }

/** The rule suggestions first, then the folders similar notes agree on, each folder once, at most three in all. */
export function mergeSuggestions(rules: readonly Suggestion[], similar: ReadonlyArray<{ folder: string; count: number }>): Suggestion[] {
    const out = [...rules].slice(0, 3);
    for (const s of similar) if (out.length < 3 && !out.some((o) => o.folder === s.folder)) out.push({ folder: s.folder, reason: 'similar', count: s.count });
    return out;
}

export interface SuggestInput {
    /** The folder of the note that this one was just added to: the person's own choice, so it comes first */
    beside?: string;
    title: string;
    /** The folder of the project this note belongs to, when it has one */
    projectFolder: string | null;
    /** Meeting notes already filed: their title and the folder they sit in */
    earlier: ReadonlyArray<{ title: string; folder: string; mtime: number }>;
    /** The folders that may be suggested (allowed, not protected, not left out, not the inbox, not the archive) */
    folders: readonly string[];
    /** The archive folder: always offered as its own choice; neither it nor a folder inside it is ever a suggestion */
    archive?: string;
}

/** Words that say nothing about what a note is about. One list. */
const COMMON = new Set([
    'meeting', 'meetings', 'update', 'updates', 'call', 'sync', 'notes', 'note', 'the', 'and', 'with', 'for', 'of', 'a', 'an', 'to', 'in', 'on', 'at', 'weekly', 'daily', 'monthly',
    'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
    'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
    'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
]);

export function meaningfulWords(text: string): string[] {
    return text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w !== '' && !/^\d+$/.test(w) && w.length > 1 && !COMMON.has(w));
}

const lastSegment = (folder: string): string => folder.slice(folder.lastIndexOf('/') + 1);

/** The folder's whole name as whole words of the title: "Art" is not in "Partner". */
const wholeInTitle = (title: string, name: string): boolean => (` ${title.replace(/[^\p{L}\p{N}]+/gu, ' ')} `).includes(` ${name.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `);

export function suggestFolders(input: SuggestInput): Suggestion[] {
    const archive = input.archive;
    const allowed = new Set(input.folders.filter((f) => !(archive && isInsideOrEqual(f, archive))));
    const out: Suggestion[] = [];
    const add = (folder: string, reason: SuggestionReason): void => {
        if (out.length < 3 && allowed.has(folder) && !out.some((s) => s.folder === folder)) out.push({ folder, reason });
    };
    if (input.beside) out.push({ folder: input.beside, reason: 'beside' });
    if (input.projectFolder) add(input.projectFolder, 'project');
    const mine = new Set(meaningfulWords(input.title));
    const earlier = [...input.earlier].sort((a, b) => b.mtime - a.mtime);
    for (const e of earlier) {
        const shared = meaningfulWords(e.title).filter((w) => mine.has(w));
        if (new Set(shared).size >= 2) add(e.folder, 'earlier');
    }
    const title = input.title.toLowerCase();
    // The deepest folder first: "Acme" says more than "Partners".
    const byDepth = [...allowed].sort((a, b) => b.split('/').length - a.split('/').length);
    for (const folder of byDepth) {
        const name = lastSegment(folder).toLowerCase();
        const words = meaningfulWords(lastSegment(folder));
        const whole = name.length > 1 && wholeInTitle(title, name) && !COMMON.has(name);
        if (whole || (words.length > 0 && words.every((w) => mine.has(w)))) add(folder, 'title');
    }
    return out;
}
