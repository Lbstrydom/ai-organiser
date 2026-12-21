/**
 * A remake accounts for what the note it replaces said (pure). Each remake reads the whole meeting anew, and one reading can pass over a
 * decision, a risk, an open question or a put-off item that the last one found: the remade note would then lose it without a word, and
 * two remakes of one recording would differ in what they hold. So the lines of Decided and Still open that the previous brief rendered (and
 * that still stand in the note) are matters the new reading must account for. Worth knowing is not: a point told is the reading's to pick,
 * and one said again in other words would stand twice.
 *
 * A matter the new reading holds, in any kind and in other words (`heldBy`), stays as the new reading says it. A matter it lacks comes back
 * as the previous version said it, only when the transcript holds the whole line: every clause of it (a reason in brackets, a "because"
 * part) is held by one stretch of the talk (`heldAt`). One clause the talk does not hold drops the whole matter: a line is never trimmed to
 * what was found, and nothing the meeting did not give is written. No model call.
 */
import type { SettledMinutes, SetApart } from '../minutes/minutesEvidence';
import type { Decision, Risk } from '../prompts/minutesPrompts';
import { tellsMatter } from './execBrief';
import { sameWord } from './execBriefFigure';
import { BRIEF_HEADING, OPTIONS_LABEL, type ExecBriefV1 } from './execBriefShape';
import { minutesRows } from './leanMinutes';
import { reflected, reflectedLines } from './meetingDocs/agendaCheck';
import { bullet } from './execBriefRender';
import { heldAt, matterWordsOf } from './heldTalk';
import { formatClock, type TranscriptLine } from './transcriptFile';

/** The kind a brief line was, by the letter of its id: D decided, Q question, R risk, O not agreed, P put off. */
export type PriorKind = 'decision' | 'question' | 'risk' | 'proposed' | 'later';
const KIND_OF: Readonly<Record<string, PriorKind>> = { D: 'decision', Q: 'question', R: 'risk', O: 'proposed', P: 'later' };

export interface PriorMatter { kind: PriorKind; text: string }

/**
 * The matters of the previous version: every line of Decided and Still open that the brief rendered with an item id, as long as the note
 * still shows it in that same section exactly as it was rendered (`reflected`: case, punctuation, the bullet and a quote mark aside; signs
 * and digits count). A line the person took out of its section is not brought back, even when its words stand elsewhere in the note; nor
 * is one they changed ("Do not …", "… dismissed", "Rejected alternative: …"): the line is theirs now, and the old matter is not carried
 * over it. Each option weighed that the note still shows under its line is a matter not agreed, by its name. Figures and later notes are
 * no matters of the meeting.
 */
export function priorMattersOf(brief: ExecBriefV1, note: string): PriorMatter[] {
    const out: PriorMatter[] = [];
    const sections = [
        { lines: brief.sections.decided, heading: BRIEF_HEADING.decided },
        { lines: brief.sections.open, heading: BRIEF_HEADING.open },
    ];
    for (const { lines, heading } of sections) {
        // Only the lines under the section's own heading: a callout or a line elsewhere in the note is not that section
        const shown = reflectedLines(note, [heading], false);
        for (const line of lines) {
            const kind = line.id === undefined ? undefined : KIND_OF[line.id.charAt(0)];
            const add = (k: PriorKind, text: string): void => { if (!out.some((m) => m.text === text)) out.push({ kind: k, text }); };
            // The options weighed stand under a line of their own with no id: each option the note still shows under it is a matter not agreed
            if (line.id === undefined && line.text === '' && line.label === OPTIONS_LABEL) {
                for (const u of line.under ?? []) if (u.label && u.label.trim() !== '' && reflected(bullet(u, false), shown)) add('proposed', u.label);
                continue;
            }
            // A later note under a line is the person's own, read again from their notes at every making: it is no matter of the meeting
            if (kind === undefined || line.text.trim() === '' || !reflected(bullet(line, false), shown)) continue;
            add(kind, line.text);
        }
    }
    return out;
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

/**
 * The new reading with the matters of the previous version it lacks: kept when the transcript holds their words, dropped when it does not.
 * A matter the new reading holds (`heldBy`) is left to it. A matter of too few words to judge that is left to the new reading: it is never
 * added twice. Ids follow on after the reading's own.
 */
export function carryForward(settled: SettledMinutes, prior: readonly PriorMatter[], lines: readonly TranscriptLine[]): Carried {
    if (prior.length === 0) return { settled, carried: [], dropped: [] };
    const held = minutesRows(settled).map((r) => r.text);
    const json = { ...settled.json, decisions: [...settled.json.decisions], risks: [...settled.json.risks], };
    const apart = { ...settled.apart, open: [...settled.apart.open], proposed: [...settled.apart.proposed], later: [...settled.apart.later] };
    const decisionTimes = { ...settled.decisionTimes };
    const riskTimes = { ...(settled.riskTimes ?? {}) };
    const carried: PriorMatter[] = [];
    const dropped: PriorMatter[] = [];
    for (const m of prior) {
        if (judgedTooShort(m.text) || heldBy(m.text, held)) continue;
        const at = heldAt(m.text, lines);
        if (at === null) { dropped.push(m); continue; }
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
            riskTimes[risk.id] = time;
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

/** `tellsMatter` needs three words of substance; a matter with fewer cannot be told apart from a reworded one, so it is not carried. */
const judgedTooShort = (text: string): boolean => !tellsMatter(text, text);

function nextNumber(ids: readonly string[], letter: string): number {
    const used = ids.map((id) => (id.startsWith(letter) ? Number(id.slice(letter.length)) : 0)).filter((n) => Number.isInteger(n));
    return Math.max(0, ...used) + 1;
}
