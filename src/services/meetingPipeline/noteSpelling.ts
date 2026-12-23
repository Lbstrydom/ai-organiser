/**
 * Corrects words in a finished meeting note without a model: in the summary, the minutes and the text of open actions, and nowhere else.
 * The person's own text, the headings of the actions, ids, fields, links, comments, code and every action that was decided on stay as they
 * are, and a part of a date, a time or an amount is never changed. A note whose structure would change is refused. Pure.
 */
import { Result, err, ok } from '../../core/result';
import { WHY_LINE, layoutGuard, parseMeetingActions, whyLineOf, type ActionLine, type ParsedActions } from './meetingActions';
import { DECISIONS_CLOSE, DECISIONS_OPEN, GLANCE_CLOSE, GLANCE_OPEN, MINUTES_CLOSE, MINUTES_OPEN, fencedLines } from './meetingNoteFormat';
import { blockSpan } from './meetingNoteWriter';
import { corrector, type Corrector, type CorrectionRule } from './transcriptCorrections';

export const SPELLING_REFUSED = 'meeting-note-spelling-refused';

/** `actions`: open actions whose words changed. `decidedLeft`: decided ones that keep a wrong word. */
export interface NoteCorrection { text: string; words: number; actions: number; decidedLeft: number }

/** What is not words: never changed, and never joined by a spelling of two words */
const FIXED = new RegExp([
    '<!--[\\s\\S]*?(?:-->|(?![\\s\\S]))',
    '^[> \\t]*(`{3,}|~{3,})[^\\n]*\\n[\\s\\S]*?(?:^[> \\t]*\\1[`~]*[ \\t]*$|(?![\\s\\S]))',
    '(`+)[^`\\n](?:[^\\n]*?[^`\\n])??\\2(?!`)',
    '!?\\[\\[[^\\]\\n]*\\]\\]',
    '\\]\\([^)\\n]*\\)',
    '\\[[^\\]\\n]*\\]\\[\\]',
    '\\]\\[[^\\]\\n]+\\]',
    '^[> \\t]*\\[[^\\]\\n]+\\]:[^\\n]*',
    '<[/a-zA-Z][^>\\n]*>',
    '\\b(?:https?://|www\\.)[^\\s)>\\]]+',
    '[\\w.+-]{1,64}@[\\w.-]+',
    '\\[[^\\]\\n]*::[^\\]\\n]*\\]',
    '\\([\\w -]+::[^)\\n]*\\)',
    '\\[![^\\]\\n]*\\]',
    '[([]\\d{1,2}(?::\\d{2}){1,2}[)\\]]',
    '(?:^|[ \\t])\\^[\\w-]+',
    '#[\\p{L}\\p{N}/_-]+',
    '\\r?\\n',
].join('|'), 'gmu');
const LEAD = /^[>\s]*(?:(?:[-*+]|\d+[.)])\s+|#{1,6}\s+)?/;
const ACTION = /^(\s*[-*+]\s+\[[ xX]\]\s+)(.*)$/s;

function correctPart(text: string, fix: Corrector): { text: string; count: number } {
    let out = '';
    let at = 0;
    let count = 0;
    const words = (part: string): void => { const r = fix(part); out += r.text; count += r.count; };
    for (const m of text.matchAll(FIXED)) {
        words(text.slice(at, m.index));
        out += m[0];
        at = m.index + m[0].length;
    }
    words(text.slice(at));
    return { text: out, count };
}

const open = (l: ActionLine, parsed: ParsedActions, decided: ReadonlySet<string>): boolean => l.blockId !== undefined && !parsed.duplicateIds.has(l.blockId) && !l.ticked && !decided.has(l.blockId);

