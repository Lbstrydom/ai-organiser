/**
 * A remake accounts for what the note it replaces said (pure). Each remake reads the whole meeting anew, and one reading can pass over a
 * decision, a risk, an open question or a put-off item that the last one found: the remade note would then lose it without a word, and
 * two remakes of one recording would differ in what they hold. So every line of Decided and Still open that the note still shows is a
 * matter the new reading must account for. Worth knowing is not: a point told is the reading's to pick, and one said again in other words
 * would stand twice.
 *
 * A matter the new reading shows in Decided or Still open (`heldBy` against those rows only; an action, a point told or a row of the
 * detailed minutes about the same subject holds nothing) stays as the new reading says it: its wording wins. Any other comes back as the
 * note said it. Only when the talk itself changed since the note was made (an added call transcript, spelling corrections) is each line
 * checked against it again: every clause of it held by one stretch of the talk (`heldAt`), or the whole matter is dropped. A line is never
 * trimmed to what was found. No model call.
 */
import type { SettledMinutes, SetApart } from '../minutes/minutesEvidence';
import type { Decision, Risk } from '../prompts/minutesPrompts';
import { KIND_SECTION, codeBottomLine, repeatsLine, storable, tellsMatter } from './execBrief';
import { sameWord } from './execBriefFigure';
import { BRIEF_HEADING, OPTIONS_LABEL, type ExecBriefV1, type Line } from './execBriefShape';
import { minutesRows } from './leanMinutes';
import { reflected } from './meetingDocs/agendaCheck';
import { bullet } from './execBriefRender';
import { fencedLines } from './meetingNoteFormat';
import { heldAt, matterWordsOf } from './heldTalk';
import { formatClock, type TranscriptLine } from './transcriptFile';

/** The kind a brief line was, by the letter of its id: D decided, Q question, R risk, O not agreed, P put off. */
export type PriorKind = 'decision' | 'question' | 'risk' | 'proposed' | 'later';
const KIND_OF: Readonly<Record<string, PriorKind>> = { D: 'decision', Q: 'question', R: 'risk', O: 'proposed', P: 'later' };
/** The kind a line of Still open is, by its label (`ITEM_LABEL`); a line with no label of these is an open question */
const OPEN_LABEL: Readonly<Record<string, PriorKind>> = { 'risk': 'risk', 'put off': 'later', 'not agreed': 'proposed' };

export interface PriorMatter { kind: PriorKind; text: string }

/** A top line of Decided or Still open as the note shows it: its words (the bullet and a quote mark aside), and the lines indented under it */
interface NoteLine { section: 'decided' | 'open'; text: string; under: string[] }

/** A bullet of the note: how far it is indented and its words; null for any other line */
function bulletOf(raw: string): { indent: number; text: string } | null {
    const m = /^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/.exec(raw.replace(/^(?:\s*>)+ ?/, ''));
    return m ? { indent: m[1].replace(/\t/g, '    ').length, text: m[2].trim() } : null;
}

/**
 * The bullets under the note's own Decided and Still open headings (outside fenced code), each with the bullets indented under it. Nesting is
 * by indent within the section: its least indented bullets are top lines, whatever that indent is (a list indented as a whole keeps every
 * line), and a deeper bullet belongs to the nearest less indented one before it. A bullet with none before it is a top line.
 */
