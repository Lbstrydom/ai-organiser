/**
 * A remake accounts for what the note it replaces said (pure). Each remake reads the whole meeting anew, and one reading can pass over a
 * decision, a risk, an open question or a put-off item that the last one found: the remade note would then lose it without a word, and
 * two remakes of one recording would differ in what they hold. So every line of Decided and Still open that the note still shows is a
 * matter the new reading must account for. Worth knowing, Also discussed, Smaller follow-ups and the Bottom line are kept after the brief is
 * made, for the same talk only (`remakeKeep.ts`).
 *
 * Of the same talk (`talkChanged` false or unknown: no added call transcript, document or correction since), the note's lines are the record
 * the person has read and may have edited: each is KEPT exactly as the note says it, in its kind and words. It is matched only against the
 * new reading's own rows of Decided and Still open (`holdersOf`; an action, a point told or a row of the detailed minutes holds nothing).
 * A row that tells the same matter as a kept line is removed, and its agenda point and time pass to the kept line; one that says something
 * the kept lines do not (a new number, date, name or clause: `addsDetail`) stays beside it as its own line. A carried decision no row held
 * is tied to the one agenda point whose words it says in full (`agendaTie`).
 *
 * Of changed talk, the new reading wins: a matter it shows stays as it says it, and any other line of the note is checked against the talk
 * (every clause held by one stretch of it, `heldAt`) or dropped. A line is never trimmed to what was found. No model call.
 */
import type { SettledMinutes, SetApart } from '../minutes/minutesEvidence';
import type { Decision, Risk } from '../prompts/minutesPrompts';
import { KIND_SECTION, codeBottomLine, repeatsLine, storable, tellsMatter } from './execBrief';
import { sameWord } from './execBriefFigure';
import { BRIEF_HEADING, OPTIONS_LABEL, type ExecBriefV1, type Line } from './execBriefShape';
import { minutesRows, type FunctionRow } from './leanMinutes';
import { pointWords, reflected } from './meetingDocs/agendaCheck';
import { MOMENT, bullet } from './execBriefRender';
import { fencedLines, isLevels, layoutEvidence } from './meetingNoteFormat';
import { heldAt, matterWordsOf, numbersWithUnits, plainWordsOf, sameFigures, unitsAgree } from './heldTalk';
import { formatClock, type TranscriptLine } from './transcriptFile';

/** The kind a brief line was, by the letter of its id: D decided, Q question, R risk, O not agreed, P put off. */
export type PriorKind = 'decision' | 'question' | 'risk' | 'proposed' | 'later';
const KIND_OF: Readonly<Record<string, PriorKind>> = { D: 'decision', Q: 'question', R: 'risk', O: 'proposed', P: 'later' };
/** The kind a line of Still open is, by its label (`ITEM_LABEL`); a line with no label of these is an open question */
const OPEN_LABEL: Readonly<Record<string, PriorKind>> = { 'risk': 'risk', 'put off': 'later', 'not agreed': 'proposed', 'proposed': 'proposed' };

export interface PriorMatter { kind: PriorKind; text: string }

/** A top line of Decided or Still open as the note shows it */
type NoteLine = SectionBullet<'decided' | 'open'>;

/** A bullet of the note: how far it is indented and its words; null for any other line */
function bulletOf(raw: string): { indent: number; text: string } | null {
    const m = /^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/.exec(raw.replace(/^(?:\s*>)+ ?/, ''));
    return m ? { indent: m[1].replace(/\t/g, '    ').length, text: m[2].trim() } : null;
}

/** A top bullet of a note section as the note shows it: its words (the bullet and a quote mark aside), and the bullets indented right under it */
export interface SectionBullet<K extends string> { section: K; text: string; under: string[] }

