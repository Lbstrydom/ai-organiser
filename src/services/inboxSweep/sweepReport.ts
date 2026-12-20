/**
 * The sweep report: a living note that gets one dated, plugin-owned section per run. Pure.
 *
 *   <!-- aio:sweep run=<runId> -->
 *   ## Sweep <date>
 *   - [ ] <text> <context> ([[<source path>]]) <!-- aio:task id=aio-<uuid> -->
 *   <!-- /aio:sweep -->
 *
 * Task text and context are INLINE DATA ONLY. The serialiser collapses newlines and control
 * characters, neutralises comment delimiters (a payload can never synthesise a marker), escapes
 * wiki-link delimiters, truncates to a cap and restricts the context to the known `@` set. The
 * parser requires exactly one start and one end marker for the run, in order, not nested, with only
 * task lines between them, and returns the set of task ids actually present, which is what crash
 * recovery compares with the approval record.
 */
import { Result, ok, err } from '../../core/result';
import { assertWritable, normalisePath, type ProtectedSource } from '../../core/protectedPaths';
import { nonBodyLines } from '../../utils/markdownRegions';
import { DEFAULT_SWEEP_CONTEXTS } from './sweepContexts';
import { parseSweepLine } from './sweepLineForm';

export const RUN_ID_PATTERN = /^run-[0-9a-z]{6,24}$/;
export const TASK_ID_PATTERN = /^aio-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const MAX_TASK_TEXT = 300;

export interface ReportTask {
    id: string;
    text: string;
    context: string;
    sourcePath: string;
    /** The context set the task was approved under (absent: the built-in set) */
    contexts?: readonly string[];
}

export const startMarker = (runId: string): string => `<!-- aio:sweep run=${runId} -->`;
export const endMarker = '<!-- /aio:sweep -->';

/** Make arbitrary text safe to place on one report line. */
export function sanitizeInline(raw: string, max = MAX_TASK_TEXT): string {
    let s = [...raw].map((ch) => { const c = ch.charCodeAt(0); return c < 32 || c === 127 || c === 0x2028 || c === 0x2029 ? ' ' : ch; }).join('').replace(/\s+/g, ' ').trim();
    s = s.replace(/<!--/g, '< !--').replace(/-->/g, '-- >');
    s = s.replace(/\[\[/g, '\\[\\[').replace(/\]\]/g, '\\]\\]');
    // A leading checkbox pattern would read as a nested task.
    s = s.replace(/^\[[ xX]\]\s*/, '');
    if (s.length > max) s = `${s.slice(0, max - 1).trimEnd()}…`;
    return s;
}

export function safeContext(context: string, allowed: readonly string[] = DEFAULT_SWEEP_CONTEXTS): string {
    return allowed.includes(context) ? context : '';
}

