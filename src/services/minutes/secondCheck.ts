/**
 * The second check of a meeting read whole (pure): what the model says to put right in the first reading, and what it says was missed,
 * taken only where the talk bears it out. Every entry is settled by the rules of the reading itself (`settleEvidence`), so a fix or a
 * missed line proves its words, owner and day exactly as a first line does.
 */
import { onceEach, sameSaying } from '../meetingPipeline/sameSaying';
import { heldBy, holdersOf } from '../meetingPipeline/priorMatters';
import { repeatsLine, tellsMatter } from '../meetingPipeline/execBrief';
import { matterWordsOf, plainWordsOf } from '../meetingPipeline/heldTalk';
import { sameWord } from '../meetingPipeline/execBriefFigure';
import { secondsOf } from '../meetingPipeline/meetingFunctions';
import { hasTimeWord, talkOf, type Talk } from '../meetingPipeline/talkSupport';
import type { TranscriptLine } from '../meetingPipeline/transcriptFile';
import { isRecord } from '../../utils/typeGuards';
import { commits, onlyPutForward, settleEvidence, underwayText, type ActionEvidence, type EvidenceOptions, type SettledMinutes } from './minutesEvidence';

/** Bounds on what one reply may change */
const MAX_FIXES = 20;
const MAX_MISSED = 20;
/** Two lines this close in the talk can be the same task in other words */
const SAME_TALK_SECONDS = 120;
/** A number of a new line must have been said this close to its quote */
const NUMBER_SECONDS = 60;
const MAX_FIGURES = 10;
/** Words of substance two lines of one owner must share to be one task, said within {@link SAME_TALK_SECONDS} */
const SAME_TASK_WORDS = 3;

export interface CheckFix { id: string; text: string; owner: string; due: string; quote: string; at: string }
export interface CheckMissed { kind: 'action' | 'decision' | 'question'; state?: string; text: string; owner: string; due: string; quote: string; at: string }
export interface CheckDrop { id: string; state: 'proposed' | 'underway' }
/** A target, weighting or other figure that no entry of the reading has */
export interface CheckFigure { text: string; quote: string; at: string }
export interface CheckReply { fix: CheckFix[]; missed: CheckMissed[]; drop?: CheckDrop[]; figures?: CheckFigure[] }

const str = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const list = (v: unknown, max: number): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isRecord).slice(0, max) : []);

const MAX_DROPS = 30;

/** The reply as far as it is usable; null when it holds no list */
export function decodeCheck(raw: unknown): CheckReply | null {
    if (!isRecord(raw) || (!Array.isArray(raw.fix) && !Array.isArray(raw.missed) && !Array.isArray(raw.drop) && !Array.isArray(raw.figures))) return null;
    const entry = (e: Record<string, unknown>): Omit<CheckFix, 'id'> => ({ text: str(e.text), owner: str(e.owner), due: str(e.due), quote: str(e.quote), at: str(e.at) });
    return {
        figures: list(raw.figures, MAX_FIGURES).map((e) => ({ text: str(e.text), quote: str(e.quote), at: str(e.at) })).filter((f) => /\d/.test(f.text)),
        drop: list(raw.drop, MAX_DROPS).flatMap((e) => {
            const state = str(e.state);
            return state === 'proposed' || state === 'underway' ? [{ id: str(e.id), state }] : [];
        }),
        fix: list(raw.fix, MAX_FIXES).map((e) => ({ id: str(e.id), ...entry(e) })).filter((f) => f.id !== ''),
        missed: list(raw.missed, MAX_MISSED).flatMap((e) => {
            const kind = str(e.kind);
            return (kind === 'action' || kind === 'decision' || kind === 'question') && str(e.text) !== '' ? [{ kind, ...(str(e.state) ? { state: str(e.state) } : {}), ...entry(e) }] : [];
        }),
    };
}

