/**
 * A placeholder note joins its meeting. Its words go first, whole, into the meeting's My notes file; its open tasks into the note's own
 * action list; only when both read back does the note go to the trash. Its files stay where they are: they are embedded in My notes from then
 * on, and the documents window uses them after this. There is no record of a join under way, because none is needed: every step looks at what
 * is there, so a join that stopped anywhere is simply run again, and until the last step the placeholder is still in the inbox and still held.
 */
import { err, ok, type Result } from '../../../core/result';
import { logger } from '../../../utils/logger';
import { oneAtATimeByKey } from '../../../utils/smallHelpers';
import { isMeetingNote } from '../meetingClaim';
import { applyActionChanges, subtreeOf, type TargetPatch } from '../noteChanges/applyActionChanges';
import { parseMeetingActions } from '../meetingActions';
import { NOTES_PROPERTY } from '../noteChanges/myNotes';
import type { MyNotesStore, NotesMeeting } from '../noteChanges/myNotesStore';
import { linesBeyond, sameNote, standAlone, tellingLines } from './cameBack';
import { archiveContent, archivedParts, archiveId, archiveSection, holdsArchive, pageContent, partsOfPage, readPlaceholderText, relink, withArchiveContent, withoutArchive, withTypedTasks, type FoundLink, type TypedTask } from './placeholderText';
import { answerText } from './answerText';
import { pathListOf } from '../agendaLink';
import { OTHER_FILES_KEY, withOtherFiles } from './fileStates';
import { pendingOf, withPending } from './pendingUpdate';

export const JOIN_NOTE_GONE = 'meeting-join-note-gone';
export const JOIN_NOT_A_PLACEHOLDER = 'meeting-join-not-a-placeholder';
export const JOIN_NO_MEETING = 'meeting-join-no-meeting';
export const JOIN_NOTE_CHANGED = 'meeting-join-note-changed';
export const JOIN_PROTECTED = 'meeting-join-protected';
export const JOIN_FAILED = 'meeting-join-failed';
export const JOIN_UNDO_FAILED = 'meeting-join-undo-failed';

export interface JoinPorts {
    enabled(): boolean;
    /** The note as the person sees it, an open editor's text included; null when it is gone */
    readNote(path: string): Promise<Result<string | null>>;
    /** The keep-out rules, on the note's words */
    allowed(path: string, text: string): boolean;
    /** May the note be written over or go to the trash: asked before anything is written */
    mayTrash(path: string): boolean;
    meeting(notePath: string): NotesMeeting | null;
    /** Null: what is known of the links is of an older text than this one */
    links(path: string, text: string): FoundLink[] | null;
    /** Where a link leads from the note, and from the notes file */
    target(from: string, to: string): (link: string) => { from: string | null; to: string | null };
    notes: Pick<MyNotesStore, 'rewrite' | 'pathOf'>;
    editNote(path: string, baseline: string, recompute: (current: string) => Result<string>): Promise<Result<void>>;
    /** Only while the note still is this text */
    trash(path: string, text: string): Promise<Result<void>>;
    /** The note again, at its path or a free name beside it */
    restore(path: string, text: string): Promise<Result<string>>;
    /** Ids of the actions of the meeting that were sent or decided on */
    decided(meetingId: string): Promise<ReadonlySet<string> | null>;
    myNames(): readonly string[];
    headings(): { from: string; again: string };
    /** The heading of a handwritten page */
    pageHeading(path: string): string;
    revision(): string;
    /** After the inbox changed */
    changed(): void;
    /** Both notes are safe: what this computer keeps to know the note again when a sync brings it back */
    remember?(meetingId: string, path: string, text: string): void;
}

/** What a join did: enough to take it back. */
export interface Joined {
    path: string;
    text: string;
    title: string;
    notePath: string;
    meeting: NotesMeeting;
    /** The mark of the part this join added to My notes; null: those very words were there already */
    archive: string | null;
    /** The note had been joined before: the words of the part that these took the place of */
    before?: string;
    /** It was joined before, and this says what is new: some lines, or nothing */
    again?: 'more' | 'nothing';
    /** Ids of the tasks this join put among the actions of a written note */
    tasks: string[];
    /** Open tasks found in it: in the list already, or waiting for the first summary */
    found: number;
    /** False: every word is in, but the note could not go to the trash (`why`) */
    trashed: boolean;
    why?: string;
}