/** A vault path can become a `[[link]]` only when it contains none of the characters links cannot hold. */
export function isLinkSafePath(path: string): boolean {
    return path !== '' && !/[[\]#^|\n\r]/.test(path) && !path.includes('<!--') && !path.includes('-->');
}

function sourceRef(path: string): string {
    return isLinkSafePath(path) ? `[[${path}]]` : `source: ${sanitizeInline(path, 200).replace(/[()[\]#^|]/g, ' ').replace(/\s+/g, ' ').trim()}`;
}

export function renderTaskLine(task: ReportTask): Result<string> {
    if (!TASK_ID_PATTERN.test(task.id)) return err('invalid-task-id');
    const text = sanitizeInline(task.text);
    if (text === '') return err('empty-task');
    const context = safeContext(task.context, task.contexts);
    return ok(`- [ ] ${text}${context ? ` ${context}` : ''} (${sourceRef(task.sourcePath)}) <!-- aio:task id=${task.id} -->`);
}

/** One section for a run. `err` when the run id or any task is invalid, so nothing malformed is ever written. */
export function renderSection(runId: string, dateIso: string, tasks: readonly ReportTask[]): Result<string> {
    if (!RUN_ID_PATTERN.test(runId)) return err('invalid-run-id');
    const day = /^\d{4}-\d{2}-\d{2}/.exec(dateIso)?.[0];
    if (!day) return err('invalid-date');
    const lines: string[] = [];
    for (const task of tasks) {
        const line = renderTaskLine(task);
        if (!line.ok) return err(line.error);
        lines.push(line.value);
    }
    return ok([startMarker(runId), `## Sweep ${day}`, ...lines, endMarker].join('\n'));
}

export type SectionState =
    | { state: 'absent' }
    | { state: 'ok'; ids: string[]; start: number; end: number }
    | { state: 'conflict' };

const TASK_LINE = /^- \[[ xX]\] .* <!-- aio:task id=(aio-[0-9a-f-]{36}) -->$/;

/** Find this run's section in the report note and read the task ids it holds. */
export function findSection(text: string, runId: string): SectionState {
    const start = startMarker(runId);
    const lines = text.split('\n');
    const hidden = nonBodyLines(lines);
    const visible = lines.map((l, i) => (hidden[i] ? l.replace(/[^\r]/g, ' ') : l)).join('\n');
    const lineAt = (marker: string): number[] => {
        const at: number[] = [];
        for (let i = visible.indexOf(marker); i !== -1; i = visible.indexOf(marker, i + marker.length)) {
            const before = i === 0 ? '\n' : visible[i - 1];
            const after = visible[i + marker.length] ?? '\n';
            if (before === '\n' && (after === '\n' || after === '\r')) at.push(i);
        }
        return at;
    };
    const starts = lineAt(start);
    // The end marker is shared by every run, so only the one after our start counts.
    const ends = lineAt(endMarker);
    if (starts.length === 0) return { state: 'absent' };
    if (starts.length !== 1) return { state: 'conflict' };
    const end = ends.find((e) => e > starts[0]);
    if (end === undefined) return { state: 'conflict' };
    const inner = visible.slice(starts[0] + start.length, end);
    if (inner.includes('<!-- aio:sweep ')) return { state: 'conflict' }; // nested
    const ids: string[] = [];
    let sawHeading = false;
    for (const raw of inner.split('\n')) {
        const line = raw.replace(/\r$/, '');
        if (line.trim() === '') continue;
        if (!sawHeading && /^## Sweep \d{4}-\d{2}-\d{2}/.test(line)) { sawHeading = true; continue; }
        const m = TASK_LINE.exec(line);
        if (!m) return { state: 'conflict' };
        if (!TASK_ID_PATTERN.test(m[1])) return { state: 'conflict' };
        ids.push(m[1]);
    }
    if (new Set(ids).size !== ids.length) return { state: 'conflict' };
    return { state: 'ok', ids, start: starts[0], end: end + endMarker.length };
}

const SWEEP_HEADING = /^## Sweep (\d{4}-\d{2}-\d{2})(?: \((\d+)\))?\s*$/;

/** A second section on the same day would repeat the heading "Sweep <date>": number it, so the report's headings stay distinct. */
function numberRepeatedHeading(text: string, section: string): string {
    const lines = section.split('\n');
    const at = lines.findIndex((l) => SWEEP_HEADING.test(l));
    if (at === -1) return section;
    const day = SWEEP_HEADING.exec(lines[at])?.[1];
    // The next free number: one past the highest already used that day (an unnumbered heading counts as 1), so edited or sparse numbering never repeats one.
    let highest = 0;
    for (const l of text.split('\n')) {
        const m = SWEEP_HEADING.exec(l);
        if (m && m[1] === day) highest = Math.max(highest, m[2] ? Number(m[2]) : 1);
    }
    if (highest === 0) return section;
    lines[at] = `## Sweep ${day} (${highest + 1})`;
    return lines.join('\n');
}

/** Append a section to the report text, or leave it unchanged when this run's section is already there. */
export function appendSection(text: string, runId: string, section: string): Result<string> {
    const found = findSection(text, runId);
    if (found.state === 'conflict') return err('marker-conflict');
    if (found.state === 'ok') return ok(text);
    const numbered = numberRepeatedHeading(text, section);
    // Only separators are added; the user's own text is kept as it is.
    const sep = text === '' || /\n\r?\n$/.test(text) ? '' : text.endsWith('\n') ? '\n' : '\n\n';
    const composed = `${text}${sep}${numbered}\n`;
    // The result must read back as exactly this run's section (an unclosed fence in the note would hide it).
    const check = findSection(composed, runId);
    return check.state === 'ok' ? ok(composed) : err('marker-conflict');
}

/**
 * Tick the report lines of tasks done in Google: `- [ ]` becomes `- [x]` on a task line whose id is in `ids`. Only task lines in the
 * body count (never inside a code block or comment); a line already ticked is left alone, and nothing is ever unticked. Returns the
 * new text, the ids whose line was found (ticked now or already), and how many were ticked now.
 */
export function tickDone(text: string, ids: ReadonlySet<string>): { text: string; found: string[]; ticked: number } {
    const lines = text.split('\n');
    const hidden = nonBodyLines(lines);
    const found: string[] = [];
    let ticked = 0;
    const out = lines.map((raw, i) => {
        if (hidden[i]) return raw;
        const line = raw.replace(/\r$/, '');
        const m = TASK_LINE.exec(line);
        if (!m || !ids.has(m[1])) return raw;
        found.push(m[1]);
        if (!line.startsWith('- [ ] ')) return raw;
        ticked++;
        return `- [x] ${raw.slice(6)}`;
    });
    return { text: out.join('\n'), found, ticked };
}

/** Recovery decision for the report step: compare the ids in the note with the approval record's. */
export function reconcileReport(text: string, runId: string, expectedIds: readonly string[]): 'done' | 'redo' | 'conflict' {
    const found = findSection(text, runId);
    if (found.state === 'absent') return 'redo';
    if (found.state === 'conflict') return 'conflict';
    const have = new Set(found.ids);
    return have.size === expectedIds.length && expectedIds.every((id) => have.has(id)) ? 'done' : 'conflict';
}

/**
 * The report note path: vault-relative, a Markdown file, not hidden, not inside a protected folder.
 * Returns the normalised path.
 */
export function validateReportPath(raw: string, protectedFolders: ProtectedSource): Result<string> {
    const trimmed = raw.trim();
    if (trimmed === '' || /^([a-zA-Z]:|[\\/])/.test(trimmed) || trimmed.split(/[\\/]/).includes('..')) return err('sweep-report-invalid');
    const path = normalisePath(trimmed);
    if (path === '' || path.startsWith('.') || path.includes('/.') || !path.toLowerCase().endsWith('.md')) return err('sweep-report-invalid');
    if (!assertWritable(protectedFolders, 'create', path).ok) return err('protected-path');
    return ok(path);
}

// ---- reading the report (the weekly rhythm: what you wait for from a person) --------------------------------------------------------------

/** A report this big is not read: that is a failure to say so, never an empty list. */
export const MAX_REPORT_CHARS = 2 * 1024 * 1024;

export interface ReportItem {
    id: string;
    /** The line's words, without the context and the source */
    text: string;
    ticked: boolean;
    /** The day of the section the line is in */
    day: string;
    /** The note it came from, when the line links one */
    source: string | null;
    /** A waiting-for line: with the name when it is written `Waiting for <name>: ` (the old `Waiting: ` has none) */
    waiting: { name: string | null } | null;
    /** Zero-based line index in the report */
    line: number;
}

const validDay = (day: string): boolean => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
    if (!m) return false;
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
};

/**
 * The person a line says it waits for: the text between "Waiting for " and the first ": ", freed of link and escape characters. Nothing for the
 * old `Waiting: ` form, an empty name or any other line. Whether the name belongs to a person is decided elsewhere, by the same exact rule as
 * every name.
 */
export function waitingNameOf(text: string): string | null {
    const form = parseSweepLine(text);
    if (form.kind !== 'waiting_for' || form.name === null) return null;
    const name = form.name.replace(/\\(.)/g, '$1').replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1').replace(/[[\]\\]/g, '').trim();
    return name === '' ? null : name;
}

const ID_TAIL = / <!-- aio:task id=(aio-[0-9a-f-]{36}) -->$/;
const LINK_OPEN = ' ([[';
const SOURCE_OPEN = ' (source: ';

/**
 * Split `<words> ([[<note>]]) <!-- aio:task id=... -->` (or `(source: ...)` in place of the link) into its parts. One pass from the end, a few
 * delimiter searches: a line of any length, however malformed, costs about its own length (a pattern with a lazy prefix tried every opening
 * again and scanned on from each).
 */
function splitTaskLine(text: string): { words: string; link: string | undefined; id: string } | null {
    const tail = ID_TAIL.exec(text.length > 80 ? text.slice(-80) : text);
    if (!tail) return null;
    const head = text.slice(0, text.length - tail[0].length);
    if (!head.endsWith(')')) return null;
    const candidates: Array<{ at: number; link?: string }> = [];
    // The link form: the note's name holds no `]`, so only the last opening can reach the end.
    const link = head.lastIndexOf(LINK_OPEN);
    if (link >= 0 && head.endsWith(']])')) {
        const name = head.slice(link + LINK_OPEN.length, head.length - 3);
        if (name.length > 0 && !name.includes(']')) candidates.push({ at: link, link: name });
    }
    // The text form holds no `)`: again only the last opening can reach the end.
    const source = head.lastIndexOf(SOURCE_OPEN);
    if (source >= 0 && !head.slice(source + SOURCE_OPEN.length, head.length - 1).includes(')')) candidates.push({ at: source });
    if (candidates.length === 0) return null;
    // The link form is what this plugin writes for a note; a `(source: ` inside the words must not outrank a whole trailing link.
    const first = candidates.find((c) => c.link !== undefined) ?? candidates[0];
    return { words: head.slice(0, first.at), link: first.link, id: tail[1] };
}

/**
 * Every well-formed task line of every dated sweep section: id, words, tick, section day, source note and (waiting lines) the name. Only lines in
 * the body count, never inside code; a section without a real date is skipped, and so is a line that is not exactly the shape this plugin writes.
 */
export function readReportItems(text: string): Result<ReportItem[]> {
    if (text.length > MAX_REPORT_CHARS) return err('sweep-report-too-large');
    const lines = text.split('\n').map((l) => l.replace(/\r$/, ''));
    const hidden = nonBodyLines(lines);
    const out: ReportItem[] = [];
    let day: string | null = null;
    lines.forEach((line, i) => {
        if (hidden[i]) return;
        if (line === endMarker) { day = null; return; }
        const heading = SWEEP_HEADING.exec(line);
        if (heading) { day = validDay(heading[1]) ? heading[1] : null; return; }
        if (/^#{1,6} /.test(line)) { day = null; return; }
        if (day === null) return;
        const box = /^- \[([ xX])\] (.*)$/.exec(line);
        const m = box ? splitTaskLine(box[2]) : null;
        if (!box || !m || !TASK_ID_PATTERN.test(m.id)) return;
        // The context (`@home`) is not part of the words.
        const words = m.words.replace(/ @[A-Za-z0-9_-]+$/, '');
        const source = m.link ? m.link.split('|')[0].split('#')[0] : null;
        const isWaiting = parseSweepLine(words).kind === 'waiting_for';
        out.push({ id: m.id, text: words, ticked: box[1] !== ' ', day, source, waiting: isWaiting ? { name: waitingNameOf(words) } : null, line: i });
    });
    return ok(out);
}