/**
 * The bullets under the note's own headings that `sectionAt` names (outside fenced code), each with the bullets indented under it.
 * `sectionAt` gets every heading line (trimmed) and the section before it, and returns the section it opens, or null for one whose
 * bullets are not wanted; an HTML comment line ends any section. Nesting is by indent within the section: its least indented bullets are
 * top lines, whatever that indent is (a list indented as a whole keeps every line), and a deeper bullet belongs to the nearest less
 * indented one before it. A bullet with none before it is a top line. `deep`: a bullet indented deeper than right under a top line counts
 * under it too, in its order (else it is left out: a note about an option is no option).
 */
export function sectionBullets<K extends string>(note: string, sectionAt: (heading: string, current: K | null) => K | null, deep = false): Array<SectionBullet<K>> {
    const all = note.split(/\r?\n/);
    const fenced = fencedLines(all);
    const found: Array<{ section: K; indent: number; text: string; run: number }> = [];
    let section: K | null = null;
    let run = 0;
    all.forEach((raw, i) => {
        if (fenced[i]) return;
        const l = raw.trim();
        if (/^#{1,6}\s/.test(l)) { section = sectionAt(l, section); run++; return; }
        if (l.startsWith('<!--')) { section = null; run++; return; }
        const b = section === null ? null : bulletOf(raw);
        if (section !== null && b !== null && b.text !== '') found.push({ section, indent: b.indent, text: b.text, run });
    });
    const out: Array<SectionBullet<K>> = [];
    for (const r of new Set(found.map((f) => f.run))) {
        const its = found.filter((f) => f.run === r);
        const least = Math.min(...its.map((f) => f.indent));
        // Each bullet with the top line it belongs to: the nearest less indented bullet before it, up to a top line
        const stack: Array<{ indent: number; top: SectionBullet<K> }> = [];
        for (const f of its) {
            while (stack.length > 0 && stack[stack.length - 1].indent >= f.indent) stack.pop();
            if (f.indent === least || stack.length === 0) {
                const top: SectionBullet<K> = { section: f.section, text: f.text, under: [] };
                out.push(top);
                stack.length = 0;
                stack.push({ indent: f.indent, top });
            } else {
                const top = stack[0].top;
                // Only a bullet right under a top line is one of its own (an option under Options weighed); deeper ones are notes about those
                if (stack.length === 1 || deep) top.under.push(f.text);
                stack.push({ indent: f.indent, top });
            }
        }
    }
    return out;
}

/** The top lines of the note's own Decided and Still open sections (`sectionBullets`) */
const noteLines = (note: string): NoteLine[] => {
    const found = sectionBullets<NoteLine['section']>(note, (l) => (l === BRIEF_HEADING.decided ? 'decided' : l === BRIEF_HEADING.open ? 'open' : null));
    // A note in levels shows the time behind each of these lines; it is no part of what the line says
    if (!isLevels(layoutEvidence(note))) return found;
    const untimed = (t: string): string => t.replace(MOMENT, '');
    return found.map((l) => ({ ...l, text: untimed(l.text), under: l.under.map(untimed) }));
};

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

export interface Carried {
    settled: SettledMinutes; carried: PriorMatter[]; dropped: PriorMatter[];
    /** Rows of the reading that told a kept line's matter again and were left out for it (the same talk only) */
    replaced: number;
}

/** A word that stands in at most this many lines of the reading says which matter a line is about; one in more says little */
const DISTINCT_ROWS = 2;

/**
 * Which of `rows` tell the matter of `text`, by place, whatever their kind and words: either tells the other (`tellsMatter`, both ways), or
 * they share at least three words of substance (by stem, numbers included), half of those of the shorter line, and two of the shared words
 * are ones that stand in no more than `DISTINCT_ROWS` of the rows. A negation does not make a line another matter here.
 */
export function holdersOf(text: string, rows: readonly string[]): number[] {
    const words = rows.map(matterWordsOf);
    const spread = (w: string): number => words.filter((ws) => ws.some((x) => sameWord(x, w))).length;
    const mine = matterWordsOf(text);
    return rows.flatMap((h, i) => {
        if (tellsMatter(text, h) || tellsMatter(h, text)) return [i];
        const theirs = words[i];
        const [few, many] = mine.length <= theirs.length ? [mine, theirs] : [theirs, mine];
        const shared = few.filter((w) => many.some((x) => sameWord(x, w)));
        return shared.length >= 3 && shared.length * 2 >= few.length && shared.filter((w) => spread(w) <= DISTINCT_ROWS).length >= 2 ? [i] : [];
    });
}

/** Whether one of `rows` tells the matter of `text` (`holdersOf`) */
export const heldBy = (text: string, rows: readonly string[]): boolean => holdersOf(text, rows).length > 0;

/** A row of the reading that can hold a matter: one of Decided or Still open */
type TopRow = FunctionRow & { id: string };
/** The rows of a reading that can hold a matter: those of Decided and Still open. An action, a point told or a row of the detailed minutes holds none. */
const topRowsOf = (settled: SettledMinutes): TopRow[] => minutesRows(settled).filter((r) => KIND_SECTION[r.kind] === 'decided' || KIND_SECTION[r.kind] === 'open');

/**
 * `talkChanged`: what the note was made from is not what the reading had now (an added call transcript, spelling corrections, documents or
 * the person's notes since). Then the new reading wins, and each earlier line it does not show is checked against the talk again.
 * Unchanged, the earlier reading had the same evidence as this one: every line the note shows stays as it is written. Unknown (a note made
 * before this was kept): unchanged. `agenda`: the agenda points the reading tied its rows to, so a carried decision can be tied too.
 */
export interface CarryOptions {
    talkChanged?: boolean; agenda?: readonly string[];
    /**
     * A document was added to a finished note and nothing else: every other line the note shows (its actions included). Then a row of the
     * reading about a matter the note has anywhere is left out, whatever it adds to it: only a new matter becomes a line. The talk is the
     * one the note was made from, so nothing new was said.
     */
    onlyNew?: readonly string[];
}

/** Words of a month or a day of the week: a row that names one the line does not has a date the line lacks */
const DATE_WORD = /^(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|monday|tuesday|wednesday|thursday|friday|saturday|sunday|q[1-4]|h[12])$/;
/** Capitalised words that are no name: a pronoun, and a sentence's first word after a colon */
const NO_NAME: ReadonlySet<string> = new Set(['i']);
/** Words that open a sentence and are never a name, whatever the talk says */
const SMALL_WORD = /^(?:the|a|an|this|that|these|those|it|its|we|they|he|she|you|our|their|there|here|if|when|while|after|before|once|all|each|every|no|not|any|some|both|either|neither|one|two|three|only|also|then|so|and|but|or)$/i;

/**
 * The names the talk says, lower case: a word it says with a capital inside a sentence and never in lower case ("we signed with Acme"). An
 * imperative or any other word that only opens sentences is none.
 */
export function talkNamesOf(lines: readonly { text: string }[]): Set<string> {
    const capital = new Set<string>();
    const lower = new Set<string>();
    for (const l of lines) {
        for (const sentence of l.text.split(/[.!?:;]\s+/)) {
            (sentence.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).forEach((w, i) => {
                for (const part of w.split(/[-'’]/)) {
                    if (part === '') continue;
                    if (!/\p{Lu}/u.test(part)) lower.add(part);
                    else if (i > 0 && /^\p{Lu}/u.test(part)) capital.add(part.toLowerCase());
                }
            });
        }
    }
    return new Set([...capital].filter((w) => !lower.has(w)));
}

/**
 * Names in a text: an acronym or a word with a capital that does not open a sentence ("EU-level" names "eu"), lower case. A sentence's
 * first word is a name too when the talk names it (`talkNames`: "Acme approved…" after "we signed with Acme"); without the talk it is not.
 */
function namesIn(text: string, talkNames?: ReadonlySet<string>): string[] {
    const out: string[] = [];
    for (const sentence of text.split(/[.!?:;]\s+|\(|\)/)) {
        const tokens = sentence.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? [];
        tokens.forEach((t, i) => {
            for (const part of t.split(/[-'’]/)) {
                const acronym = /^\p{Lu}[\p{Lu}\p{N}]+$/u.test(part);
                const first = i === 0 && talkNames !== undefined && talkNames.has(part.toLowerCase()) && !SMALL_WORD.test(part);
                if (part.length >= 2 && (acronym || ((i > 0 || first) && /^\p{Lu}/u.test(part))) && !NO_NAME.has(part.toLowerCase())) out.push(part.toLowerCase());
            }
        });
    }
    return out;
}

/** The clauses of a row: split at a semicolon and at a comma before "and", "but", "while" or "whereas" */
const clausesOf = (text: string): string[] => text.split(/;|,\s+(?:and|but|while|whereas)\s+|\s+but\s+/i).map((c) => c.trim()).filter((c) => c !== '');

/**
 * Whether `row`, a row of the new reading that tells the matter of the kept lines `lines`, says something they do not: a number (with a
 * unit that agrees) none of them has, a month or a day they do not name, a name none of them has (`talkNames`: the names the talk says, so a
 * name that opens the row counts too), or a clause of at least three words of substance, two thirds of which stand in no line the note
 * showed (`shown`). Such a row is shown as its own line beside the kept one: a matter twice is the cheaper mistake, a detail lost without a
 * word is not. Anything else is the same matter in other words, and only the kept line stays.
 */
export function addsDetail(row: string, lines: readonly string[], shown: readonly string[], talkNames?: ReadonlySet<string>): boolean {
    const own = lines.join(' ; ');
    const theirs = numbersWithUnits(own);
    // "one" with no unit is an article more often than a figure ("each member gives one prize")
    if (numbersWithUnits(row).some((n) => !(n.n === '1' && n.unit === '') && !theirs.some((t) => t.n === n.n && unitsAgree(n.unit, t.unit)))) return true;
    const words = plainWordsOf(own);
    const has = (w: string): boolean => words.some((x) => x === w || sameWord(x, w));
    if (plainWordsOf(row).some((w) => DATE_WORD.test(w) && !has(w))) return true;
    if (namesIn(row, talkNames).some((n) => !has(n))) return true;
    const known = shown.flatMap(matterWordsOf);
    return clausesOf(row).some((c) => {
        const mine = matterWordsOf(c).filter((w) => !/^\d/.test(w));
        // "available" stands in "unavailable": a word and its negation are one word of the matter
        const bare = (w: string): string => w.replace(/^(?:un|non|in)(?=\p{L}{4})/u, '');
        const fresh = mine.filter((w) => !known.some((x) => sameWord(x, w) || sameWord(bare(x), bare(w))));
        return mine.length >= 3 && fresh.length * 3 >= mine.length * 2;
    });
}

/** The one agenda point whose words (two or more) a line says in full, 1 being the first; none, or more than one: undefined */
export function agendaTie(text: string, agenda: readonly string[]): number | undefined {
    const mine = plainWordsOf(text);
    const fits = agenda.flatMap((p, i) => {
        const w = pointWords(p);
        return w.length >= 2 && w.every((x) => mine.some((y) => y === x || sameWord(y, x))) ? [i + 1] : [];
    });
    return fits.length === 1 ? fits[0] : undefined;
}

/**
 * The new reading with the matters of the previous version, each as the note says it.
 *
 * The same talk (`talkChanged` not true): every earlier line is kept, its kind and its words, whether or not the new reading tells it. A
 * line is matched only against the new reading's own rows of Decided and Still open (`holdersOf`; a line too short to judge that way, only
 * by a row that says it whole, `repeatsLine`), never against another earlier line: two lines of one note are two matters. A row that tells
 * the matter of a kept line is left out, and the line takes its agenda point, its time and its part; only a row that says something the
 * line does not (`addsDetail`) stays as its own line. A row no earlier line tells is a new matter and stays.
 *
 * The talk changed: a matter the new reading shows is left to it (its wording wins); any other comes back as the note said it, unless the
 * talk no longer holds it whole (`heldAt`): then it is dropped. A carried line keeps the time the talk holds it at, when it does, and a
 * carried decision with no point of its own is tied to the one agenda point it says in full (`agendaTie`). Ids follow on after the reading's own.
 */
export function carryForward(settled: SettledMinutes, prior: readonly PriorMatter[], lines: readonly TranscriptLine[], opts: CarryOptions = {}): Carried {
    if (prior.length === 0 && !opts.onlyNew) return { settled, carried: [], dropped: [], replaced: 0 };
    const same = opts.talkChanged !== true;
    const rows = topRowsOf(settled);
    const texts = rows.map((r) => r.text);
    const json = { ...settled.json, decisions: [...settled.json.decisions], risks: [...settled.json.risks] };
    const apart = { ...settled.apart, open: [...settled.apart.open], proposed: [...settled.apart.proposed], later: [...settled.apart.later] };
    const decisionTimes = { ...settled.decisionTimes };
    const riskTimes = { ...(settled.riskTimes ?? {}) };
    const carried: PriorMatter[] = [];
    const dropped: PriorMatter[] = [];
    /** Each row of the reading that tells a kept line, with the lines it tells */
    const told = new Map<number, string[]>();
    const additions: Array<{ m: PriorMatter; from?: TopRow; at?: string }> = [];
    for (const m of prior) {
        const holders = judgedTooShort(m.text) ? texts.flatMap((h, i) => (repeatsLine(m.text, h) ? [i] : [])) : holdersOf(m.text, texts);
        if (!same && holders.length > 0) continue;
        const from = same && holders.length > 0 ? rows[holders[0]] : undefined;
        for (const i of same ? holders : []) told.set(i, [...(told.get(i) ?? []), m.text]);
        const found = from?.at === undefined ? heldAt(m.text, lines) : null;
        if (from === undefined && found === null && !same) { dropped.push(m); continue; }
        additions.push({ m, ...(from ? { from } : {}), ...(from?.at !== undefined ? { at: from.at } : found !== null ? { at: formatClock(found) } : {}) });
        carried.push(m);
    }
    // The rows a kept line stands for leave the reading; a decision by its id, any other row is emptied in its place, so the ids of the
    // rows after it (`Q2`, `R3`, …) and what is keyed by them stay as they are.
    let replaced = 0;
    const shown = prior.map((m) => m.text);
    const talkNames = talkNamesOf(lines);
    for (const [i, kept] of told) {
        const r = rows[i];
        if (!opts.onlyNew && addsDetail(r.text, kept, shown, talkNames)) continue;
        replaced++;
        removeRow(r, json, apart, decisionTimes, riskTimes);
    }
    if (same && opts.onlyNew) {
        const noted = [...shown, ...opts.onlyNew];
        rows.forEach((r, i) => {
            if (told.has(i) || r.text === '' || !(noted.some((t) => repeatsLine(r.text, t) || sameFigures(r.text, t)) || holdersOf(r.text, noted).length > 0)) return;
            replaced++;
            removeRow(r, json, apart, decisionTimes, riskTimes);
        });
    }
    const announced = settled.announced?.filter((id) => json.decisions.some((d) => d.id === id));
    const unstated = settled.unstated.filter((id) => !/^D\d/.test(id) || json.decisions.some((d) => d.id === id));
    for (const { m, from, at } of additions) {
        const src = from ? sourceOf(from, settled) : undefined;
        const part = typeof src?.part === 'string' ? { part: src.part } : {};
        const tie = from?.agenda ?? (m.kind === 'decision' && opts.agenda ? agendaTie(m.text, opts.agenda) : undefined);
        const item: SetApart = { text: m.text, ...(at !== undefined ? { at } : {}), ...(tie !== undefined ? { agenda: tie } : {}), ...part };
        if (m.kind === 'decision') {
            const id = `D${nextNumber(json.decisions.map((d) => d.id), 'D')}`;
            const decision: Decision = { id, text: m.text, owner: '', due_date: '', verbatim_quote: '', confidence: 'medium', agenda_item_ref: tie ?? null, ...part };
            json.decisions.push(decision);
            if (at !== undefined) decisionTimes[id] = at;
        } else if (m.kind === 'risk') {
            const risk: Risk = { id: `R${nextNumber(json.risks.map((r) => r.id), 'R')}`, text: m.text, impact: '', mitigation: '', owner: '', confidence: 'medium', ...(tie !== undefined ? { agenda_item_ref: tie } : {}), ...part };
            json.risks.push(risk);
            if (at !== undefined) riskTimes[risk.id] = at;
        } else if (m.kind === 'question') apart.open.push(item);
        else if (m.kind === 'proposed') apart.proposed.push(item);
        // A put-off line keeps the reason it was shown with, in its own words: it is no deferred item of the new reading, so no reason of theirs pairs with it
        else apart.later.push(item);
    }
    if (carried.length === 0 && replaced === 0) return { settled, carried, dropped, replaced };
    return {
        settled: {
            ...settled, json, apart, decisionTimes, ...(Object.keys(riskTimes).length > 0 ? { riskTimes } : {}),
            ...(announced !== undefined ? { announced } : {}), unstated,
        },
        carried, dropped, replaced,
    };
}

/** The item a row was read from: its decision, risk or set-apart entry (for its part) */
function sourceOf(r: TopRow, settled: SettledMinutes): { part?: unknown } | undefined {
    const at = Number(r.id.slice(1)) - 1;
    switch (r.kind) {
        case 'decision': case 'announced': return settled.json.decisions.find((d) => d.id === r.id) as { part?: unknown } | undefined;
        case 'risk': return settled.json.risks[at] as { part?: unknown } | undefined;
        case 'question': return settled.apart.open[at];
        case 'later': return settled.apart.later[at];
        case 'proposed': return settled.apart.proposed[at];
        default: return undefined;
    }
}

/** Takes a row out of the reading being built: a decision by its id, any other row emptied in its place (an empty row is never shown) */
function removeRow(r: TopRow, json: { decisions: Decision[]; risks: Risk[] }, apart: { open: SetApart[]; later: SetApart[]; proposed: SetApart[] }, decisionTimes: Record<string, string>, riskTimes: Record<string, string>): void {
    const at = Number(r.id.slice(1)) - 1;
    const blank = (list: SetApart[]): void => { if (list[at] !== undefined) list[at] = { ...list[at], text: '' }; };
    switch (r.kind) {
        case 'decision': case 'announced':
            json.decisions = json.decisions.filter((d) => d.id !== r.id);
            delete decisionTimes[r.id];
            return;
        case 'risk': {
            const risk = json.risks[at];
            if (risk === undefined) return;
            json.risks[at] = { ...risk, text: '' };
            delete riskTimes[risk.id];
            return;
        }
        case 'question': blank(apart.open); return;
        case 'later': blank(apart.later); return;
        case 'proposed': blank(apart.proposed); return;
        default: return;
    }
}

/** `tellsMatter` needs three words of substance; a matter with fewer cannot be told apart from a reworded one by `heldBy`. */
const judgedTooShort = (text: string): boolean => !tellsMatter(text, text);

function nextNumber(ids: readonly string[], letter: string): number {
    const used = ids.map((id) => (typeof id === 'string' && id.startsWith(letter) ? Number(id.slice(letter.length)) : 0)).filter((n) => Number.isInteger(n));
    return Math.max(0, ...used) + 1;
}