export interface Undone { path: string; left: number; /** The words were changed in My notes since, so they stay there too */ kept?: true }

const titleOf = (path: string): string => (path.split('/').pop() ?? path).replace(/\.md$/i, '');

export class NoteJoiner {
    private readonly turn = oneAtATimeByKey();
    /** The joins of each meeting that can be taken back, in order: only the last one, so nothing a later join found there goes. */
    private readonly done = new Map<string, Joined[]>();
    /** Where an Undo that stopped half way has put the note back already, so a second try makes no second note. */
    private readonly restored = new Map<Joined, string>();
    constructor(private readonly p: JoinPorts, /** Shared with the first write of the note, so a task is never between the two */ private readonly perMeeting: <T>(meetingId: string, job: () => Promise<T>) => Promise<T>) {}

    join(notePath: string, path: string): Promise<Result<Joined>> {
        return this.safely(JOIN_FAILED, () => this.turn(path, async () => {
            const meeting = this.p.enabled() ? this.p.meeting(notePath) : null;
            return meeting ? this.perMeeting(meeting.meetingId, () => this.joinNow(notePath, path, meeting)) : err(JOIN_NO_MEETING);
        }));
    }

    private async safely<T>(code: string, job: () => Promise<Result<T>>): Promise<Result<T>> {
        try { return await job(); } catch (e) {
            logger.warn('MeetingPipeline', 'A note could not be joined to its meeting', e);
            return err(code);
        }
    }

    private async joinNow(notePath: string, path: string, meeting: NotesMeeting): Promise<Result<Joined>> {
        const p = this.p;
        const read = await p.readNote(path);
        if (!read.ok) return read;
        const text = read.value;
        if (text === null) return err(JOIN_NOTE_GONE);
        // A note the app keeps blocks in, or that is a meeting itself, is no placeholder.
        if (path === notePath || text.includes('<!-- aio:') || isMeetingNote(text)) return err(JOIN_NOT_A_PLACEHOLDER);
        if (!p.allowed(path, text)) return err('plaud-process-kept-out');
        if (!p.mayTrash(path)) return err(JOIN_PROTECTED);
        const parts = readPlaceholderText(text);
        const title = titleOf(path);

        const at = text.length - parts.body.length;
        const known = p.links(path, text);
        const notesPath = await p.notes.pathOf(meeting);
        if (!notesPath.ok) return notesPath;
        const links = known?.filter((l) => l.start >= at).map((l) => ({ ...l, start: l.start - at, end: l.end - at }));
        const body = links === undefined ? null : relink(parts.body, links, p.target(path, notesPath.value));
        // The links Obsidian knows are of an older text: a moment later they are of this one
        if (body === null) return err(JOIN_NOTE_CHANGED);
        const content = archiveContent(parts.properties, body);
        // The links of the content are written for the file of the notes by now
        const fileOf = (name: string): string => p.target(notesPath.value, notesPath.value)(name).to ?? name;
        let id = archiveId(content);
        let archived = false;
        let before: string | undefined;
        let again: Joined['again'];
        if (parts.body.trim() !== '' || parts.properties.length > 0) {
            const kept = await p.notes.rewrite(meeting, (file) => {
                // Run again when the file changed under it: from the start
                [id, archived, before, again] = [archiveId(content), false, undefined, undefined];
                if (file !== null && holdsArchive(file, id)) { again = 'nothing'; return null; }
                const mine = tellingLines(content);
                const parted = file === null ? [] : archivedParts(file);
                const had = parted.some((x) => sameNote(mine, tellingLines(x.content)))
                    // What an earlier return added stands in parts of its own, however short
                    ? parted.filter((x) => sameNote(mine, tellingLines(x.content)) || linesBeyond(x.content, content, fileOf) === null) : [];
                const old = had[had.length - 1];
                const news = old ? linesBeyond(content, had.map((x) => x.content).join('\n'), fileOf) : null;
                if (old && file !== null && news === null) { id = old.id; again = 'nothing'; return null; }
                if (old && file !== null && news !== null) {
                    again = 'more';
                    archived = true;
                    if (had.length === 1 && old.whole && linesBeyond(old.content, content, fileOf) === null) { before = old.content; return withArchiveContent(file, old.id, content); }
                }
                archived = true;
                // The person worked in the part, or the note lost lines since: only what is new goes in, and what is there stays
                const added = news !== null && standAlone(content, news) ? archiveContent([], news.join('\n')) : content;
                id = archiveId(added);
                const head = file === null ? `---\n${NOTES_PROPERTY}: ${meeting.meetingId}\n---` : file.replace(/\s+$/, '');
                const twice = file !== null && file.includes(`## ${p.headings().from.replace('{title}', () => title)}`);
                const section = archiveSection(title, added, p.headings(), twice);
                const eol = file?.includes('\r\n') ? '\r\n' : '\n';
                return `${head}${eol}${eol}${eol === '\n' ? section.replace(/\r\n/g, '\n') : section.replace(/\r?\n/g, '\r\n')}${eol}`;
            });
            if (!kept.ok) return kept;
            // Words the person changed no longer fit their mark, but they are there
            if (kept.value.text === null || !(holdsArchive(kept.value.text, id) || (again === 'nothing' && archivedParts(kept.value.text).some((x) => x.id === id)))) return err(JOIN_FAILED);
        }

        const put = await this.putTasks(notePath, meeting, parts.tasks);
        if (!put.ok) return put;
        const tasks = put.value;

        const gone = await p.trash(path, text);
        p.remember?.(meeting.meetingId, path, text);
        p.changed();
        const joined: Joined = { path, text, title, notePath, meeting, archive: archived ? id : null, ...(before !== undefined ? { before } : {}), ...(again ? { again } : {}), tasks, found: parts.tasks.length, trashed: gone.ok, ...(gone.ok ? {} : { why: gone.error }) };
        this.done.set(meeting.meetingId, [...(this.done.get(meeting.meetingId) ?? []), joined]);
        return ok(joined);
    }

