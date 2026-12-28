/**
 * Stage 6: write the rendered note, idempotently. The write marker (`write=<writeId>` inside the first owned block's opening comment)
 * makes a retry after a crash safe: if the note already carries this write's marker the edit is not repeated, the journal just moves on.
 *
 * `planWrite` is the pure decision, run against the note's CURRENT text inside the edit (so a keystroke between read and write cannot
 * be lost). Order: already applied, refuse, untouched import (replace the body), edited by the person (insert after their text).
 */
import { MINE_HEADING, NOBODY_HEADING, OTHERS_HEADING } from './noteHeadings';
import { toOrderTwo } from './meetingNoteOrder';
import { Result, err, ok } from '../../core/result';
import { advance, type JournalEntry } from './processingJournal';
import {
    GLANCE_OPEN, GLANCE_CLOSE, VOICE_OPEN, VOICE_CLOSE, MINUTES_OPEN, MINUTES_CLOSE, lintMeetingNote, renderNoteBody, withLayoutKey, withMeetingFrontmatter,
    type NoteContent, type RenderOptions, isLevels, drawActionIds, writtenActions,
} from './meetingNoteFormat';
import { actionsHeadingFor, layoutGuard } from './meetingActions';
import { finalizeBrief } from './execBriefFinish';
import { lintBrief } from './execBriefRender';
import { lintLevels } from './levelsRender';
import { putDocuments, takeDocuments } from './meetingDocs/documentBlock';
import { putTaskLists, takeTaskLists } from './meetingDocs/taskBlock';
import { stripNamesWaiting } from './namesWaitingBlock';
import { withTypedTasks, type TypedTask } from './join/placeholderText';
import { withoutPending } from './join/pendingUpdate';

export const MEETING_CSS_CLASS = 'ai-organiser-meeting';

export type WritePlan =
    | { kind: 'already' }
    | { kind: 'refuse'; code: string }
    | { kind: 'write'; text: string };

const frontmatterOf = (text: string): { fm: string; body: string } => {
    const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
    return m ? { fm: m[1], body: text.slice(m[0].length) } : { fm: '', body: text };
};

/** True when the body holds nothing but the title heading and the audio embed: the importer's own bytes. */
export function isUntouchedImport(body: string): boolean {
    const lines = body.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '');
    return lines.length > 0 && lines.every((l) => /^#\s+\S/.test(l) || /^!\[\[[^\]]+\]\]$/.test(l));
}

/**
 * The lines outside fenced code blocks: a marker shown there is an example. A fence that is never closed counts as plain text, so a
 * summary written below it is still found and is not written a second time.
 */
export function linesOutsideCode(text: string): string[] {
    const out: string[] = [];
    let fence: { ch: string; len: number; from: number } | null = null;
    for (const line of text.split(/\r?\n/)) {
        const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
        const closes = fence !== null && f !== null && f[1][0] === fence.ch && f[1].length >= fence.len && line.trim() === f[1];
        if (fence !== null && closes) { out.length = fence.from; fence = null; continue; }
        if (fence === null && f) fence = { ch: f[1][0], len: f[1].length, from: out.length };
        out.push(line);
    }
    return out;
}

