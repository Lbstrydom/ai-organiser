/**
 * The stored brief of the layouts in levels. `codeLevelsBrief` makes it by code alone from the checked reading: counts in In short, no
 * why, no topics, and every row that has no line of its own in "Also said". `buildLevels` adds what the topics call wrote, taken only
 * where the talk bears it out. Pure.
 */
import { err, ok, type Result } from '../../core/result';
import { isRecord } from '../../utils/typeGuards';
import { countOf } from '../../utils/smallHelpers';
import { codeOnlyBrief, isStoredExecBrief, storable, shortText, tellsMatter, repeatsLine, type BriefInput, type ExecBriefV1, ITEM_LABEL } from './execBrief';
import { bulletGrounded } from './execBriefParse';
import { LEVELS_BOUNDS, type Change, type LevelsV1, type Line, type QA, type Term, type Topic, type TopicEnd } from './execBriefShape';
import { heldAt, matterWordsOf, plainWordsOf } from './heldTalk';
import { sameWord } from './execBriefFigure';
import { secondsOf } from './meetingFunctions';
import { cleanTitle, dueFor, isMyName, isNobody, ownerHeading, plainLine, type MeetingAction } from './meetingNoteFormat';
import { holdersOf } from './priorMatters';
import { isTranslated } from './talkLanguage';
import { hasTimeWord, talkOf, type Talk } from './talkSupport';
import type { TranscriptLine } from './transcriptFile';

/** What the levels layout needs of the reading besides the rows, in the order of the actions of the note */
export interface LevelsSource {
    actionIds: string[];
    /** Actions whose owner is not clear or that were not stated as agreed */
    unsure: string[];
    /** The parts the person tells in brief: each is one folded callout of its short version, and has no topics */
    briefParts: Array<{ title: string; brief: string; spans: ReadonlyArray<readonly [number, number]> }>;
    /** What is to be done about a risk, by the risk's row id */
    mitigations?: Readonly<Record<string, string>>;
}

export interface LevelsInput {
    /** The output-language setting the note is written in; absent or empty: English */
    noteLanguage?: string;
    input: BriefInput;
    source: LevelsSource;
    actions: readonly MeetingAction[];
    lines: readonly TranscriptLine[];
    /** The note's own kind, which a remake keeps */
    kind?: LevelsV1['kind'];
    /** The day of the meeting, YYYY-MM-DD */
    day?: string;
}

export interface LevelsMade { brief: ExecBriefV1; actions: MeetingAction[]; title?: string; dropped: number }