    /** The typed tasks among the note's actions, read back; `files` are named as dealt with by the same edit. The ids that are new. */
    private async putTasks(notePath: string, meeting: NotesMeeting, typed: readonly TypedTask[], files: readonly string[] = []): Promise<Result<string[]>> {
        const p = this.p;
        const note = await p.readNote(notePath);
        if (!note.ok) return note;
        if (note.value === null) return err(JOIN_NO_MEETING);
        let tasks: string[] = [];
        let refused: string | null = null;
        const edited = await p.editNote(notePath, note.value, (current) => {
            if (isMeetingNote(current)?.meetingId !== meeting.meetingId) { refused = JOIN_NO_MEETING; return err(JOIN_NO_MEETING); }
            const put = withTypedTasks(current, meeting.meetingId, typed, p.myNames());
            if (!put.ok) { refused = put.error; return err(put.error); }
            tasks = put.value.added;
            return ok(withPending(withOtherFiles(put.value.text, files), p.revision()));
        });
        if (!edited.ok) return err(refused ?? edited.error);
        // Read back before anything is let go: the note is there, is this meeting's, and says what this edit did
        const now = await p.readNote(notePath);
        if (!now.ok) return now;
        if (now.value === null || isMeetingNote(now.value)?.meetingId !== meeting.meetingId) return err(JOIN_NO_MEETING);
        const dealtWith = pathListOf(now.value, OTHER_FILES_KEY, Infinity);
        if (pendingOf(now.value) === null || files.some((f) => !Array.isArray(dealtWith) || !dealtWith.includes(f))) return err(JOIN_FAILED);
        const after = parseMeetingActions(now.value, p.myNames(), false).lines;
        return tasks.some((t) => !after.some((l) => l.blockId === t)) ? err(JOIN_FAILED) : ok(tasks);
    }

    /**
     * A handwritten page whose words the person looked at: from here on they are what typed lines are. First the words, with the page, into My
     * notes; then its open tasks among the actions and the page named as used, in one edit. Stopped in between, the page is simply not used yet.
     * A page used again takes the place of its own part, unless the person worked in that part.
     */
    usePage(notePath: string, page: string, words: string): Promise<Result<{ tasks: number }>> {
        return this.safely(JOIN_FAILED, async () => {
            const p = this.p;
            const meeting = p.enabled() ? p.meeting(notePath) : null;
            if (!meeting) return err(JOIN_NO_MEETING);
            return this.perMeeting(meeting.meetingId, async () => {
                if (!p.allowed(page, words)) return err('plaud-process-kept-out');
                const content = pageContent(page, words);
                const id = archiveId(content);
                const kept = await p.notes.rewrite(meeting, (file) => {
                    if (file !== null && holdsArchive(file, id)) return null;
                    const heading = p.pageHeading(page);
                    const rest = file === null ? null : partsOfPage(file, page, heading).reduce(withoutArchive, file);
                    const eol = file?.includes('\r\n') ? '\r\n' : '\n';
                    const section = archiveSection('', content, { from: heading, again: heading }, false);
                    const head = rest === null ? `---\n${NOTES_PROPERTY}: ${meeting.meetingId}\n---` : rest.replace(/\s+$/, '');
                    return `${head}${eol}${eol}${section.replace(/\r?\n/g, eol)}${eol}`;
                });
                if (!kept.ok) return kept;
                if (kept.value.text === null || !holdsArchive(kept.value.text, id)) return err(JOIN_FAILED);
                const put = await this.putTasks(notePath, meeting, readPlaceholderText(content).tasks, [page]);
                return put.ok ? ok({ tasks: put.value.length }) : put;
            });
        });
    }