export function planWrite(current: string, entry: Pick<JournalEntry, 'meetingId' | 'kind'>, content: NoteContent, opts: WriteOptions): WritePlan {
    const { fm, body: whole } = frontmatterOf(current);
    // With documents on, a block added before the summary was written is set aside: the note is judged without it and gets it back.
    // The "Name the speakers" line of a recording that waited is not the person's text: it goes, and the summary is written without it.
    const { rest, block } = opts.documents ? takeDocuments(stripNamesWaiting(whole)) : { rest: stripNamesWaiting(whole), block: '' };
    const { rest: body, block: lists } = opts.taskLists ? takeTaskLists(rest) : { rest, block: '' };
    const withBlocks = (note: string): string => putTaskLists(putDocuments(note, block), lists);
    const id = /^["']?aio-meeting-id["']?[ \t]*:[ \t]*["']?([^\s"']+)["']?[ \t]*$/m.exec(fm)?.[1];
    // Identity first: a marker in a note that now belongs to another meeting proves nothing about this write.
    if (id !== entry.meetingId) return { kind: 'refuse', code: 'plaud-process-note-changed' };
    // The marker must be this write's, inside the opening comment of an owned block (not an example in a code block of the person's text).
    // An owned marker starts its line, as `blockSpan` reads it, so one in a quote, a list or a sentence is the person's text too.
    const opened = linesOutsideCode(current).filter((l) => l.startsWith(GLANCE_OPEN) || l.startsWith(VOICE_OPEN));
    if (opened.some((l) => l.includes(` write=${opts.writeId} -->`))) return { kind: 'already' };
    if (opened.length > 0) return { kind: 'refuse', code: 'plaud-process-note-changed' };
    // A note with an Actions section of the person's own is refused in either layout, as it always was.
    if (body.split(/\r?\n/).some((l) => l.trim() === actionsHeadingFor('classic'))) return { kind: 'refuse', code: 'plaud-process-note-has-actions' };
    // The actions heading of the layout written. A brief note is made only for a note without a Next steps heading of the person's own
    // (plan D6 1a): one that appeared since is a changed note, made again.
    const stored = content.kind === 'meeting' && content.layout !== undefined ? content : null;
    const brief = stored?.brief ?? null;
    const layout = stored?.layout ?? 'classic';
    const heading = actionsHeadingFor(layout);
    const taken = layout === 'levels' ? [heading, MINE_HEADING, NOBODY_HEADING, OTHERS_HEADING] : [heading];
    if (brief && linesOutsideCode(body).some((l) => taken.includes(l.trim()))) return { kind: 'refuse', code: 'plaud-process-note-changed' };

    const rendered = renderNoteBody(content, opts);
    if (lintMeetingNote(rendered, heading).length > 0 || (brief && (isLevels(layout) ? lintLevels(rendered, layout).length > 0 : lintBrief(rendered, brief).length > 0))) return { kind: 'refuse', code: 'plaud-process-render-invalid' };

    const adds: Record<string, string> = { 'aio-note-type': entry.kind, 'aio-actions': 'pending' };
    // The brief layout is bound to the note by its property, written together with its content (plan D5, D6), through the one YAML-aware
    // seam for that property; then "Your move" is made from the action lines as written
    const finish = (text: string): WritePlan => {
        if (layout === 'levels') text = toOrderTwo(text, opts.myNames);
        if (!brief) {
            // A note that already names another layout (a template, a copied note) would have its actions looked for under another heading
            const named = layoutGuard(current);
            if (named.ok && named.value === 'classic') return { kind: 'write', text };
            const bare = withLayoutKey(text, 'classic');
            return bare === null ? { kind: 'refuse', code: 'plaud-process-note-changed' } : { kind: 'write', text: bare };
        }
        const keyed = withLayoutKey(text, layout);
        if (keyed === null) return { kind: 'refuse', code: 'plaud-process-note-changed' };
        const typed = withTypedTasks(keyed, entry.meetingId, opts.typedTasks ?? [], opts.myNames);
        if (!typed.ok) return { kind: 'refuse', code: typed.error };
        const made = finalizeBrief(typed.value.text, brief, opts.myNames);
        return made.ok ? { kind: 'write', text: made.value } : { kind: 'refuse', code: made.error };
    };
    // Tasks typed in a note that was joined before the summary: in the list from its first writing, before "Your move" is made from it
    const done = (text: string): WritePlan => {
        const plan = finish(text);
        if (plan.kind !== 'write') return plan;
        const typed = brief ? ok({ text: plan.text }) : withTypedTasks(plan.text, entry.meetingId, opts.typedTasks ?? [], opts.myNames);
        return typed.ok ? { kind: 'write', text: withoutPending(typed.value.text, opts.seenUpdate ?? null) } : { kind: 'refuse', code: typed.error };
    };
    if (isUntouchedImport(body)) {
        // Keep the title and the audio embed, then the rendered sections. The importer's heading (a bare timestamp without a Plaud
        // subscription) gives way to the generated title, but only while it reads exactly as imported: a heading the person retyped stays.
        const imported = new Set((opts.importedHeadings ?? []).map((h) => `# ${h}`));
        let titled = false;
        const kept = body.split(/\r?\n/).filter((l) => l.trim() !== '').map((l) => {
            if (titled || !content.title || !imported.has(l.trim())) return l;
            titled = true;
            return `# ${content.title}`;
        });
        const head = withMeetingFrontmatter(current.slice(0, current.length - whole.length), adds, MEETING_CSS_CLASS);
        return done(withBlocks(`${head}\n${kept.join('\n\n')}\n\n${rendered}`));
    }
    // The person has edited the note: their text stays, the rendered sections are inserted after it.
    const head = withMeetingFrontmatter(current.slice(0, current.length - whole.length), adds, MEETING_CSS_CLASS);
    return done(withBlocks(`${head}${body.replace(/\s+$/, '')}\n\n${rendered}`));
}

/** `documents`: meeting documents are on here, so a documents block in the note is not the person's own text. */
export type WriteOptions = RenderOptions & { documents?: boolean; /** The same for shared task lists. */ taskLists?: boolean; /** Open tasks of the notes that joined this meeting */ typedTasks?: readonly TypedTask[]; /** The `aio-update` the content was made with */ seenUpdate?: string | null };

export interface WriterPorts {
    readText(path: string): Promise<Result<string | null>>;
    /** One composite edit, no review (the person's consent is the gate). The recompute sees the live text. */
    editNote(path: string, baseline: string, recompute: (current: string) => Result<string>): Promise<Result<void>>;
    notePathAllowed(path: string): boolean;
    /** For content made with the person's answer: null while that answer still counts, else the code. Asked right before the note changes. */
    answerCounts?(): string | null;
    /** Keeps what the write will need afterwards (which speaker each action came from) and gives the action ids; before the note changes */
    receipt?(writeId: string): Promise<Result<readonly string[]>>;
    /** The ids the actions are written with, for a note made again: those the person decided on keep theirs */
    keepIds?(drawn: readonly string[]): readonly string[];
    saveEntry(entry: JournalEntry): Promise<Result<void>>;
    uuid(): string;
    now(): Date;
}

export async function writeMeetingNote(entry: JournalEntry, content: NoteContent, p: WriterPorts, base: Omit<WriteOptions, 'writeId'>): Promise<Result<JournalEntry>> {
    if (!p.notePathAllowed(entry.notePath)) return err('plaud-process-kept-out');
    const writeId = entry.writeId ?? p.uuid();
    // The write id is persisted before the edit, so a crash after the edit is recognised by its marker.
    const writing = entry.stage === 'writing' && entry.writeId ? entry : advance(entry, 'writing', p.now(), { writeId });
    if (writing !== entry) {
        const saved = await p.saveEntry(writing);
        if (!saved.ok) return err(saved.error);
    }
    const text = await p.readText(entry.notePath);
    if (!text.ok) return err(text.error);
    if (text.value === null) return err('plaud-process-note-changed');
    let opts: WriteOptions = { ...base, writeId };

    let refusal: string | null = null;
    const first = planWrite(text.value, entry, content, opts);
    if (first.kind === 'refuse') return err(first.code);
    if (first.kind !== 'already') {
        const changed = p.answerCounts?.() ?? null;
        if (changed !== null) return err(changed);
        if (p.receipt) {
            const ids = await p.receipt(writeId);
            if (!ids.ok) return err(ids.error);
            opts = { ...opts, actionIds: ids.value };
        }
        if (p.keepIds) opts = { ...opts, actionIds: p.keepIds(opts.actionIds?.length === writtenActions(content.actions).length ? opts.actionIds : drawActionIds(writtenActions(content.actions).length)) };
        const edited = await p.editNote(entry.notePath, text.value, (current) => {
            const plan = planWrite(current, entry, content, opts);
            if (plan.kind === 'refuse') { refusal = plan.code; return err(plan.code); }
            if (plan.kind === 'already') return ok(current);
            const late = p.answerCounts?.() ?? null;
            if (late !== null) { refusal = late; return err(late); }
            return ok(plan.text);
        });
        if (!edited.ok) return err(refusal ?? edited.error);
    }
    const done = advance(writing, 'written', p.now());
    const saved = await p.saveEntry(done);
    if (!saved.ok) return err(saved.error);
    return ok(done);
}

// ---- regenerate: only the two owned blocks -----------------------------------------------------------------------------------------

export const BLOCKS: ReadonlyArray<readonly [string, string]> = [[GLANCE_OPEN, GLANCE_CLOSE], [VOICE_OPEN, VOICE_CLOSE], [MINUTES_OPEN, MINUTES_CLOSE]];

/** The span of one owned block (open marker line through close marker), or null when the note lacks it. */
export function blockSpan(text: string, open: string, close: string): { start: number; end: number } | null {
    // Marker LINES outside fenced code: an example of a block in the person's text is not the owned block.
    let offset = 0;
    let fence: { ch: string; len: number } | null = null;
    let start = -1;
    for (const line of text.split('\n')) {
        const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
        if (fence !== null) {
            if (f && f[1][0] === fence.ch && f[1].length >= fence.len && line.trim() === f[1]) fence = null;
        } else if (f) {
            fence = { ch: f[1][0], len: f[1].length };
        } else if (start < 0 && line.startsWith(open)) {
            start = offset;
        } else if (start >= 0 && line.trim() === close) {
            return { start, end: offset + line.trimEnd().length };
        }
        offset += line.length + 1;
    }
    return null;
}

/**
 * Replace the owned blocks of `current` with those of `rendered`, and nothing else: the person's Actions, edits and frontmatter are
 * untouched. Null when no owned block could be replaced (the note was changed so the blocks are gone).
 */
export function replaceOwnedBlocks(current: string, rendered: string): string | null {
    let out = current;
    let replaced = 0;
    for (const [open, close] of BLOCKS) {
        const fresh = blockSpan(rendered, open, close);
        const old = blockSpan(out, open, close);
        if (!fresh || !old) continue;
        out = out.slice(0, old.start) + rendered.slice(fresh.start, fresh.end) + out.slice(old.end);
        replaced++;
    }
    return replaced > 0 ? out : null;
}
