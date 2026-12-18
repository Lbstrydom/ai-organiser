/**
 * After the first write of a meeting note: rename the importer's file (`<recorded> Recording 09-30.md`) to `<recorded> <title>.md`.
 * Pure of Obsidian: every effect is a port.
 *
 * Fail-open and crash-safe. The note is already written and valid before anything here runs, so every failure just keeps the old name.
 * The intent (`renameIntent`) is made durable BEFORE the rename, and `settleRenameIntent` decides on the next start which name won,
 * from what is in the vault. Only the importer's own name is ever changed: a note the person renamed, moved or that is not this
 * write's is left alone. Regenerate never calls this.
 */
import type { Result } from '../../core/result';
import { fileTitle } from '../plaudImport/plaudParse';
import { isMeetingNote } from './meetingClaim';
import { VOICE_OPEN, glanceMarkerHasWrite } from './meetingNoteFormat';
import type { JournalEntry } from './processingJournal';

export interface RenamePorts {
    exists(path: string): Promise<boolean>;
    readText(path: string): Promise<Result<string | null>>;
    /** The target may be written (protected folders, keep-out rules) */
    pathAllowed(path: string): boolean;
    /** The vault rename that also updates links (`fileManager.renameFile`) */
    rename(from: string, to: string): Promise<Result<void>>;
    saveEntry(entry: JournalEntry): Promise<Result<void>>;
    /** Best effort: the importer's record follows the note */
    notePathMoved(plaudId: string, from: string, to: string): Promise<void>;
    log(message: string): void;
}

const folderOf = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
const baseOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '');

/** The importer names every note `<YYYY-MM-DD> <title>`; the date is the part a rename keeps. */
const IMPORTER_NAME = /^(\d{4}-\d{2}-\d{2}) \S/;

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whether a note path still carries exactly the name the importer gave it: `<recorded> <fileTitle(title)>` (today's rendering or the one
 * before 2026-12-14), with the importer's own uniqueness suffix (` (2)`..` (9)` or the recording id's last six characters) if any.
 * `recorded`, `title` and `plaudId` come from the importer's record of the recording.
 */
export function isImporterName(notePath: string, imported: ImportedName): boolean {
    const base = baseOf(notePath);
    const tail = escapeRe(imported.plaudId.slice(-6));
    return [false, true].some((legacy) => {
        const stem = escapeRe(`${imported.recorded} ${fileTitle(imported.title, legacy)}`);
        return new RegExp(`^${stem}(?: \\([2-9]\\)| ${tail})?$`).test(base);
    });
}

/** What the importer recorded about a recording: enough to recompute the name it gave the note. */
export interface ImportedName { recorded: string; title: string; plaudId: string }

/**
 * `<folder>/<recorded> <title>.md`, made unique against `taken` with ` (2)` to ` (9)`. Null when the note does not carry the importer's
 * name, when the title gives the same name, or when every candidate is taken.
 */
export async function renameTarget(notePath: string, title: string, taken: (path: string) => Promise<boolean>): Promise<string | null> {
    const date = IMPORTER_NAME.exec(baseOf(notePath))?.[1];
    if (!date) return null;
    const folder = folderOf(notePath);
    const stem = `${date} ${fileTitle(title)}`;
    const at = (name: string): string => (folder === '' ? `${name}.md` : `${folder}/${name}.md`);
    for (let i = 1; i <= 9; i++) {
        const candidate = at(i === 1 ? stem : `${stem} (${i})`);
        if (candidate === notePath) return null;
        if (!(await taken(candidate))) return candidate;
    }
    return null;
}

/**
 * Rename a note this write just produced. Always returns an entry to continue with: the renamed one, the original when anything
 * stood in the way before the intent was on record, or else the latest entry on record (the intent, which the next start settles
 * against the vault). Once the file has moved, the entry names the new path. Never throws past its boundary.
 */