/** The entries of the reading that the check is shown, one a line: `id | owner | due | text` */
export function firstReadingRows(settled: SettledMinutes): string {
    const cell = (v: string): string => (v === 'TBC' ? '' : v.replace(/\s+/g, ' ').replace(/\|/g, '/'));
    const row = (id: string, owner: string, due: string, text: string): string => `${id} | ${cell(owner)} | ${cell(due)} | ${cell(text)}`;
    return [
        ...settled.json.actions.map((a) => row(a.id ?? '', a.owner, a.due_date, a.text)),
        ...settled.json.decisions.map((d) => row(d.id, d.owner ?? '', d.due_date ?? '', d.text)),
        ...settled.apart.open.map((q, i) => row(`Q${i + 1}`, '', '', q.text)),
        // Told, but not as a task: the check says whether somebody takes one of them on
        ...settled.json.notable_points.map((n, i) => row(`N${i + 1}`, '', '', n.text)),
        ...settled.json.risks.map((r, i) => row(`R${i + 1}`, '', '', r.text)),
        ...settled.apart.proposed.map((p, i) => row(`P${i + 1}`, '', '', p.text)),
    ].filter((line) => !line.endsWith('| ')).join('\n');
}

/** A new wording must be of the same matter, with no number that neither the old words nor the talk near the quote hold */
function sameMatter(before: string, after: string, talk: Talk, at: string): boolean {
    if (!tellsMatter(after, before) && !tellsMatter(before, after) && holdersOf(after, [before]).length === 0) return false;
    const old = new Set(plainWordsOf(before));
    const fresh = plainWordsOf(after).filter((w) => /^\d/.test(w) && !old.has(w));
    return talk.numbersSaid(fresh.join(' '), at, undefined, NUMBER_SECONDS);
}

interface Proven { owner: string; due: string; ownerOpen: boolean; evidence: ActionEvidence }

/** One entry's words, owner and day, settled as a line of a first reading; null when its quote is not found in the talk */
function proveAction(fix: CheckFix, text: string, lines: readonly TranscriptLine[], opts: EvidenceOptions): Proven | null {
    const s = settleEvidence({ actions: [{ text, owner: fix.owner, due_date: fix.due, quote: fix.quote, source_timecodes: [fix.at], state: 'agreed' }] }, lines, opts);
    const a = s.json.actions[0];
    if (!a || !a.id || s.unproven.includes(a.id)) return null;
    return { owner: a.owner, due: a.due_date, ownerOpen: s.ownerOpen.includes(a.id), evidence: s.evidence[a.id] };
}

/** The first reading with the check's fixes and missed lines that the talk bears out. The reading given is not changed. */
/** A decision or a question said twice is listed once: the fuller decision, the first question */
function listOnce(out: SettledMinutes): void {
    out.json.decisions = onceEach(out.json.decisions, (d) => d.text);
    if (out.apart.open.length !== out.json.open_questions.length) return;
    const again = new Set(out.apart.open.flatMap((q, i) => (out.apart.open.slice(0, i).some((o) => sameSaying(o.text, q.text)) ? [i] : [])));
    out.apart.open = out.apart.open.filter((_, i) => !again.has(i));
    out.json.open_questions = out.json.open_questions.filter((_, i) => !again.has(i));
}

export function applyCheck(first: SettledMinutes, reply: CheckReply, lines: readonly TranscriptLine[], opts: EvidenceOptions = {}): SettledMinutes {
    const out: SettledMinutes = structuredClone(first);
    const talk = talkOf(lines);
    applyFixes(out, reply.fix, talk, lines, opts);
    applyDrops(out, reply.drop ?? []);
    addMissed(out, reply.missed, talk, lines, opts);
    addFigures(out, reply.figures ?? [], talk, lines, opts);
    // A fix that says a decision was only put forward takes it out of the decisions
    for (const d of out.json.decisions.filter((x) => opts.levels === true && onlyPutForward(x.text))) setAside(out, d.id);
    if (opts.levels === true) listOnce(out);
    out.checked = true;
    return out;
}