/** The numbers, negations, conditions and names of a line, which the line that stays must hold */
function mustHold(line: string): { names: string[]; all: string[] } {
    // A name may open a line, so every capitalised word counts but the ones a sentence starts with
    const names = (line.match(/\p{Lu}[\p{L}-]+/gu) ?? []).filter((w) => !/^(?:The|This|That|These|Those|It|We|They|There|An|Under)$/.test(w)).flatMap(plainWordsOf);
    return { names, all: plainWordsOf(line).filter((w) => /\d/.test(w) || /^(?:no|not|never|without|unless|except|if|only|until|when|after|before)$|n't$/.test(w)).concat(names) };
}

/** Whether `stays` holds what `gone` says: all that `mustHold` names, and four fifths of its longer words. In doubt, both lines stay. */
function coveredBy(gone: string, stays: string): boolean {
    const theirs = plainWordsOf(stays);
    const there = new Set(theirs);
    const { names, all: must } = mustHold(gone);
    const words = [...new Set(plainWordsOf(gone).filter((w) => w.length > 3))];
    const held = words.filter((w) => there.has(w)).length;
    // Who did what to whom: the names also come in the same order
    let from = 0;
    const inOrder = names.every((w) => { const at = theirs.indexOf(w, from); from = at + 1; return at >= 0; });
    return inOrder && must.every((w) => there.has(w)) && held >= 3 && held * 5 >= words.length * 4;
}

/** For a bullet that says it tells this line: its names, numbers and conditions are all there, in whatever words the rest is told */
function keeps(line: string, bullet: string): boolean {
    const theirs = plainWordsOf(bullet);
    const there = new Set(theirs);
    // The ids are the model's own word: the bullet must also share half the line, and must not turn it round
    const words = [...new Set(plainWordsOf(line).filter((w) => w.length > 3))];
    const negates = (all: readonly string[]): boolean => all.some((w) => /^(?:no|not|never|without)$|n't$/.test(w));
    return mustHold(line).all.every((w) => there.has(w)) && words.filter((w) => there.has(w)).length * 2 >= words.length && (!negates(theirs) || negates(plainWordsOf(line)));
}

const BOUNDS = { fixedBySeconds: 60 } as const;
/** The lead of a reason that stands in a topic and not on its action's line */
const WHY_LEAD = 'Why';

const infoCounts = (news: number, open: number): string =>
    [news > 0 ? `${news} new or changing` : '', open > 0 ? countOf(open, 'question not answered', 'questions not answered') : ''].filter((x) => x !== '').join(' · ') || 'Nothing new or open';

/** Nothing records that somebody refused a proposal, so a short page never says it was not agreed */
const asProposed = (l: Line): Line => (l.label === ITEM_LABEL.proposed ? { ...l, label: 'Proposed' } : l);
/** A line that opens with its label's own word says it twice ("Proposed: Proposed to …") */
const labelOnce = (l: Line): Line => {
    const own = l.label ? new RegExp(`^${l.label}\\b[\\s:,–-]*`, 'i').exec(l.text) : null;
    const rest = own ? l.text.slice(own[0].length) : '';
    return rest === '' ? l : { ...l, text: rest[0].toUpperCase() + rest.slice(1) };
};
const levelsLine = (l: Line): Line => labelOnce(asProposed(l));

/** `asked`: the ids of the actions an information meeting asked of the reader; every other action is a line of "Also said" there. */
export function codeLevelsBrief(input: BriefInput, kind: LevelsV1['kind'], asked: ReadonlySet<string> = new Set()): Result<ExecBriefV1> {
    const made = codeOnlyBrief(input);
    if (!made.ok) return made;
    const { sections, detail } = made.value;
    const kindOf = new Map(input.rows.map((r) => [r.id, r.kind]));
    const also: Line[] = [...sections.worth, ...detail.alsoDiscussed, ...detail.small, ...detail.dropped.map((l) => ({ ...l, label: 'Dropped' }))];
    let { open } = sections;
    let { bottom } = made.value;
    if (kind === 'info') {
        // Only what was asked and not answered stands under Questions and answers; a risk or a thing put off is said, no question
        const question = (l: Line): boolean => l.id !== undefined && kindOf.get(l.id) === 'question';
        also.push(...open.filter((l) => !question(l)));
        open = open.filter(question);
        for (const r of input.rows) {
            const text = plainLine(r.text);
            if (r.kind !== 'action' || r.twice || text === '' || asked.has(r.id)) continue;
            const who = r.owner ? ownerHeading(r.owner, input.reader) : 'Unassigned';
            also.push({ id: r.id, ...(who === 'Unassigned' ? {} : { label: who }), text });
        }
        bottom = [{ text: infoCounts(sections.decided.length, open.length), ids: [], by: 'code' }];
    }
    const brief: ExecBriefV1 = {
        ...made.value, bottom,
        sections: { ...sections, open: open.map(levelsLine), worth: [] },
        detail: { ...detail, alsoDiscussed: [], small: [], dropped: [] },
        levels: { kind, day: '', topics: [], also: also.map(levelsLine) },
    };
    return isStoredExecBrief(brief) ? ok(brief) : err('brief-invalid');
}

// ---- the reply ------------------------------------------------------------------------------------------------------------------

const str = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const list = (v: unknown, max: number): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isRecord).slice(0, max) : []);
/** One safe line of at most `max` characters, as the stored brief keeps words */
const clean = (v: unknown, max: number): string => shortText(storable(str(v)), max);

const agreedByReader = (a: MeetingAction, id: string, unsure: ReadonlySet<string>, reader: readonly string[]): boolean =>
    (isMyName(a.owner, reader) || /^(?:everyone|everybody|all|all of us)$/i.test(a.owner.trim()))
    && !!a.evidence?.quote && a.evidence.state === 'agreed' && !unsure.has(id);

/** `working` unless the reply says `information` and the reading holds neither two decisions made there nor three tasks somebody took on */
function kindOfMeeting(said: unknown, x: LevelsInput): LevelsV1['kind'] {
    if (x.kind) return x.kind;
    if (said !== 'information') return 'levels';
    const decided = x.input.rows.filter((r) => r.kind === 'decision' && !r.twice).length;
    const taken = x.actions.filter((a) => a.evidence?.state === 'agreed' && !isNobody(a.owner) && !/^(?:everyone|everybody|all)\b/i.test(a.owner)).length;
    return decided >= 2 || taken >= 3 ? 'levels' : 'info';
}


/** `named`: a person or group the talk holds. Names are the same in a translation, so it is checked either way. */
interface Grounding { talk: Talk; named: Talk['wordsSaid']; held: (text: string) => boolean; dropped: number }

/**
 * A sentence is held against the talk by its time, its numbers and its words. In a note set to another language than the talk, its
 * words cannot be compared: only times, numbers, names and quotes are checked there, and an invented sentence with none of them can
 * stand. Which case it is comes from the talk and the setting, never from how many sentences fail.
 */
function groundingOf(x: LevelsInput): Grounding {
    const talk = talkOf(x.lines, x.day ? Number(x.day.slice(0, 4)) : undefined);
    const named: Talk['wordsSaid'] = (...of) => talk.wordsSaid(...of);
    return { talk: isTranslated(x.lines, x.noteLanguage ?? '') ? { ...talk, wordsSaid: () => true } : talk, named, held: (text) => heldAt(text, x.lines) !== null, dropped: 0 };
}

/**
 * How a topic ended, as the talk bears it out. "Decided" also needs a decision of the reading behind it: a topic never claims one the
 * note does not have. What is not borne out is left out, never replaced by another outcome.
 */
function endOf(raw: Record<string, unknown> | undefined, topicAt: string | null, span: { from: number; to: number } | undefined, decided: ReadonlyMap<string, string>, g: Grounding): TopicEnd | undefined {
    const state = str(raw?.state).toLowerCase();
    if (state === 'none') return { state };
    if (state !== 'decided' && state !== 'open' && state !== 'info') return undefined;
    const text = clean(raw!.text, LEVELS_BOUNDS.text);
    const at = g.talk.place(raw!.at) ?? topicAt;
    const borne = text !== '' && at !== null && g.talk.numbersSaid(text, at, span) && g.talk.wordsSaid(text, at);
    // The cited decision is about the same matter: at least two of its words of substance are in the outcome
    const about = (id: string): boolean => { const said = matterWordsOf(decided.get(id) ?? ''); return said.filter((w) => matterWordsOf(text).some((t) => sameWord(t, w))).length >= Math.min(2, said.length) && said.length > 0; };
    if (state === 'decided' && !(Array.isArray(raw!.ids) && raw!.ids.some((i) => about(str(i))))) return undefined;
    // "Still open" that only says a decision again, with no word of doubt, is that decision
    const doubt = plainWordsOf(text).some((w) => /^(?:no|not|still|unclear|open|whether|if|pending|yet|undecided|nobody)$|n't$/.test(w));
    if (state === 'open' && !doubt && [...decided.keys()].some((id) => about(id) && matterWordsOf(decided.get(id)!).every((w) => matterWordsOf(text).some((t) => sameWord(t, w))))) return undefined;
    if (borne || (text !== '' && g.held(text))) return { state, text };
    if (text !== '') g.dropped++;
    return state === 'info' ? { state } : undefined;
}

/** Whether one of the lines says this already */
const saidIn = (text: string, lines: readonly string[]): boolean => lines.some((s) => tellsMatter(text, s) || repeatsLine(text, s) || coveredBy(text, s));
const newNumber = (text: string, lines: readonly string[]): boolean => {
    const there = new Set(lines.flatMap(plainWordsOf));
    return plainWordsOf(text).some((w) => /\d/.test(w) && !there.has(w));
};

/** The topics, each bullet at a line of the talk with numbers and words that were said there, and none that says a line shown above */
function topicsOf(raw: unknown, x: LevelsInput, shown: readonly string[], g: Grounding, named: Array<{ text: string; ids: string[] }> = [], decided: ReadonlyMap<string, string> = new Map()): Topic[] {
    const names = new Set([
        ...x.lines.flatMap((l) => plainWordsOf(`${l.speaker ?? ''} ${l.text}`)),
        // A name said letter by letter ("A. B. C.") is the name, so its bullet keeps the lead
        ...x.lines.flatMap((l) => (l.text.match(/(?<![\p{L}\p{N}])\p{L}(?:[\s.-]+\p{L}(?![\p{L}\p{N}]))+/gu) ?? []).flatMap((m) => plainWordsOf(m.replace(/[^\p{L}]/gu, '')))),
        ...[...x.input.header.attendees, ...x.input.reader].flatMap(plainWordsOf),
    ]);
    const read = list(raw, LEVELS_BOUNDS.topics).map((t) => ({
        title: clean(t.title, LEVELS_BOUNDS.title), at: g.talk.place(t.at), end: isRecord(t.end) ? t.end : undefined,
        bullets: list(t.bullets, LEVELS_BOUNDS.bullets).map((b) => ({ lead: clean(b.lead, LEVELS_BOUNDS.lead).replace(/:$/, ''), text: clean(b.text, LEVELS_BOUNDS.text), at: g.talk.place(b.at), ids: Array.isArray(b.ids) ? b.ids.map(str) : [] })),
    })).filter((t) => t.title !== '');
    // A part told in brief has its own callout: what was said inside it is no topic's
    const briefed = (at: string | null): boolean => { const s = secondsOf(at ?? undefined); return s !== null && x.source.briefParts.some((p) => p.spans.some(([from, to]) => s >= from && s <= to)); };
    const out: Topic[] = [];
    for (const t of read) {
        const times = [t.at, ...t.bullets.map((b) => b.at)].flatMap((a) => { const s = secondsOf(a ?? undefined); return s === null ? [] : [s]; });
        const span = times.length > 0 ? { from: Math.min(...times), to: Math.max(...times) } : undefined;
        const bullets: Topic['bullets'] = [];
        const how = endOf(t.end, t.at, span, decided, g);
        // An outcome line stands only when it says something the page above does not
        const above = [...shown, ...out.flatMap((o) => [...(o.end?.text ? [o.end.text] : []), ...o.bullets.map((b) => b.text)])];
        const said = how?.text !== undefined && (saidIn(how.text, above) || (how.state === 'decided' && !newNumber(how.text, above)));
        // No bare word in its place: "Decided." over a topic that also holds views and status would claim more than was decided
        const end = said ? undefined : how;
        let saidByEnd = false;
        for (const b of t.bullets) {
            if (briefed(b.at)) continue;
            // The outcome line says it already
            if (end?.text && repeatsLine(b.text, end.text)) { saidByEnd = true; named.push({ text: end.text, ids: b.ids }); continue; }
            const timed = b.text !== '' && b.at !== null && g.talk.numbersSaid(b.text, b.at, span) && g.talk.wordsSaid(b.text, b.at);
            // Its time may be wrong while the talk holds it elsewhere: the words stay, the time goes
            if (!timed && !(b.text !== '' && g.held(b.text))) { g.dropped++; continue; }
            // Said once: not by a line shown above, and not by an earlier bullet, in either wording
            if (saidIn(b.text, shown)) continue;
            if ([...out.flatMap((o) => o.bullets), ...bullets].some((s) => s.lead === (b.lead || undefined) && (repeatsLine(b.text, s.text) || coveredBy(b.text, s.text)))) continue;
            const lead = b.lead !== '' && plainWordsOf(b.lead).some((w) => names.has(w)) ? b.lead : '';
            // Without its lead, a bullet that opens on "it" or "they" no longer says what it is about
            if (b.lead !== '' && lead === '' && /^(?:it|this|that|these|those|they|he|she)\b/i.test(b.text)) continue;
            bullets.push({ ...(lead ? { lead } : {}), text: b.text, ...(timed ? { at: b.at! } : {}) });
            named.push({ text: b.text, ids: b.ids });
        }
        const at = briefed(t.at) ? bullets[0]?.at : t.at;
        // A topic whose one line is its outcome stays
        if (bullets.length > 0 || saidByEnd || (end?.text && t.bullets.length === 0 && !briefed(t.at))) out.push({ title: t.title, ...(at ? { at } : {}), ...(end ? { end } : {}), bullets });
    }
    return out;
}

/** Why each action and decision matters, only as the meeting said it near the item */
function whys(raw: unknown, x: LevelsInput, g: Grounding): Map<string, string> {
    const rows = new Map(x.input.rows.map((r) => [r.id, r]));
    const out = new Map<string, string>();
    for (const [id, said] of Object.entries(isRecord(raw) ? raw : {})) {
        const row = rows.get(id);
        const why = clean(said, LEVELS_BOUNDS.text);
        if (!row || why === '' || !row.at || repeatsLine(why, row.text)) continue;
        if (g.talk.numbersSaid(why, row.at) && g.talk.wordsSaid(why, row.at, row.text)) out.set(id, why);
        else g.dropped++;
    }
    return out;
}

/** What an information meeting adds: the changes (a change that tells a decision keeps that decision's id) */
function changesOf(raw: unknown, brief: ExecBriefV1, g: Grounding): Change[] {
    const decided = brief.sections.decided;
    const out: Change[] = [];
    let next = 0;
    for (const c of list(raw, LEVELS_BOUNDS.changes)) {
        const text = clean(c.what, LEVELS_BOUNDS.text);
        const at = g.talk.place(c.at);
        if (text === '' || at === null || !g.talk.numbersSaid(text, at) || !g.talk.wordsSaid(text, at)) { g.dropped++; continue; }
        let from = clean(c.from, LEVELS_BOUNDS.title);
        if (from !== '' && !(g.talk.numbersSaid(from, at, undefined, BOUNDS.fixedBySeconds) && g.talk.saidAt(plainWordsOf(from).filter((w) => w.length > 2), at))) from = '';
        let who = clean(c.who, LEVELS_BOUNDS.title);
        if (who !== '' && !/^every(?:one|body)$/i.test(who) && !g.named(who, at)) who = '';
        const free = (id: string): boolean => decided.some((l) => l.id === id) && !out.some((o) => o.id === id);
        const said = str(c.id);
        const id = free(said) ? said : decided[holdersOf(text, decided.map((l) => l.text)).find((i) => free(decided[i].id ?? '')) ?? -1]?.id ?? `C${++next}`;
        const own = { ...(from ? { from } : {}), ...(who ? { who } : {}), at };
        // The decision's own words stay: a change that tells one only says from when and for whom
        out.push({ id, text: decided.find((l) => l.id === id)?.text ?? text, ...own });
    }
    return out;
}

/** Questions and answers. A question of the reading that was answered loses its open line and stands here in the reading's words. */
function questionsOf(raw: unknown, brief: ExecBriefV1, g: Grounding): { questions: Array<QA & { open: boolean }>; answered: Set<string> } {
    const open = brief.sections.open;
    const answered = new Set<string>();
    const stays = new Set<string>();
    const questions: Array<QA & { open: boolean }> = [];
    for (const q of list(raw, LEVELS_BOUNDS.questions)) {
        const asked = clean(q.question, LEVELS_BOUNDS.text);
        const at = g.talk.place(q.at);
        if (asked === '' || at === null) { g.dropped++; continue; }
        let a = clean(q.answer, LEVELS_BOUNDS.text);
        if (a !== '' && !(g.talk.numbersSaid(a, at) && g.talk.wordsSaid(a, at))) { a = ''; g.dropped++; }
        const known = open.find((l) => l.id === str(q.id)) ?? open[holdersOf(asked, open.map((l) => l.text))[0] ?? -1]
            ?? open.find((l) => repeatsLine(asked, l.text) || repeatsLine(l.text, asked));
        if (known?.id !== undefined) {
            if (a === '' || answered.has(known.id) || stays.has(known.id)) { stays.add(known.id); continue; }
            answered.add(known.id);
            questions.push({ id: known.id, q: known.text, a, at, open: q.open === true });
        } else if (g.talk.numbersSaid(asked, at) && g.talk.wordsSaid(asked, at)) {
            questions.push({ q: asked, ...(a ? { a } : {}), at, open: a === '' || q.open === true });
        } else g.dropped++;
    }
    return { questions, answered };
}

/** Requests to the listeners with words that stand: the reader's own as actions, one for another named person as a line said */
function asksOf(raw: unknown, x: LevelsInput, g: Grounding): { actions: MeetingAction[]; said: Line[]; texts: string[] } {
    const reader = x.input.reader;
    const speakers = [...x.lines.map((l) => l.speaker ?? ''), ...x.input.header.attendees].filter((s) => s !== '' && !/^speaker \d+$/i.test(s));
    const actions: MeetingAction[] = [];
    const said: Line[] = [];
    const texts: string[] = [];
    for (const a of list(raw, LEVELS_BOUNDS.asks)) {
        let text = clean(a.text, LEVELS_BOUNDS.text);
        const at = g.talk.place(a.at);
        const quote = str(a.quote);
        if (text === '' || at === null || !g.talk.quoted(quote, at) || !g.talk.numbersSaid(text, at) || !g.talk.wordsSaid(text, at, quote)) { g.dropped++; continue; }
        const by = clean(a.by, LEVELS_BOUNDS.lead);
        // The day as the quote itself says it: another time word there vouches for nothing
        const spoken = ` ${plainWordsOf(quote).join(' ')} `;
        const due = hasTimeWord(quote) && spoken.includes(` ${plainWordsOf(by).join(' ')} `) ? dueFor(by, x.day) : undefined;
        if (by !== '' && !due && g.talk.numbersSaid(by, at) && g.talk.wordsSaid(by, at)) text = `${text} (${/^(?:by|before|until|after)\b/i.test(by) ? by : `by ${by}`})`;
        texts.push(text);
        const who = str(a.who);
        if (!isMyName(who, reader) && isMyName(who, speakers)) said.push({ label: ownerHeading(who, reader), text });
        else actions.push({ text, owner: reader[0] ?? '', at, ...(due ? { due } : {}) });
    }
    return { actions, said, texts };
}

const nextDay = (raw: unknown, x: LevelsInput, talk: Talk): string | undefined => {
    if (!isRecord(raw)) return undefined;
    const at = talk.place(raw.at);
    const quote = str(raw.quote);
    const day = dueFor(str(raw.day), x.day);
    return at !== null && day && hasTimeWord(quote) && talk.quoted(quote, at) ? day : undefined;
};

/** In short as the model wrote it, each bullet grounded in the entries it rests on, or in the talk as a whole when it names none */
function shortOf(raw: unknown, x: LevelsInput, known: ReadonlySet<string>, g: Grounding): ExecBriefV1['bottom'] {
    const byId = new Map(x.input.rows.map((r) => [r.id, r]));
    const whole = x.lines.length > 0 ? { from: 0, to: Math.max(...x.lines.map((l) => l.at)) } : undefined;
    const out: ExecBriefV1['bottom'] = [];
    for (const b of list(raw, LEVELS_BOUNDS.short)) {
        const text = clean(b.text, LEVELS_BOUNDS.text);
        const ids = (Array.isArray(b.ids) ? [...new Set(b.ids.map(str))] : []).filter((i) => known.has(i)).slice(0, LEVELS_BOUNDS.ids);
        const rows = ids.filter((i) => byId.has(i));
        const good = text !== '' && (rows.length > 0 ? bulletGrounded(text, rows, byId, x.lines) : g.talk.numbersSaid(text, '0:00', whole))
            // Its words were said somewhere in the meeting, or stand in the entries it rests on
            && g.talk.wordsSaid(text, '0:00', rows.map((i) => byId.get(i)!.text).join(' '), whole?.to ?? 0);
        if (!good) { g.dropped++; continue; }
        // A decision copied word for word stands under Decided already
        if (rows.some((i) => plainWordsOf(byId.get(i)!.text).join(' ') === plainWordsOf(text).join(' '))) continue;
        out.push({ text, ids, by: 'model' });
    }
    return out;
}

/**
 * A remake that keeps the note's own action list: "Also said" does not repeat an action that stands in it (a row of the reading's
 * actions, or a request without a row). The same brief when nothing repeats.
 */
export function withoutActionsShown(brief: ExecBriefV1, note: string): ExecBriefV1 {
    // Each action of the note with the person's heading it stands under
    let owner = '';
    const shown = note.split(/\r?\n/).flatMap((l) => {
        const heading = /^### (.*)$/.exec(l);
        if (heading) owner = heading[1].trim();
        const m = /^\s*- \[[ xX]\]\s*(.*)$/.exec(l);
        return m ? [{ owner, text: m[1].replace(/\s*\[(?:due|at):: [^\]]*\]/g, '').replace(/\s*\^aio-\w+\s*$/, '') }] : [];
    });
    const also = brief.levels?.also;
    if (!brief.levels || !also) return brief;
    const stands = (l: Line): boolean => (l.id === undefined || l.id.startsWith('A')) && shown.some((s) => {
        if (l.label !== undefined && s.owner !== '' && s.owner !== l.label) return false;
        const text = l.text.replace(/\s*\([^()]*\)$/, '');
        return tellsMatter(text, s.text) || repeatsLine(text, s.text);
    });
    const kept = also.filter((l) => !stands(l));
    if (kept.length === also.length) return brief;
    const gone = new Set(also.filter((l) => !kept.includes(l)).flatMap((l) => (l.id === undefined ? [] : [l.id])));
    return { ...brief, bottom: brief.bottom.map((b) => ({ ...b, ids: b.ids.filter((i) => !gone.has(i)) })), levels: { ...brief.levels, also: kept } };
}

/** Each brief part as one callout of its short version */
const briefTopics = (parts: LevelsSource['briefParts']): Topic[] => parts.map((p) => ({
    title: clean(p.title, LEVELS_BOUNDS.title), bullets: [{ text: clean(p.brief, LEVELS_BOUNDS.text) }],
})).filter((t) => t.title !== '' && t.bullets[0].text !== '');

/**
 * Of the topics running at one time, the one the matter is about: the only one, or the one that shares clearly the most of its words,
 * two at least. Of two that fit alike neither is known to be its own.
 */
function fitting(running: readonly Topic[], matter: string): Topic | undefined {
    if (running.length < 2) return running[0];
    const words = [...new Set(matterWordsOf(matter))];
    const share = running.map((t) => {
        const theirs = matterWordsOf([t.title, ...t.bullets.map((b) => b.text)].join(' '));
        return words.filter((w) => theirs.some((o) => sameWord(o, w))).length;
    });
    const most = Math.max(...share);
    return most >= 2 && share.filter((n) => n === most).length === 1 ? running[share.indexOf(most)] : undefined;
}

/**
 * Each reason that stands on no action line goes into a topic: nothing when one says it already, else the topic with a bullet naming the
 * action, else one that was running at the action's time (see {@link fitting}). Returns the ids no topic takes, whose reason stays on the line.
 */
function placeReasons(topics: Topic[], reasons: ReadonlyMap<string, MeetingAction>, why: ReadonlyMap<string, string>, named: ReadonlyArray<{ text: string; ids: string[] }>, briefed: readonly Topic[]): Set<string> {
    const open = topics.filter((t) => !briefed.includes(t));
    const stays = new Set<string>();
    // Each topic's times as its own bullets give them, read before any reason is added: one reason must not widen it for the next
    const spans = new Map(open.map((t) => {
        const times = [t.at, ...t.bullets.map((b) => b.at)].flatMap((a) => { const v = secondsOf(a); return v === null ? [] : [v]; });
        return [t, times.length > 0 ? { from: Math.min(...times), to: Math.max(...times) } : null] as const;
    }));
    for (const [id, { at, text }] of reasons) {
        const reason = why.get(id)!;
        if (topics.some((t) => (t.end?.text && coveredBy(reason, t.end.text)) || t.bullets.some((b) => coveredBy(reason, b.text)))) continue;
        const tells = new Set(named.filter((n) => n.ids.includes(id)).map((n) => n.text));
        const s = secondsOf(at);
        const around = (t: Topic): boolean => { const span = spans.get(t); return s !== null && !!span && s >= span.from && s <= span.to; };
        const home = open.find((t) => t.bullets.some((b) => tells.has(b.text)) || (t.end?.text !== undefined && tells.has(t.end.text))) ?? fitting(open.filter(around), `${text} ${reason}`);
        if (home && home.bullets.length < LEVELS_BOUNDS.bullets) home.bullets.push({ lead: WHY_LEAD, text: reason, ...(at ? { at } : {}) });
        else stays.add(id);
    }
    return stays;
}

/**
 * The note in levels from the checked reading and the topics call's reply; `reply` null: what code makes alone. The action list is the
 * reading's, each with its why; an information meeting keeps only what was asked of the reader.
 */
export function buildLevels(x: LevelsInput, reply: Record<string, unknown> | null): Result<LevelsMade> {
    const kind = kindOfMeeting(reply?.kind, x);
    const g = groundingOf(x);
    const asks = kind === 'info' ? asksOf(reply?.asks, x, g) : { actions: [], said: [], texts: [] };
    const unsure = new Set(x.source.unsure);
    const kept = x.actions.map((a, i) => ({ a, id: x.source.actionIds[i] ?? '' }))
        .filter(({ a, id }) => kind === 'levels' || agreedByReader(a, id, unsure, x.input.reader));
    const made = codeLevelsBrief(x.input, kind, new Set(kept.map((k) => k.id)));
    if (!made.ok) return made;
    const brief = made.value;
    const levels = brief.levels!;
    // The reading can hold one matter as a question and as put off. A working meeting keeps the put-off line, which says why; an
    // information meeting, where that line stands under "Also said", keeps the question.
    const putOff = brief.sections.open.filter((l) => l.label === ITEM_LABEL.later);
    brief.sections.open = brief.sections.open.filter((l) => l.label !== undefined || !putOff.some((p) => tellsMatter(l.text, p.text)));
    const why = whys(reply?.why, x, g);
    // A why stands on the reader's own actions and on decisions; any other action's reason belongs in its topic
    const me = x.input.reader[0]?.trim() ?? '';
    const others = new Map(kept.filter(({ a, id }) => why.has(id) && !(me !== '' && ownerHeading(a.owner, x.input.reader) === me)).map(({ a, id }) => [id, a]));
    const actions = kept.map(({ a, id }) => (why.has(id) && !others.has(id) ? { ...a, why: why.get(id)! } : a));
    // An ask the reading has already as a task of the reader is that task
    const own = actions.map((a) => a.text);
    const all = [...actions, ...asks.actions.filter((a) => holdersOf(a.text, own).length === 0)];
    const announced = new Set(x.input.rows.filter((r) => r.kind === 'announced').map((r) => r.id));
    brief.sections.decided = brief.sections.decided.map((line) => {
        // Decided by others or before: it stands under Decided, and says that this meeting did not take it
        const l = line.id !== undefined && announced.has(line.id) ? { ...line, label: 'Decided before' } : line;
        const said = l.id === undefined ? undefined : why.get(l.id);
        return said ? { ...l, under: [{ label: 'Why', text: said }, ...(l.under ?? [])] } : l;
    });
    const shown = [...brief.sections.decided, ...brief.sections.open].map((l) => l.text).concat(x.actions.map((a) => a.text), [...why].flatMap(([id, t]) => (others.has(id) ? [] : [t]))).filter((t) => t !== '');
    const named: Array<{ text: string; ids: string[] }> = [];
    let topics = topicsOf(reply?.topics, x, kind === 'info' ? all.map((a) => a.text).concat(brief.sections.decided.map((l) => l.text)) : shown, g, named,
        new Map(brief.sections.decided.flatMap((l) => (l.id === undefined ? [] : [[l.id, l.text] as const]))));

    if (kind === 'info') {
        const changes = changesOf(reply?.changes, brief, g).filter((c) => !asks.texts.some((t) => tellsMatter(t, c.text)))
            .filter((c, i, all) => !all.slice(0, i).some((e) => repeatsLine(c.text, e.text) || coveredBy(c.text, e.text)));
        const meaning = list(reply?.meaning, LEVELS_BOUNDS.meaning).flatMap((m) => {
            const text = clean(m.text, LEVELS_BOUNDS.text);
            const at = g.talk.place(m.at);
            if (text !== '' && at !== null && g.talk.numbersSaid(text, at) && g.talk.wordsSaid(text, at)) return [{ text, at }];
            g.dropped++;
            return [];
        });
        const terms: Term[] = list(reply?.terms, LEVELS_BOUNDS.terms).flatMap((t) => {
            const term = clean(t.term, LEVELS_BOUNDS.lead);
            const text = clean(t.text, LEVELS_BOUNDS.text);
            const at = g.talk.place(t.at);
            const explained = term !== '' && text !== '' && at !== null && g.talk.saidAt(plainWordsOf(term), at) && g.talk.numbersSaid(text, at) && g.talk.wordsSaid(text, at, undefined, BOUNDS.fixedBySeconds);
            if (explained) return [{ term, text, at }];
            g.dropped++;
            return [];
        });
        const { questions, answered } = questionsOf(reply?.questions, brief, g);
        brief.sections.open = brief.sections.open.filter((l) => l.id === undefined || !answered.has(l.id));
        // Each matter once: an answered question a topic tells stands there; one still open stays a question and the bullet goes
        const tells = (q: QA): boolean => topics.some((t) => t.bullets.some((b) => tellsMatter(b.text, q.a ? `${q.q} ${q.a}` : q.q)));
        const open = [...questions.filter((q) => q.open).map((q) => q.q), ...brief.sections.open.map((l) => l.text)];
        topics = topics.map((t) => ({ ...t, bullets: t.bullets.filter((b) => !open.some((q) => tellsMatter(b.text, q))) })).filter((t) => t.bullets.length > 0 || t.end?.text !== undefined);
        const qa = questions.filter((q) => q.open || q.id !== undefined || !tells(q)).map(({ open: _open, ...q }) => q);
        Object.assign(levels, {
            ...(changes.length > 0 ? { changes } : {}), ...(meaning.length > 0 ? { meaning } : {}),
            ...(qa.length > 0 ? { questions: qa } : {}), ...(terms.length > 0 ? { terms } : {}),
        });
    }

    // Told by a topic or as something new, a row needs no second line under "Also said"; an action is never taken for told
    const briefed = briefTopics(x.source.briefParts);
    const actionIds = new Set(x.source.actionIds);
    // A part told in brief always has its callout; the topics give way to it at the bound
    levels.topics = [...topics.slice(0, Math.max(0, LEVELS_BOUNDS.topics - briefed.length)), ...briefed].slice(0, LEVELS_BOUNDS.topics);
    const toldBy = levels.topics.filter((t) => !briefed.includes(t)).flatMap((t) => [...(t.end?.text ? [t.end.text] : []), ...t.bullets.map((b) => b.text)]);
    const calledOut = levels.topics.filter((t) => briefed.includes(t));
    const changed = levels.changes ?? [];
    const changedIds = new Set(changed.map((c) => c.id));
    const told = toldBy.concat(changed.map((c) => c.text));
    // A line under "Also said" that a kept bullet or a line above tells is not said again
    const stands = new Set(levels.topics.flatMap((t) => [t.end?.text ?? '', ...t.bullets.map((b) => b.text)]));
    const toldAbove = (l: Line): boolean => named.some((n) => stands.has(n.text) && l.id !== undefined && n.ids.includes(l.id) && keeps(l.text, n.text))
        || [...brief.sections.decided, ...brief.sections.open, ...all].some((s) => coveredBy(l.text, s.text));
    const rest = [
        ...levels.also.filter((l) => !(l.label === ITEM_LABEL.later && [...brief.sections.open.filter((o) => o.label === undefined).map((o) => o.text), ...(levels.questions ?? []).map((q) => q.q)].some((q) => tellsMatter(q, l.text)))).filter((l) => (l.id !== undefined && actionIds.has(l.id))
            || (!(l.id !== undefined && changedIds.has(l.id)) && !toldAbove(l) && holdersOf(l.text, told).length === 0 && !calledOut.some((t) => l.text.startsWith(`**${t.title}**`)))),
    ];
    // A request to another person that the reading has as their action is one line: the action's, with the name and the day asked for
    const said = [...asks.said];
    levels.also = rest.map((l) => {
        if (l.id === undefined || !actionIds.has(l.id)) return l;
        const i = said.findIndex((s) => (l.label === undefined || l.label === s.label) && tellsMatter(s.text.replace(/\s*\([^()]*\)$/, ''), l.text));
        if (i < 0) return l;
        // The action keeps its own checked words; the request adds the name and the day
        const [ask] = said.splice(i, 1);
        const by = /\s*\([^()]*\)$/.exec(ask.text)?.[0] ?? '';
        return { ...l, ...(ask.label ? { label: ask.label } : {}), text: `${l.text}${by}` };
    }).concat(said);
    // Put on last, so nothing is taken for said above because of it. A risk carries what is done about it, when that was said and it is short
    brief.sections.open = brief.sections.open.map((l) => {
        const how = clean(x.source.mitigations?.[l.id ?? ''], LEVELS_BOUNDS.text);
        return how !== '' && g.held(how) ? { ...l, text: `${l.text.replace(/[.\s]+$/, '')}. Mitigation: ${how.replace(/[.\s]+$/, '')}` } : l;
    });
    // Put into the topics last, so no line above is taken for told because of a reason
    const stays = placeReasons(levels.topics, others, why, named, briefed);
    const listed = stays.size === 0 ? all : all.map((a, i) => (i < kept.length && stays.has(kept[i].id) ? { ...a, why: why.get(kept[i].id)! } : a));
    const moved = [...others.keys()].flatMap((id) => (stays.has(id) ? [] : [why.get(id)!]));
    if (moved.length > 0) levels.moved = moved;
    levels.day = x.day ?? '';
    const next = nextDay(reply?.next_meeting, x, g.talk);
    if (next) levels.next = next;

    const known = new Set([
        ...[...brief.sections.decided, ...brief.sections.open, ...levels.also].flatMap((l) => (l.id === undefined ? [] : [l.id])),
        ...(levels.changes ?? []).map((c) => c.id), ...(levels.questions ?? []).flatMap((q) => (q.id ? [q.id] : [])),
    ]);
    const short = shortOf(reply?.in_short, x, known, g);
    if (short.length > 0) brief.bottom = short;
    else if (kind === 'info') brief.bottom = [{ text: infoCounts((levels.changes ?? []).length || brief.sections.decided.length, brief.sections.open.length), ids: [], by: 'code' }];

    if (!isStoredExecBrief(brief)) return err('brief-invalid');
    const title = cleanTitle(reply?.title, 80);
    return ok({ brief, actions: listed, dropped: g.dropped, ...(title ? { title } : {}) });
}
