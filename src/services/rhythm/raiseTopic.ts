/**
 * Raising a topic on a person's agenda, and taking it back. One line (`- [ ] <words> <link to the source note>`) goes after the last topic of
 * the note's Agenda section, through `applyNoteEdit` on the live text, with no diff window: nothing else in the note is touched. Everything here
 * runs in one queue per plugin (raise, Undo and closing a window), so two presses and a close never interleave.
 *
 * What a raise rests on is remembered in memory while windows are open: a line that two raised actions share goes only with the last Undo, and a
 * line a raise of a CLOSED window rests on is kept by every later Undo (closing makes a window's raises final). A line that was already in the
 * note, or whose record is gone, is never removed by Undo.
 */
import { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { Result, ok, err } from '../../core/result';
import { assertWritable, isInsideOrEqual, normalisePath } from '../../core/protectedPaths';
import { applyNoteEdit } from '../noteEdit/applyNoteEdit';
import { readLive } from '../filing/liveText';
import { sanitizeInline } from '../inboxSweep/sweepReport';
import { sanitizeFileName } from '../../utils/minutesUtils';
import { addAlias } from '../../utils/frontmatterBlock';
import { insertTopic, removeOpenTopic, topicsEqual } from './agendaSection';
import { validatePeopleFolder } from './personNotes';
import { weeklyRhythmOn } from './rhythmGate';
import { logger } from '../../utils/logger';

export type RaiseTarget = { path: string; alias?: string } | { newName: string };

export interface RaiseInput {
    person: RaiseTarget;
    /** What the person is to raise (the action's words) */
    text: string;
    /** The note the topic comes from; linked, never copied */
    source: { path: string };
    /** One row, one id: pressing the same row again counts once */
    raiseId: string;
    /** The window the row is in; closing it makes this raise final */
    windowId: string;
}

export interface Raised {
    path: string;
    /** This raise put the line there (now, or on an earlier press of the same row); false: it was already on the agenda */
    added: boolean;
    /** The line as written, for Undo to find it again */
    line: string;
}

interface Rest { windowId: string; final: boolean }
interface LineRecord { path: string; line: string; addedBySession: boolean; adder: string | null; raises: Map<string, Rest> }
interface State { queue: Promise<unknown>; lines: Map<string, LineRecord>; closed: Set<string> }

const states = new WeakMap<object, State>();
const stateOf = (plugin: AIOrganiserPlugin): State => {
    let s = states.get(plugin);
    if (!s) { s = { queue: Promise.resolve(), lines: new Map(), closed: new Set() }; states.set(plugin, s); }
    return s;
};
const keyOf = (path: string, line: string): string => `${path}\u0000${line}`;

function inQueue<T>(plugin: AIOrganiserPlugin, job: () => T | Promise<T>): Promise<T> {
    const s = stateOf(plugin);
    const run = s.queue.then(job, job);
    s.queue = run.catch(() => undefined);
    return run;
}

let windowCounter = 0;
/** A new id for a window that raises topics. */
export const newRaiseWindowId = (): string => `raise-window-${++windowCounter}`;

/** The name of a new person's note: what `sanitizeFileName` leaves unchanged, 1 to 100 characters, no leading dot, none of `# ^ [ ]`. Never changed silently. */
export function validatePersonName(raw: string): Result<string> {
    const name = raw.trim();
    if (name === '' || name.length > 100 || name.startsWith('.') || /[#^[\]]/.test(name) || sanitizeFileName(name) !== name || [...name].some((ch) => ch.charCodeAt(0) < 32)) return err('person-name-invalid');
    return ok(name);
}

const MAX_TOPIC = 200;

function composeLine(plugin: AIOrganiserPlugin, text: string, personPath: string, sourcePath: string): Result<string> {
    const words = sanitizeInline(text, MAX_TOPIC);
    if (words === '') return err('write-failed');
    const source = plugin.app.vault.getAbstractFileByPath(sourcePath);
    const link = source instanceof TFile ? plugin.app.fileManager.generateMarkdownLink(source, personPath) : '';
    return ok(`- [ ] ${words}${link ? ` ${link}` : ''}`);
}

async function writeExisting(plugin: AIOrganiserPlugin, file: TFile, line: string, alias: string | undefined): Promise<Result<{ added: boolean }>> {
    const guard = assertWritable(plugin.settings, 'modify', file.path);
    if (!guard.ok) return err(guard.error);
    let added = false;
    let failure: string | null = null;
    const baseline = await readLive(plugin, file);
    const done = await applyNoteEdit(plugin, {
        kind: 'composite', filePath: file.path, baseline,
        recompute: (current) => {
            let text = current;
            if (alias !== undefined) {
                const withAlias = addAlias(text, alias);
                if (!withAlias.ok) { failure = 'person-alias-unwritable'; return err(failure); }
                text = withAlias.value;
            }
            // A ticked line of the same words does not count: only an open one means "already on the agenda".
            if (topicsEqual(text, line).some((t) => t.open)) { added = false; return ok({ content: text }); }
            added = true;
            const next = insertTopic(text, line).text;
            // A note that ends inside an open code block would swallow the new heading: the write is not made.
            if (!topicsEqual(next, line).some((t) => t.open)) { failure = 'write-failed'; return err('write-failed'); }
            return ok({ content: next });
        },
    }, { review: false });
    if (!done.ok) return err(failure ?? done.error);
    const live = await readLive(plugin, file);
    return topicsEqual(live, line).some((t) => t.open) ? ok({ added }) : err('write-failed');
}

async function makeNote(plugin: AIOrganiserPlugin, name: string, personPath: string, line: string): Promise<Result<void>> {
    const guard = assertWritable(plugin.settings, 'create', personPath);
    if (!guard.ok) return err(guard.error);
    // A note of the same name in other capitals is the same note on some systems: never written from here.
    const lower = personPath.toLowerCase();
    if (plugin.app.vault.getAbstractFileByPath(personPath) || plugin.app.vault.getMarkdownFiles().some((f) => f.path.toLowerCase() === lower)) return err('person-note-exists');
    try {
        await plugin.app.vault.create(personPath, `## Agenda\n\n${line}\n`);
        return ok(undefined);
    } catch (e) {
        logger.error('Rhythm', 'The person note could not be made', e);
        return err('write-failed');
    }
}

/** Put one open topic on a person's agenda (or find it there already). Never throws: every failure is a stable code. */
export function raiseTopic(plugin: AIOrganiserPlugin, input: RaiseInput): Promise<Result<Raised>> {
    return inQueue(plugin, async (): Promise<Result<Raised>> => {
        try {
            const s = stateOf(plugin);
            if (s.closed.has(input.windowId)) return err('write-failed');
            // A window that was open when the switch went off writes nothing: agendas do nothing while the switch is off.
            if (!weeklyRhythmOn(plugin.settings)) return err('people-folder-missing');
            const folder = validatePeopleFolder(plugin.settings.peopleNotesFolder ?? '', plugin.settings, (p) => { const f = plugin.app.vault.getAbstractFileByPath(p); return !!f && (f as { children?: unknown }).children !== undefined; });
            if (!folder.ok || folder.value === '') return err(folder.ok ? 'people-folder-missing' : folder.error);
            let path: string;
            if ('newName' in input.person) {
                const name = validatePersonName(input.person.newName);
                if (!name.ok) return err(name.error);
                path = `${folder.value}/${name.value}.md`;
                const line = composeLine(plugin, input.text, path, input.source.path);
                if (!line.ok) return err(line.error);
                const before = s.lines.get(keyOf(path, line.value));
                if (before?.adder === input.raiseId && plugin.app.vault.getAbstractFileByPath(path) instanceof TFile && !s.closed.has(input.windowId) && (await lookTopic(plugin, path, line.value)).ok) {
                    // The same row again after its note was made, and its line still stands open: the earlier raise stands, nothing is written.
                    remember(s, input, path, line.value, true);
                    return ok({ path, added: true, line: line.value });
                }
                const made = await makeNote(plugin, name.value, path, line.value);
                if (!made.ok) return err(made.error);
                remember(s, input, path, line.value, true);
                return ok({ path, added: true, line: line.value });
            }
            path = input.person.path;
            const file = plugin.app.vault.getAbstractFileByPath(path);
            if (!(file instanceof TFile) || !isInsideOrEqual(path, folder.value)) return err('person-note-gone');
            const line = composeLine(plugin, input.text, path, input.source.path);
            if (!line.ok) return err(line.error);
            const written = await writeExisting(plugin, file, line.value, input.person.alias);
            if (!written.ok) return err(written.error);
            const record = remember(s, input, path, line.value, written.value.added);
            return ok({ path, added: record.adder === input.raiseId, line: line.value });
        } catch (e) {
            logger.error('Rhythm', 'The topic could not be raised', e);
            return err('write-failed');
        }
    });
}

function remember(s: State, input: RaiseInput, path: string, line: string, added: boolean): LineRecord {
    const key = keyOf(path, line);
    const record = s.lines.get(key) ?? { path, line, addedBySession: false, adder: null, raises: new Map<string, Rest>() };
    if (added && !record.addedBySession) { record.addedBySession = true; record.adder = input.raiseId; }
    // The same row pressed again counts once, and a row that added the line stays the adder.
    if (!record.raises.has(input.raiseId)) record.raises.set(input.raiseId, { windowId: input.windowId, final: false });
    s.lines.set(key, record);
    return record;
}

/** Does the line stand exactly once in the note as an open topic? The look that comes before an Undo changes anything. */
export async function lookTopic(plugin: AIOrganiserPlugin, path: string, line: string): Promise<Result<void>> {
    const file = plugin.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return err('person-note-gone');
    try {
        const text = await readLive(plugin, file);
        const hits = topicsEqual(text, line);
        return hits.length === 1 && hits[0].open ? ok(undefined) : err('topic-changed');
    } catch {
        return err('write-failed');
    }
}

/**
 * Take one raise back. The line goes only when this was the last open raise resting on it, a raise of this session put it there, and it still
 * stands exactly once, open and unchanged, inside the write itself. `removed: false` is a success: the line stays (another raise rests on it, a
 * closed window's raise is final, or it was on the agenda before).
 */
export function removeTopic(plugin: AIOrganiserPlugin, p: { path: string; line: string; raiseId: string }): Promise<Result<{ removed: boolean }>> {
    return inQueue(plugin, async (): Promise<Result<{ removed: boolean }>> => {
        let undo: (() => void) | null = null;
        try {
            const s = stateOf(plugin);
            const key = keyOf(p.path, p.line);
            const record = s.lines.get(key);
            const mine = record?.raises.get(p.raiseId);
            if (!record || !mine || mine.final) return ok({ removed: false });
            record.raises.delete(p.raiseId);
            if (record.raises.size > 0 || !record.addedBySession) {
                if (record.raises.size === 0) s.lines.delete(key);
                return ok({ removed: false });
            }
            const file = plugin.app.vault.getAbstractFileByPath(p.path);
            const restore = (): void => { record.raises.set(p.raiseId, mine); };
            undo = restore;
            if (!(file instanceof TFile)) { restore(); return err('person-note-gone'); }
            const guard = assertWritable(plugin.settings, 'modify', file.path);
            if (!guard.ok) { restore(); return err(guard.error); }
            const baseline = await readLive(plugin, file);
            const done = await applyNoteEdit(plugin, {
                kind: 'composite', filePath: file.path, baseline,
                recompute: (current) => { const next = removeOpenTopic(current, p.line); return next === null ? err('topic-changed') : ok({ content: next }); },
            }, { review: false });
            if (!done.ok) { restore(); return err(done.error); }
            const live = await readLive(plugin, file);
            if (topicsEqual(live, p.line).length > 0) { restore(); return err('write-failed'); }
            s.lines.delete(key);
            return ok({ removed: true });
        } catch (e) {
            // A throw before the write finished leaves the topic where it is: the raise stays, so Undo can be tried again.
            undo?.();
            logger.error('Rhythm', 'The topic could not be taken back', e);
            return err('write-failed');
        }
    });
}

/** A window closed: its raises are final. A write under way finishes first (same queue). The record of a line goes when no open window can undo it. */
export function closeRaiseWindow(plugin: AIOrganiserPlugin, windowId: string): Promise<void> {
    return inQueue(plugin, () => {
        const s = stateOf(plugin);
        s.closed.add(windowId);
        for (const [key, record] of s.lines) {
            for (const rest of record.raises.values()) if (rest.windowId === windowId) rest.final = true;
            // Raises of closed windows only: nobody can undo them. Kept only while an open raise could still be undone beside them.
            if ([...record.raises.values()].every((r) => r.final)) s.lines.delete(key);
        }
    });
}

/** For the tests that count what is kept in memory. */
export const raiseRecordCount = (plugin: AIOrganiserPlugin): number => stateOf(plugin).lines.size;

/** The people folder a path is in, when it is under the one configured: the folder setting normalised. */
export const underPeopleFolder = (plugin: AIOrganiserPlugin, path: string): boolean => {
    const folder = normalisePath(plugin.settings.peopleNotesFolder ?? '');
    return folder !== '' && isInsideOrEqual(path, folder);
};