function applyFixes(out: SettledMinutes, fixes: readonly CheckFix[], talk: Talk, lines: readonly TranscriptLine[], opts: EvidenceOptions): void {
    const added = out.added ?? {};
    const done = new Set<string>();
    for (const fix of fixes) {
        if (done.has(fix.id) || Object.prototype.hasOwnProperty.call(added, fix.id)) continue;
        const action = out.json.actions.find((a) => a.id === fix.id);
        const decision = out.json.decisions.find((d) => d.id === fix.id);
        const question = /^Q\d+$/.test(fix.id) ? out.apart.open[Number(fix.id.slice(1)) - 1] : undefined;
        const old = action?.text ?? decision?.text ?? question?.text;
        if (old === undefined) continue;
        // A wording that speaks of the check itself is not the matter's: the old words stay
        const words = /\bfirst reading\b/i.test(fix.text) ? '' : fix.text;
        const text = words || old;
        // The words first: without them nothing of the entry is taken
        const proven = proveAction(fix, text, lines, opts);
        const at = proven?.evidence.at;
        if (!proven || !at || (words !== '' && !sameMatter(old, words, talk, at))) continue;
        done.add(fix.id);
        const timed = hasTimeWord(proven.evidence.quote ?? '');
        const due = fix.due !== '' && timed && /^\d{4}-\d{2}-\d{2}$/.test(proven.due) ? proven.due : '';
        if (action) {
            action.text = text;
            // New words are borne out by the fix's quote, not by the old one
            if (words !== '' && out.evidence[fix.id]) { const { quote, at: heard } = proven.evidence; out.evidence[fix.id] = { ...out.evidence[fix.id], quote, at: heard }; }
            if (due) { action.due_date = due; delete out.evidence[fix.id].dueSaid; }
            if (fix.owner !== '') takeOwner(out, fix.id, proven);
        } else if (decision) {
            decision.text = text;
            if (words !== '') out.decisionTimes[fix.id] = at;
            if (due) decision.due_date = due;
        } else if (question) {
            question.text = text;
            const listed = out.json.open_questions.find((q) => q.text === old);
            if (listed) listed.text = text;
        }
    }
}

/**
 * Actions that are no task leave the list and are still told: as not agreed, or as a point. Never one whose own words take it on or ask
 * for it, and never more than half the list (two of a short one): a reply that drops more has misread the task.
 */
function applyDrops(out: SettledMinutes, drops: readonly CheckDrop[]): void {
    let room = Math.max(2, Math.floor(out.json.actions.length / 2));
    let decisionRoom = Math.max(2, Math.floor(out.json.decisions.length / 2));
    for (const d of drops) {
        if (d.state === 'proposed' && decisionRoom > 0 && out.json.decisions.some((x) => x.id === d.id)) { decisionRoom--; setAside(out, d.id); continue; }
        const i = out.json.actions.findIndex((a) => a.id === d.id);
        const e = out.evidence[d.id];
        if (i < 0 || !e || commits(e) || room <= 0) continue;
        room--;
        const [a] = out.json.actions.splice(i, 1);
        const own = (a as { part?: string }).part;
        const part = own ? { part: own } : {};
        if (d.state === 'underway') out.json.notable_points.push({ id: nextId('N', out.json.notable_points.map((n) => n.id)), agenda_item_ref: a.agenda_item_ref, text: underwayText(a.text, a.owner, a.due_date), confidence: a.confidence, ...part });
        else out.apart.proposed.push({ text: a.text, ...(a.owner && a.owner !== 'TBC' ? { owner: a.owner } : {}), ...(e.at ? { at: e.at } : {}), ...part });
        delete out.evidence[d.id];
        out.unproven = out.unproven.filter((x) => x !== d.id);
        out.unstated = out.unstated.filter((x) => x !== d.id);
        out.ownerOpen = out.ownerOpen.filter((x) => x !== d.id);
    }
}

/** A decision that was only put forward: told under what was proposed, never as decided */
function setAside(out: SettledMinutes, id: string): void {
    const i = out.json.decisions.findIndex((d) => d.id === id);
    if (i < 0) return;
    const [d] = out.json.decisions.splice(i, 1);
    const part = (d as { part?: string }).part;
    const at = out.decisionTimes[id];
    out.apart.proposed.push({ text: d.text, ...(d.owner && d.owner !== 'TBC' ? { owner: d.owner } : {}), ...(at ? { at } : {}), ...(part ? { part } : {}) });
    delete out.decisionTimes[id];
}