    /**
     * Takes a join back: the note is there again before anything else goes. `left`: what stays because the person worked with it since (a task
     * that was sent, decided on or changed); `kept`: the words stay in My notes too, because they were worked on there. The files' names are the documents window's to take back. Only the last join of a meeting.
     */
    undo(j: Joined): Promise<Result<Undone>> {
        return this.safely(JOIN_UNDO_FAILED, () => this.turn(j.path, () => this.perMeeting(j.meeting.meetingId, () => this.undoNow(j))));
    }

    private async undoNow(j: Joined): Promise<Result<Undone>> {
        const p = this.p;
        const stack = this.done.get(j.meeting.meetingId) ?? [];
        if (stack[stack.length - 1] !== j) return err(JOIN_UNDO_FAILED);
        // Its file times are new, so the rule may not find it again: the answer says it waits for a meeting
        const marked = answerText(j.text, true);
        const was = this.restored.get(j);
        const back = was !== undefined ? ok(was) : j.trashed ? await p.restore(j.path, marked.ok ? marked.value : j.text) : ok(j.path);
        if (!back.ok) return back;
        this.restored.set(j, back.value);
        const decided = j.tasks.length > 0 ? await p.decided(j.meeting.meetingId) : new Set<string>();
        const note = await p.readNote(j.notePath);
        if (!note.ok) return note;
        let left = j.tasks.length;
        const first = readPlaceholderText(j.text).tasks;
        if (note.value !== null) {
            let refused: string | null = null;
            const edited = await p.editNote(j.notePath, note.value, (current) => {
                if (isMeetingNote(current)?.meetingId !== j.meeting.meetingId) { refused = JOIN_NO_MEETING; return err(JOIN_NO_MEETING); }
                const names = p.myNames();
                const lines = parseMeetingActions(current, names, false).lines;
                const patches = j.tasks.flatMap((id): TargetPatch[] => {
                    const l = lines.find((x) => x.blockId === id);
                    const subtree = l ? subtreeOf(current, id, names) : null;
                    // A task taken out by hand is out; one with more under it, or other words, is the person's now
                    if (!l || !subtree || subtree.length > 1 || decided === null || decided.has(id) || l.ticked || !first.some((t) => t.text === l.text && t.due === l.due)) return [];
                    return [{ blockId: id, end: 'cancel', expect: { text: l.text, heading: l.heading, ticked: l.ticked, ...(l.due ? { due: l.due } : {}) }, subtree }];
                });
                const taken = patches.length > 0 ? applyActionChanges(current, patches, [], names) : ok(current);
                if (!taken.ok) { refused = taken.error; return taken; }
                left = parseMeetingActions(taken.value, names, false).lines.filter((l) => l.blockId !== undefined && j.tasks.includes(l.blockId)).length;
                return ok(withPending(taken.value, p.revision()));
            });
            if (!edited.ok) return err(refused ?? edited.error);
        }
        const out = await p.notes.rewrite(j.meeting, (file) => (file === null || j.archive === null ? null : j.before !== undefined ? withArchiveContent(file, j.archive, j.before) : withoutArchive(file, j.archive)));
        p.changed();
        if (!out.ok) return out;
        // Only now is it taken back: until here a second press goes on where this one stopped
        stack.pop();
        this.restored.delete(j);
        return ok({ path: back.value, left, ...(j.archive !== null && out.value.text?.includes(`%% aio-note ${j.archive} %%`) ? { kept: true as const } : {}) });
    }
}