export async function renameAfterWrite(
    entry: JournalEntry, title: string | undefined, writeId: string, p: RenamePorts, imported: ImportedName | undefined,
): Promise<JournalEntry> {
    // The latest entry the journal has acknowledged, or the one the vault now matches: what a failure returns.
    let durable = entry;
    try {
        if (!title || entry.renameIntent) return entry;
        const from = entry.notePath;
        // Only the importer's own name is replaced; without its record there is no proof of that, so nothing is renamed.
        if (!imported || !isImporterName(from, imported)) return entry;
        const text = await p.readText(from);
        if (!text.ok || text.value === null) return entry;
        // Only the note this write produced: same meeting, and its own marker (a later Regenerate or a retry of an old write is not it).
        if (isMeetingNote(text.value)?.meetingId !== entry.meetingId) return entry;
        if (!glanceMarkerHasWrite(text.value, writeId) && !text.value.includes(`${VOICE_OPEN} write=${writeId} -->`)) return entry;
        const to = await renameTarget(from, title, (path) => p.exists(path));
        if (!to || !p.pathAllowed(to)) return entry;

        const intent: JournalEntry = { ...entry, renameIntent: { from, to } };
        const marked = await p.saveEntry(intent);
        if (!marked.ok) return entry;
        durable = intent;
        const renamed = await p.rename(from, to);
        if (!renamed.ok) {
            p.log(`the note keeps its imported name (${renamed.error})`);
            const back = { ...entry };
            delete back.renameIntent;
            const saved = await p.saveEntry(back);
            // Not saved: the intent stays, and the next start settles it against the vault (the note is still at `from`).
            return saved.ok ? back : intent;
        }
        // The file is at `to` now: whatever happens to the record, the entry names it there and keeps the intent until it is recorded.
        durable = { ...intent, notePath: to };
        return await commitRename(intent, from, to, p);
    } catch (e) {
        p.log(`the rename was not finished (${e instanceof Error ? e.message : 'unknown'})`);
        return durable;
    }
}

async function commitRename(entry: JournalEntry, from: string, to: string, p: RenamePorts): Promise<JournalEntry> {
    const done: JournalEntry = { ...entry, notePath: to };
    delete done.renameIntent;
    const saved = await p.saveEntry(done);
    if (!saved.ok) {
        // The file moved but the record did not: the intent on record lets the next start finish it.
        p.log(`the rename of ${from} was not recorded (${saved.error})`);
        return { ...entry, notePath: to };
    }
    await followLedger(entry.plaudId, from, to, p);
    return done;
}

/** The importer's record is a convenience (its "Open note" link): a failure is logged, never undoes a committed rename. Start re-checks it. */
async function followLedger(plaudId: string, from: string, to: string, p: RenamePorts): Promise<void> {
    try {
        await p.notePathMoved(plaudId, from, to);
    } catch (e) {
        p.log(`the import record still names ${from} (${e instanceof Error ? e.message : 'unknown'})`);
    }
}

/**
 * A rename interrupted between its intent and its commit (the app closed, a save failed). The vault decides, by which of the two paths
 * holds this meeting's note: only `to` is a finished rename, only `from` is one that never happened. Anything else (a read that failed,
 * both or neither holding it) is not evidence, so the intent stays on record and is judged again at the next start. Returns the
 * settled entry (unchanged when undecided), or null when the entry has no intent.
 */
export async function settleRenameIntent(entry: JournalEntry, p: RenamePorts): Promise<JournalEntry | null> {
    const intent = entry.renameIntent;
    if (!intent) return null;
    const holds = async (path: string): Promise<boolean | null> => {
        const r = await p.readText(path);
        if (!r.ok) return null;
        return r.value !== null && isMeetingNote(r.value)?.meetingId === entry.meetingId;
    };
    const atTo = await holds(intent.to);
    const atFrom = await holds(intent.from);
    if (atTo === null || atFrom === null || atTo === atFrom) {
        p.log(`the rename of ${intent.from} is undecided; it is checked again at the next start`);
        return entry;
    }
    const next: JournalEntry = atTo ? { ...entry, notePath: intent.to } : { ...entry };
    delete next.renameIntent;
    const saved = await p.saveEntry(next);
    if (!saved.ok) return entry;
    if (atTo) await followLedger(entry.plaudId, intent.from, intent.to, p);
    return next;
}