/** The part of the meeting a time falls in, when the reading listed parts */
function partAtTime(out: SettledMinutes, at: string): { part?: string } {
    const s = secondsOf(at) ?? -1;
    const part = out.parts?.find((p) => p.spans.some(([from, to]) => s >= from && s <= to))?.id;
    return part ? { part } : {};
}

const numbersOf = (text: string): string[] => text.match(/\d+(?:[.,]\d+)*/g) ?? [];

/** A figure no entry has becomes a point, which a note in levels always shows */
function addFigures(out: SettledMinutes, figures: readonly CheckFigure[], talk: Talk, lines: readonly TranscriptLine[], opts: EvidenceOptions): void {
    for (const f of figures) {
        const at = proveAction({ id: '', text: f.text, owner: '', due: '', quote: f.quote, at: f.at }, f.text, lines, opts)?.evidence.at;
        if (!at || !talk.numbersSaid(f.text, at, undefined, NUMBER_SECONDS)) continue;
        const rows = [...out.json.actions, ...out.json.decisions, ...out.json.notable_points, ...out.json.risks, ...out.apart.open, ...out.apart.proposed];
        const numbers = numbersOf(f.text);
        // The same numbers are the same figure only where the words speak of the same thing
        const words = matterWordsOf(f.text).filter((w) => !/\d/.test(w));
        if (rows.some((r) => { const has = new Set(numbersOf(r.text)); const there = matterWordsOf(r.text); return numbers.every((n) => has.has(n)) && words.filter((w) => there.some((t) => sameWord(t, w))).length >= Math.min(2, words.length); })) continue;
        out.json.notable_points.push({ id: nextId('N', out.json.notable_points.map((n) => n.id)), agenda_item_ref: null, text: f.text, confidence: 'medium', ...partAtTime(out, at) } as SettledMinutes['json']['notable_points'][number]);
    }
}

/** A new owner, unless it is not clear who is meant, or the old one promised it in their own words and is not among the new */
function takeOwner(out: SettledMinutes, id: string, proven: Proven): void {
    const action = out.json.actions.find((a) => a.id === id);
    const was = out.evidence[id];
    if (!action || !was || proven.ownerOpen || proven.owner === 'TBC') return;
    if (was.ownerGround === 'promised' && proven.evidence.ownerGround !== 'promised' && !proven.owner.toLowerCase().includes(action.owner.toLowerCase())) return;
    action.owner = proven.owner;
    const { quote, at, speaker, speakerConfirmed, ownerGround } = proven.evidence;
    out.evidence[id] = { ...was, ownerGround, quote, at, speaker, speakerConfirmed };
    out.ownerOpen = out.ownerOpen.filter((x) => x !== id);
}

/** The id after the largest one in use with this letter */
const nextId = (letter: string, ids: readonly (string | undefined)[]): string =>
    `${letter}${Math.max(0, ...ids.map((i) => Number(i?.slice(1)) || 0)) + 1}`;

