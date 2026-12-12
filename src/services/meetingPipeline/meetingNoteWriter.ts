/**
 * Stage 6: write the rendered note, idempotently. The write marker (`write=<writeId>` inside the first owned block's opening comment)
 * makes a retry after a crash safe: if the note already carries this write's marker the edit is not repeated, the journal just moves on.
 *
 * `planWrite` is the pure decision, run against the note's CURRENT text inside the edit (so a keystroke between read and write cannot
 * be lost). Order: already applied, refuse, untouched import (replace the body), edited by the person (insert after their text).
 */
import { Result, err, ok } from '../../core/result';
import { advance, type JournalEntry } from './processingJournal';
import {
    GLANCE_OPEN, GLANCE_CLOSE, VOICE_OPEN, VOICE_CLOSE, MINUTES_OPEN, MINUTES_CLOSE, ACTIONS_HEADING, lintMeetingNote, renderNoteBody, withMeetingFrontmatter,
    type NoteContent, type RenderOptions,
} from './meetingNoteFormat';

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

export function planWrite(current: string, entry: Pick<JournalEntry, 'meetingId' | 'kind'>, content: NoteContent, opts: RenderOptions): WritePlan {
    if (current.includes(`write=${opts.writeId}`) && (current.includes(GLANCE_OPEN) || current.includes(VOICE_OPEN))) return { kind: 'already' };
    const { fm, body } = frontmatterOf(current);
    const id = /^aio-meeting-id:\s*(\S+)\s*$/m.exec(fm)?.[1];
    if (id !== entry.meetingId) return { kind: 'refuse', code: 'plaud-process-note-changed' };
    if (current.includes(GLANCE_OPEN) || current.includes(VOICE_OPEN)) return { kind: 'refuse', code: 'plaud-process-note-changed' };
    if (body.split(/\r?\n/).some((l) => l.trim() === ACTIONS_HEADING)) return { kind: 'refuse', code: 'plaud-process-note-has-actions' };

    const rendered = renderNoteBody(content, opts);
    if (lintMeetingNote(rendered).length > 0) return { kind: 'refuse', code: 'plaud-process-render-invalid' };

    const adds = { 'aio-note-type': entry.kind, 'aio-actions': 'pending' };
    if (isUntouchedImport(body)) {
        // Keep the title and the audio embed, then the rendered sections.
        const kept = body.split(/\r?\n/).filter((l) => l.trim() !== '');
        const head = withMeetingFrontmatter(current.slice(0, current.length - body.length), adds, MEETING_CSS_CLASS);
        return { kind: 'write', text: `${head}\n${kept.join('\n\n')}\n\n${rendered}` };
    }
    // The person has edited the note: their text stays, the rendered sections are inserted after it.
    const head = withMeetingFrontmatter(current.slice(0, current.length - body.length), adds, MEETING_CSS_CLASS);
    return { kind: 'write', text: `${head}${body.replace(/\s+$/, '')}\n\n${rendered}` };
}

export interface WriterPorts {
    readText(path: string): Promise<Result<string | null>>;
    /** One composite edit, no review (the person's consent is the gate). The recompute sees the live text. */
    editNote(path: string, baseline: string, recompute: (current: string) => Result<string>): Promise<Result<void>>;
    notePathAllowed(path: string): boolean;
    saveEntry(entry: JournalEntry): Promise<Result<void>>;
    uuid(): string;
    now(): Date;
}

export async function writeMeetingNote(entry: JournalEntry, content: NoteContent, p: WriterPorts, base: Omit<RenderOptions, 'writeId'>): Promise<Result<JournalEntry>> {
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
    const opts: RenderOptions = { ...base, writeId };

    let refusal: string | null = null;
    const first = planWrite(text.value, entry, content, opts);
    if (first.kind === 'refuse') return err(first.code);
    if (first.kind !== 'already') {
        const edited = await p.editNote(entry.notePath, text.value, (current) => {
            const plan = planWrite(current, entry, content, opts);
            if (plan.kind === 'refuse') { refusal = plan.code; return err(plan.code); }
            if (plan.kind === 'already') return ok(current);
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

const BLOCKS: ReadonlyArray<readonly [string, string]> = [[GLANCE_OPEN, GLANCE_CLOSE], [VOICE_OPEN, VOICE_CLOSE], [MINUTES_OPEN, MINUTES_CLOSE]];

/** The span of one owned block (open marker line through close marker), or null when the note lacks it. */
function blockSpan(text: string, open: string, close: string): { start: number; end: number } | null {
    const start = text.indexOf(open);
    if (start < 0) return null;
    const closeAt = text.indexOf(close, start);
    return closeAt < 0 ? null : { start, end: closeAt + close.length };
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