/** Only the open actions. `decided`: those that were sent or settled in any other way. */
function correctActionLines(note: string, fix: Corrector, decided: ReadonlySet<string>): NoteCorrection {
    const parsed = parseMeetingActions(note, [], false);
    const lines = note.split('\n');
    const fenced = fencedLines(lines);
    const total = { words: 0, actions: 0, decidedLeft: 0 };
    for (const l of parsed.lines) {
        const m = ACTION.exec(lines[l.line - 1]);
        // A line without an id is the person's own.
        if (!m || l.blockId === undefined) continue;
        const done = correctPart(m[2], fix);
        // The app's own Why line under it is spelled with it
        const k = l.why === undefined ? -1 : whyLineOf(lines, fenced, l.line - 1);
        const why = k < 0 ? null : WHY_LINE.exec(lines[k])!;
        const said = why ? correctPart(why[2], fix) : null;
        const count = done.count + (said?.count ?? 0);
        if (count === 0) continue;
        if (!open(l, parsed, decided)) { total.decidedLeft++; continue; }
        lines[l.line - 1] = m[1] + done.text;
        if (why && said) lines[k] = why[1] + said.text + why[3];
        total.words += count;
        total.actions++;
    }
    return { text: lines.join('\n'), ...total };
}

/** The same lines with the same marks, fixed parts and cells; the same actions, but for the words of open ones. */
function sameStructure(before: string, after: string, decided: ReadonlySet<string>): boolean {
    const fixed = (t: string): string => Array.from(t.matchAll(FIXED), (m) => m[0]).join('\u0000');
    const marks = (t: string): string => JSON.stringify(t.split('\n').map((l) => [LEAD.exec(l)![0], l.split('|').length]));
    if (fixed(before) !== fixed(after) || marks(before) !== marks(after)) return false;
    const [a, b] = [parseMeetingActions(before, [], false), parseMeetingActions(after, [], false)];
    return a.lines.length === b.lines.length && a.lines.every((x, i) => {
        const y = b.lines[i];
        return x.blockId === y.blockId && x.heading === y.heading && x.ticked === y.ticked && x.due === y.due && x.at === y.at && x.line === y.line && x.under === y.under && (open(x, a, decided) || x.text === y.text);
    });
}

/** After a summary was written again: the open actions, which it does not touch. Null when that cannot be done safely. */
export function correctActions(note: string, rules: readonly CorrectionRule[], decided: ReadonlySet<string>): NoteCorrection | null {
    if (!layoutGuard(note).ok) return null;
    const fix = corrector(rules);
    if (!fix) return { text: note, words: 0, actions: 0, decidedLeft: 0 };
    const done = correctActionLines(note, fix, decided);
    return sameStructure(note, done.text, decided) ? done : null;
}

/** `decided` null: the decisions are not known here, so every action stays. */
export function correctNoteText(note: string, rules: readonly CorrectionRule[], decided: ReadonlySet<string> | null): Result<NoteCorrection> {
    // A note that does not say which heading holds its actions is not corrected at all
    const layout = layoutGuard(note);
    if (!layout.ok) return err(layout.error);
    const fix = corrector(rules);
    if (!fix) return ok({ text: note, words: 0, actions: 0, decidedLeft: 0 });
    let text = note;
    let words = 0;
    for (const [from, to] of [[GLANCE_OPEN, GLANCE_CLOSE], [DECISIONS_OPEN, DECISIONS_CLOSE], [MINUTES_OPEN, MINUTES_CLOSE]] as const) {
        const span = blockSpan(text, from, to);
        if (!span) continue;
        const done = correctPart(text.slice(span.start, span.end), fix);
        text = text.slice(0, span.start) + done.text + text.slice(span.end);
        words += done.count;
    }
    const actions = decided === null ? { text, words: 0, actions: 0, decidedLeft: 0 } : correctActionLines(text, fix, decided);
    return sameStructure(note, actions.text, decided ?? new Set()) ? ok({ ...actions, words: words + actions.words }) : err(SPELLING_REFUSED);
}

/** Open actions that have this word: a spelling that is taken away is not undone in them. */
export function openActionsWith(parsed: ParsedActions, decided: ReadonlySet<string>, word: string): number {
    const find = corrector([{ from: word, to: '' }]);
    return find === null ? 0 : parsed.lines.filter((l) => open(l, parsed, decided) && find(l.text).count > 0).length;
}