function noteLines(note: string): NoteLine[] {
    const all = note.split(/\r?\n/);
    const fenced = fencedLines(all);
    const found: Array<{ section: NoteLine['section']; indent: number; text: string; run: number }> = [];
    let section: NoteLine['section'] | null = null;
    let run = 0;
    all.forEach((raw, i) => {
        if (fenced[i]) return;
        const l = raw.trim();
        if (/^#{1,6}\s/.test(l)) { section = l === BRIEF_HEADING.decided ? 'decided' : l === BRIEF_HEADING.open ? 'open' : null; run++; return; }
        if (l.startsWith('<!--')) { section = null; run++; return; }
        const b = section === null ? null : bulletOf(raw);
        if (section !== null && b !== null && b.text !== '') found.push({ section, indent: b.indent, text: b.text, run });
    });
    const out: NoteLine[] = [];
    for (const r of new Set(found.map((f) => f.run))) {
        const its = found.filter((f) => f.run === r);
        const least = Math.min(...its.map((f) => f.indent));
        // Each bullet with the top line it belongs to: the nearest less indented bullet before it, up to a top line
        const stack: Array<{ indent: number; top: NoteLine }> = [];
        for (const f of its) {
            while (stack.length > 0 && stack[stack.length - 1].indent >= f.indent) stack.pop();
            if (f.indent === least || stack.length === 0) {
                const top: NoteLine = { section: f.section, text: f.text, under: [] };
                out.push(top);
                stack.length = 0;
                stack.push({ indent: f.indent, top });
            } else {
                const top = stack[0].top;
                // Only a bullet right under a top line is one of its own (an option under Options weighed); deeper ones are notes about those
                if (stack.length === 1) top.under.push(f.text);
                stack.push({ indent: f.indent, top });
            }
        }
    }
    return out;
}

/** "Label: words" split at the first colon of a short label; no label: null */
const labelled = (text: string): { label: string; rest: string } | null => {
    const m = /^([^:]{1,40}):(?:\s+(.*))?$/.exec(text);
    return m ? { label: m[1].trim(), rest: (m[2] ?? '').trim() } : null;
};
/** An option's name, as its line under Options weighed starts: "Name: Pro: …; Con: …", or "Name:" alone */
const optionName = (text: string): string => text.split(/:(?:\s|$)/)[0].trim();

/**
 * The matters of the previous version, read from the note itself: every top line of Decided (a decision) and of Still open (a risk, a
 * put-off item or a matter not agreed by its label, an open question otherwise) that the note still shows, and each option weighed under
 * its line (a matter not agreed, by its name). The note is the source: a remake on another computer, or after its stored briefs were lost,
 * finds them all the same. A line the person took out is gone, and is not brought back, even when its words stand elsewhere in the note; a
 * line they changed is carried as they wrote it. Lines indented under another (a later note) are the person's own, read again from their
 * notes at every making: no matter of the meeting.
 *
 * `brief`, when the one the note was written with is on file, is a hint only: a line that still reads as that brief rendered it (`reflected`:
 * case, punctuation, the bullet and a quote mark aside) takes its kind from the brief's id and its exact words.
 */
export function priorMattersOf(brief: ExecBriefV1 | null | undefined, note: string): PriorMatter[] {
    const out: PriorMatter[] = [];
    const add = (kind: PriorKind, text: string): void => { if (text !== '' && !out.some((m) => m.text === text)) out.push({ kind, text }); };
    const rendered = (lines: readonly Line[]): Array<{ shown: string; line: Line }> => lines.map((line) => ({ shown: bullet(line, false), line }));
    const hints = brief ? { decided: rendered(brief.sections.decided), open: rendered(brief.sections.open) } : null;
    const optionHints = brief ? rendered(brief.sections.open.filter((l) => l.label === OPTIONS_LABEL).flatMap((l) => l.under ?? [])) : [];
    for (const line of noteLines(note)) {
        const hint = hints?.[line.section].find((h) => reflected(h.shown, [`- ${line.text}`]))?.line;
        const label = labelled(line.text);
        if (line.section === 'open' && label !== null && label.label.toLowerCase() === OPTIONS_LABEL.toLowerCase() && label.rest === '') {
            for (const u of line.under) add('proposed', optionHints.find((h) => reflected(h.shown, [`- ${u}`]))?.line.label ?? optionName(u));
            continue;
        }
        const hinted = hint?.id === undefined ? undefined : KIND_OF[hint.id.charAt(0)];
        if (hint && hinted && hint.text.trim() !== '') { add(hinted, hint.text); continue; }
        if (line.section === 'decided') { add('decision', line.text); continue; }
        const kind = label === null ? undefined : OPEN_LABEL[label.label.toLowerCase()];
        if (kind !== undefined && label !== null) add(kind, label.rest);
        else add('question', line.text);
    }
    return out;
}

/**
 * The brief a remake writes, without the lines the person took out of the note while the remake ran: a line of Decided or Still open the
 * note showed when the remake read it (`before`) and no longer shows (`now`) is never written back, whether the new reading carried it or
 * said it in the same words. A Bottom line bullet that rests on such a line goes with it; with none left, the Bottom line is the code's
 * counts line. The same brief, unchanged, when nothing was taken out.
 */
export function withoutTakenOut(brief: ExecBriefV1, before: string, now: string): ExecBriefV1 {
    if (before === now) return brief;
    const still = new Set(priorMattersOf(null, now).map((m) => m.text));
    const gone = new Set(priorMattersOf(null, before).filter((m) => !still.has(m.text)).map((m) => storable(m.text)));
    if (gone.size === 0) return brief;
    const removed = new Set<string>();
    const keep = (lines: readonly Line[]): Line[] => lines.filter((l) => {
        const out = l.text !== '' && gone.has(l.text);
        if (out && l.id !== undefined) removed.add(l.id);
        return !out;
    });
    const decided = keep(brief.sections.decided);
    const open = keep(brief.sections.open);
    if (decided.length === brief.sections.decided.length && open.length === brief.sections.open.length) return brief;
    const model = brief.bottom.filter((b) => b.by === 'model' && !b.ids.some((id) => removed.has(id)));
    const bottom = model.length > 0 ? model : [{ text: codeBottomLine(decided.length, open.filter((l) => l.id !== undefined).length), ids: [], by: 'code' as const }];
    return { ...brief, bottom, sections: { ...brief.sections, decided, open } };
}

export interface Carried { settled: SettledMinutes; carried: PriorMatter[]; dropped: PriorMatter[] }

/** A word that stands in at most this many lines of the reading says which matter a line is about; one in more says little */
const DISTINCT_ROWS = 2;

/**
 * Whether one of `rows` tells the matter of `text`, whatever its kind and words: either tells the other (`tellsMatter`, both ways), or they
 * share at least three words of substance (by stem, numbers included), half of those of the shorter line, and two of the shared words are
 * ones that stand in no more than `DISTINCT_ROWS` of the rows. A negation does not make a line another matter here: when the new reading
 * holds the matter at all, it is the new reading's to say how it stands.
 */
export function heldBy(text: string, rows: readonly string[]): boolean {
    if (rows.some((h) => tellsMatter(text, h) || tellsMatter(h, text))) return true;
    const words = rows.map(matterWordsOf);
    const spread = (w: string): number => words.filter((ws) => ws.some((x) => sameWord(x, w))).length;
    const mine = matterWordsOf(text);
    return words.some((theirs) => {
        const [few, many] = mine.length <= theirs.length ? [mine, theirs] : [theirs, mine];
        const shared = few.filter((w) => many.some((x) => sameWord(x, w)));
        return shared.length >= 3 && shared.length * 2 >= few.length && shared.filter((w) => spread(w) <= DISTINCT_ROWS).length >= 2;
    });
}

/** The rows of a reading that can hold a matter: those of Decided and Still open. An action, a point told or a row of the detailed minutes holds none. */
const topRows = (settled: SettledMinutes): string[] => minutesRows(settled).filter((r) => KIND_SECTION[r.kind] === 'decided' || KIND_SECTION[r.kind] === 'open').map((r) => r.text);

/**
 * `talkChanged`: the talk the note was made from is not the talk now (an added call transcript or spelling corrections since). Only then is
 * each earlier line checked against the talk again; unchanged, the earlier reading had the same evidence as this one, and a check by
 * words would only lose lines it grounded already. Unknown (a note made before this was kept): unchanged.
 */
export interface CarryOptions { talkChanged?: boolean }

/**
 * The new reading with the matters of the previous version it lacks, each as the note said it. A matter the new reading shows in Decided or
 * Still open (`heldBy` against those rows) is left to it: its wording wins. A matter too short to judge that way is left to it only when one
 * of those rows says it whole (`repeatsLine`). While the talk changed (`talkChanged`), a matter the talk no longer holds whole (`heldAt`) is
 * dropped. A carried matter keeps the time the talk holds it at, when it does. It is never added twice. Ids follow on after the reading's own.
 */
export function carryForward(settled: SettledMinutes, prior: readonly PriorMatter[], lines: readonly TranscriptLine[], opts: CarryOptions = {}): Carried {
    if (prior.length === 0) return { settled, carried: [], dropped: [] };
    const held = topRows(settled);
    const json = { ...settled.json, decisions: [...settled.json.decisions], risks: [...settled.json.risks], };
    const apart = { ...settled.apart, open: [...settled.apart.open], proposed: [...settled.apart.proposed], later: [...settled.apart.later] };
    const decisionTimes = { ...settled.decisionTimes };
    const riskTimes = { ...(settled.riskTimes ?? {}) };
    const carried: PriorMatter[] = [];
    const dropped: PriorMatter[] = [];
    for (const m of prior) {
        if (judgedTooShort(m.text) ? held.some((h) => repeatsLine(m.text, h)) : heldBy(m.text, held)) continue;
        const at = heldAt(m.text, lines);
        if (at === null && opts.talkChanged === true) { dropped.push(m); continue; }
        const time = at === null ? undefined : formatClock(at);
        const item: SetApart = { text: m.text, ...(time !== undefined ? { at: time } : {}) };
        if (m.kind === 'decision') {
            const id = `D${nextNumber(json.decisions.map((d) => d.id), 'D')}`;
            const decision: Decision = { id, text: m.text, owner: '', due_date: '', verbatim_quote: '', confidence: 'medium', agenda_item_ref: null };
            json.decisions.push(decision);
            if (time !== undefined) decisionTimes[id] = time;
        } else if (m.kind === 'risk') {
            const risk: Risk = { id: `R${nextNumber(json.risks.map((r) => r.id), 'R')}`, text: m.text, impact: '', mitigation: '', owner: '', confidence: 'medium' };
            json.risks.push(risk);
            if (time !== undefined) riskTimes[risk.id] = time;
        } else if (m.kind === 'question') apart.open.push(item);
        else if (m.kind === 'proposed') apart.proposed.push(item);
        // A put-off line keeps the reason it was shown with, in its own words: it is no deferred item of the new reading, so no reason of theirs pairs with it
        else apart.later.push(item);
        held.push(m.text);
        carried.push(m);
    }
    if (carried.length === 0) return { settled, carried, dropped };
    return { settled: { ...settled, json, apart, decisionTimes, ...(Object.keys(riskTimes).length > 0 ? { riskTimes } : {}) }, carried, dropped };
}

/** `tellsMatter` needs three words of substance; a matter with fewer cannot be told apart from a reworded one by `heldBy`. */
const judgedTooShort = (text: string): boolean => !tellsMatter(text, text);

function nextNumber(ids: readonly string[], letter: string): number {
    const used = ids.map((id) => (id.startsWith(letter) ? Number(id.slice(letter.length)) : 0)).filter((n) => Number.isInteger(n));
    return Math.max(0, ...used) + 1;
}