function addMissed(out: SettledMinutes, missed: readonly CheckMissed[], talk: Talk, lines: readonly TranscriptLine[], opts: EvidenceOptions): void {
    // What the check itself calls a mere idea, or work already going on, is no new task
    const no = (m: CheckMissed): boolean => m.kind === 'action' && m.state === 'underway';
    const raw = (kind: CheckMissed['kind']): unknown[] => missed.filter((m) => m.kind === kind && !no(m))
        .map((m, i) => ({ id: `X${i}`, text: m.text, owner: m.owner, due_date: m.due, quote: m.quote, verbatim_quote: m.quote, source_timecodes: [m.at], state: m.kind === 'action' && m.state === 'proposed' ? 'proposed' : 'agreed' }));
    const found = settleEvidence({ actions: raw('action'), decisions: raw('decision'), open_questions: raw('question') }, lines, opts);
    const partAt = (at: string): { part?: string } => partAtTime(out, at);
    const sharedWords = (a: string, b: string): number => { const there = matterWordsOf(b); return matterWordsOf(a).filter((w) => there.some((t) => sameWord(t, w) || (w.length >= 6 && t.length >= 6 && t.slice(0, 5) === w.slice(0, 5)))).length; };
    /** The meeting's own year and the next are known from its date, whether or not somebody said them */
    const year = Number(opts.day?.slice(0, 4));
    const withoutYear = (text: string): string => (year ? text.replace(new RegExp(`\\b(?:${year}|${year + 1})\\b`, 'g'), '') : text);
    /** Numbers said near the quote, and a day only where the words speak of time */
    const supported = (text: string, due: string, at: string, quote: string): boolean =>
        talk.numbersSaid(withoutYear(text), at, undefined, NUMBER_SECONDS) && (!/^\d{4}-/.test(due) || hasTimeWord(quote));
    /** A row of the same kind already tells it */
    const told = (text: string, rows: readonly string[]): boolean => heldBy(text, rows) || rows.some((r) => repeatsLine(text, r) || sameSaying(text, r));

    /**
     * The same task as one on the list: the same words, or the same matter said by the same person or in the same minutes. A line that
     * only resembles another is kept, since a missed task is not seen and a doubled one is.
     */
    const listed = (text: string, owner: string, at: string): boolean => out.json.actions.some((x) => {
        if (repeatsLine(text, x.text)) return true;
        const there = secondsOf(out.evidence[x.id ?? '']?.at ?? '');
        const near = there !== null && Math.abs(there - (secondsOf(at) ?? -1000)) <= SAME_TALK_SECONDS;
        const sameOwner = owner !== 'TBC' && x.owner === owner;
        if (near && sameOwner && sharedWords(text, x.text) >= SAME_TASK_WORDS) return true;
        return (near || sameOwner) && (heldBy(text, [x.text]) || tellsMatter(text, x.text) || tellsMatter(x.text, text));
    });

    for (const a of found.json.actions) {
        const e = a.id ? found.evidence[a.id] : undefined;
        if (!e?.quote || !e.at || !supported(a.text, a.due_date, e.at, e.quote) || listed(a.text, a.owner, e.at)) continue;
        const id = nextId('A', out.json.actions.map((x) => x.id));
        out.json.actions.push({ ...a, id, agenda_item_ref: null, ...partAt(e.at) });
        out.evidence[id] = e;
        if (a.id && found.ownerOpen.includes(a.id)) out.ownerOpen.push(id);
        // A task somebody took on is not also "not agreed". The row is emptied, not removed: the others are named by their place.
        out.apart.proposed = out.apart.proposed.map((p) => (p.text !== '' && (told(a.text, [p.text]) || tellsMatter(a.text, p.text) || tellsMatter(p.text, a.text)) ? { ...p, text: '' } : p));
    }
    for (const p of found.apart.proposed) {
        if (!p.at || !talk.numbersSaid(withoutYear(p.text), p.at, undefined, NUMBER_SECONDS) || told(p.text, [...out.json.actions, ...out.apart.proposed, ...out.json.notable_points, ...out.json.risks].map((x) => x.text))) continue;
        out.apart.proposed.push({ text: p.text, ...(p.owner ? { owner: p.owner } : {}), at: p.at, ...partAt(p.at) });
    }
    for (const d of found.json.decisions) {
        const at = found.decisionTimes[d.id];
        const quote = d.verbatim_quote ?? '';
        if (!at || !supported(d.text, d.due_date ?? '', at, quote) || told(d.text, [...out.json.decisions, ...out.json.open_questions].map((x) => x.text))) continue;
        const id = nextId('D', out.json.decisions.map((x) => x.id));
        out.json.decisions.push({ ...d, id, agenda_item_ref: null, ...partAt(at) });
        out.decisionTimes[id] = at;
    }
    found.apart.open.forEach((q, i) => {
        if (!q.at || !talk.numbersSaid(q.text, q.at, undefined, NUMBER_SECONDS) || told(q.text, [...out.apart.open, ...out.json.decisions].map((x) => x.text))) return;
        out.apart.open.push({ text: q.text, at: q.at, ...partAt(q.at) });
        out.json.open_questions.push({ ...found.json.open_questions[i], ...partAt(q.at) });
    });
}
