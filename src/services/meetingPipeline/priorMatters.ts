/**
 * A remake accounts for what the note it replaces said (pure). Each remake reads the whole meeting anew, and one reading can pass over a
 * risk, an open question or a put-off item that the last one found: the remade note would then lose a point without a word. So the lines of
 * Decided and Still open that the previous brief rendered (and that still stand in the note) are matters the new reading must account for.
 * A matter the new reading holds, in any kind and in other words, stays as the new reading says it. A matter it lacks comes back as the
 * previous version said it, only when its own words are found plainly in one stretch of the transcript (`talkTimes`, the check the
 * pipeline already makes for items without a time); else it is dropped, because nothing the meeting did not give is written. No model call.
 */
import type { SettledMinutes, SetApart } from '../minutes/minutesEvidence';
import type { Decision, Risk } from '../prompts/minutesPrompts';
import { tellsMatter } from './execBrief';
import type { ExecBriefV1 } from './execBriefShape';
import { minutesRows } from './leanMinutes';
import { talkTimes } from './talkTimes';
import { formatClock, type TranscriptLine } from './transcriptFile';

/** The kind a brief line was, by the letter of its id: D decided, Q question, R risk, O not agreed, P put off. */
export type PriorKind = 'decision' | 'question' | 'risk' | 'proposed' | 'later';
const KIND_OF: Readonly<Record<string, PriorKind>> = { D: 'decision', Q: 'question', R: 'risk', O: 'proposed', P: 'later' };

export interface PriorMatter { kind: PriorKind; text: string }

/**
 * The matters of the previous version: every line of Decided and Still open that the brief rendered with an item id, as long as the note
 * still shows its words (a line the person took out of the note is not brought back). Figures and later notes are no matters of the meeting.
 */
export function priorMattersOf(brief: ExecBriefV1, note: string): PriorMatter[] {
    const out: PriorMatter[] = [];
    for (const line of [...brief.sections.decided, ...brief.sections.open]) {
        const kind = line.id === undefined ? undefined : KIND_OF[line.id.charAt(0)];
        if (kind === undefined || line.text.trim() === '' || !note.includes(line.text)) continue;
        if (!out.some((m) => m.text === line.text)) out.push({ kind, text: line.text });
    }
    return out;
}

export interface Carried { settled: SettledMinutes; carried: PriorMatter[]; dropped: PriorMatter[] }

/**
 * The new reading with the matters of the previous version it lacks: kept when the transcript holds their words, dropped when it does not.
 * A matter counts as held when one item of the new reading, of any kind, tells it, or it tells that item (`tellsMatter`, both ways). A
 * matter of too few words to judge that is left to the new reading: it is never added twice. Ids follow on after the reading's own.
 */
export function carryForward(settled: SettledMinutes, prior: readonly PriorMatter[], lines: readonly TranscriptLine[]): Carried {
    if (prior.length === 0) return { settled, carried: [], dropped: [] };
    const held = minutesRows(settled).map((r) => r.text);
    const clock = talkTimes(lines);
    const json = { ...settled.json, decisions: [...settled.json.decisions], risks: [...settled.json.risks] };
    const apart = { ...settled.apart, open: [...settled.apart.open], proposed: [...settled.apart.proposed], later: [...settled.apart.later] };
    const decisionTimes = { ...settled.decisionTimes };
    // A put-off row takes its reason by its place among the reading's deferred items: one added after a list that does not line up would take another's
    const laterLinesUp = settled.json.deferred_items.length <= settled.apart.later.length;
    const carried: PriorMatter[] = [];
    const dropped: PriorMatter[] = [];
    for (const m of prior) {
        if (held.some((h) => tellsMatter(m.text, h) || tellsMatter(h, m.text)) || judgedTooShort(m.text)) continue;
        const at = clock.at(m.text);
        if (at === null || (m.kind === 'later' && !laterLinesUp)) { dropped.push(m); continue; }
        const time = formatClock(at);
        const item: SetApart = { text: m.text, at: time };
        if (m.kind === 'decision') {
            const id = `D${nextNumber(json.decisions.map((d) => d.id), 'D')}`;
            const decision: Decision = { id, text: m.text, owner: '', due_date: '', verbatim_quote: '', confidence: 'medium', agenda_item_ref: null };
            json.decisions.push(decision);
            decisionTimes[id] = time;
        } else if (m.kind === 'risk') {
            const risk: Risk = { id: `R${nextNumber(json.risks.map((r) => r.id), 'R')}`, text: m.text, impact: '', mitigation: '', owner: '', confidence: 'medium' };
            json.risks.push(risk);
        } else if (m.kind === 'question') apart.open.push(item);
        else if (m.kind === 'proposed') apart.proposed.push(item);
        else apart.later.push(item);
        held.push(m.text);
        carried.push(m);
    }
    if (carried.length === 0) return { settled, carried, dropped };
    return { settled: { ...settled, json, apart, decisionTimes }, carried, dropped };
}

/** `tellsMatter` needs three words of substance; a matter with fewer cannot be told apart from a reworded one, so it is not carried. */
const judgedTooShort = (text: string): boolean => !tellsMatter(text, text);

function nextNumber(ids: readonly string[], letter: string): number {
    const used = ids.map((id) => (id.startsWith(letter) ? Number(id.slice(letter.length)) : 0)).filter((n) => Number.isInteger(n));
    return Math.max(0, ...used) + 1;
}
