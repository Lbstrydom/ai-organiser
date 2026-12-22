/**
 * A remake of the same talk keeps the rest of the note as the reader knows it (pure). `carryForward` (`priorMatters.ts`) keeps the lines of
 * Decided and Still open; this keeps Worth knowing, Also discussed, Smaller follow-ups and the Bottom line. A note the reader may already
 * have read, shared or acted on does not change under them when nothing new was heard; Start fresh is the way to a new take.
 *
 * Only for the same talk (no added call transcript, document, notes or corrections since the note was made: the caller decides). Then:
 * - every line the note shows in Worth knowing, Also discussed and Smaller follow-ups is kept exactly as written, read from the note, so a
 *   hand edit stays and a line the person took out stays out;
 * - a row of the new reading is added only when the note does not say its matter anywhere it shows (`holdersOf`, `repeatsLine`, and
 *   `figureSaid` for a figure), when it was not a line the person took out (one the brief the note was written with rendered and the note
 *   no longer shows), and when no row added before it says it: each matter once, across the sections. A follow-up is the same as a kept
 *   one also when it has the same time;
 * - Worth knowing keeps its limit: kept lines first, then additions; an addition with no room goes to Also discussed, as the builder does;
 * - the Bottom line is kept as the note shows it while Decided and Still open show the same lines as before, and its bullets still rest on
 *   lines of the brief; otherwise it is the new reading's.
 * `onlyNew` (a document was added to a finished note, `CarryOptions.onlyNew`): a row with the same figures as a line of the note is that
 * line's matter too, and the Bottom line is kept whatever was added at the top.
 * No model call. A result the stored validator would refuse is never returned: then the new reading's brief stands as it was made.
 */
import { BRIEF_BOUNDS, bulletRests, codeBottomLine, figureSaid, isExecBrief, repeatsLine, storable, tellsMatter, type FigureSaid } from './execBrief';
import { BRIEF_HEADING, WORTH_KNOWING_MAX, YOUR_MOVE_PREFIX, type ExecBriefV1, type Line } from './execBriefShape';
import { DETAIL_SUBHEADING, MOMENT, bullet, figure } from './execBriefRender';
import { sameFigures } from './heldTalk';
import { holdersOf, sectionBullets, type SectionBullet } from './priorMatters';

/** The sections of a brief note whose lines are read here, by the headings the render gives them */
type Part = 'bottom' | 'decided' | 'open' | 'next' | 'worth' | 'added' | 'detail' | 'also' | 'small' | 'dropped' | 'byPoint';
/** The sections whose lines say a matter the note shows (the Bottom line sums up; Agenda by point gives outcomes only) */
const SAYS: ReadonlySet<Part> = new Set(['decided', 'open', 'next', 'worth', 'added', 'also', 'small', 'dropped']);
const DETAIL: ReadonlySet<Part | null> = new Set(['detail', 'also', 'small', 'dropped', 'byPoint']);
const TOP_HEADING: ReadonlyMap<string, Part> = new Map([
    [BRIEF_HEADING.bottom, 'bottom'], [BRIEF_HEADING.decided, 'decided'], [BRIEF_HEADING.open, 'open'], [BRIEF_HEADING.next, 'next'], [BRIEF_HEADING.worth, 'worth'],
    [BRIEF_HEADING.added, 'added'], [BRIEF_HEADING.detail, 'detail'],
]);
const SUB_HEADING: ReadonlyMap<string, Part> = new Map([
    [`### ${DETAIL_SUBHEADING.alsoDiscussed}`, 'also'], [`### ${DETAIL_SUBHEADING.small}`, 'small'],
    [`### ${DETAIL_SUBHEADING.dropped}`, 'dropped'], [`### ${DETAIL_SUBHEADING.byPoint}`, 'byPoint'],
]);

/**
 * The section a heading opens: a `##` heading of the brief, a `###` subheading of Detailed minutes, or an owner's `###` heading under Next
 * steps (still Next steps); anything else: none
 */
function partAt(heading: string, current: Part | null): Part | null {
    if (heading.startsWith('## ')) return TOP_HEADING.get(heading) ?? null;
    if (heading.startsWith('### ') && DETAIL.has(current)) return SUB_HEADING.get(heading) ?? 'detail';
    if (heading.startsWith('### ') && current === 'next') return 'next';
    return null;
}

/** An action line of Next steps as words: no checkbox, inline fields or block id */
const actionWords = (text: string): string => text.replace(/^\[[ xX]\]\s*/, '').replace(/\s*\[[\w-]+:: [^\]]*\]/g, '').replace(/\s*\^aio-\w+\s*$/, '').trim();

/** The note's bullets by section; a bullet indented deeper than one level is kept under its top line too, so no word the note shows is lost */
const noteParts = (note: string): Array<SectionBullet<Part>> => sectionBullets<Part>(note, partAt, true)
    .map((b) => (b.section === 'next' ? { ...b, text: actionWords(b.text), under: b.under.map(actionWords) } : b));

/** The three sections kept here */
type Kept = 'worth' | 'also' | 'small';
const KEPT: readonly Kept[] = ['worth', 'also', 'small'];

/** A line as the note shows it in its section, without the bullet: a figure of Worth knowing in bold, a line of the detail with its time */
const shownAs = (part: Kept | 'decided' | 'open', l: Line): string => (part === 'worth' && l.id === undefined ? figure(l) : bullet(l, part === 'also' || part === 'small')).slice(2);
const linesOf = (b: ExecBriefV1, part: Kept | 'decided' | 'open'): readonly Line[] =>
    part === 'worth' ? b.sections.worth : part === 'also' ? b.detail.alsoDiscussed : part === 'small' ? b.detail.small : b.sections[part];

/**
 * The lines of Worth knowing, Also discussed, Smaller follow-ups and the Bottom line the note shows, with the lines under them: what a
 * remake of the same talk keeps, so a text made before a hand edit there is not reused.
 */
export function shownLinesOf(note: string): string[] {
    return noteParts(note).filter((b) => b.section === 'worth' || b.section === 'also' || b.section === 'small' || b.section === 'bottom')
        .map((b) => [b.section, b.text, ...b.under].join('\n'));
}

/** Every line the note shows outside Decided, Still open and the Bottom line, its actions included, as words */
export const otherLinesOf = (note: string): string[] => noteParts(note).filter((b) => SAYS.has(b.section) && b.section !== 'decided' && b.section !== 'open').flatMap((b) => [b.text, ...b.under]);

/** How many lines of a section were kept from the note and how many the new reading added */
export interface KeptCount { kept: number; added: number }
export interface KeptShown {
    brief: ExecBriefV1;
    counts: Record<Kept, KeptCount>;
    /** The Bottom line the note showed was kept, or the new reading's stands */
    bottom: 'kept' | 'remade';
    /**
     * Why the lines could not be kept: the result would not have been a valid brief. Then `brief` is the new reading's as made, and the
     * caller must not write it in the note's place (the runtime stops the remake with `meeting-remake-keep-failed`).
     */
    refused?: string;
}

/** The words a row of the reading says, its label included ("Next meeting: Tuesday") */
const saysOf = (l: Line): string => (l.label ? `${l.label}: ${l.text}` : l.text);
/** A matter too short for `tellsMatter` is judged only by a line that says it whole */
const tooShort = (text: string): boolean => !tellsMatter(text, text);
const NEXT_MEETING = 'Next meeting';

/** Whether one of `texts` says what the row says: the same matter, the same words, or for a figure its value and subject */
function said(l: Line, texts: readonly string[]): boolean {
    if (texts.length === 0) return false;
    const says = saysOf(l);
    if (texts.some((t) => repeatsLine(says, t))) return true;
    // The one next meeting the brief shows: a note that names it already says it, whatever the date's words
    if (l.label === NEXT_MEETING && texts.some((t) => t.startsWith(`${NEXT_MEETING}:`))) return true;
    if (l.id === undefined && l.label !== undefined) {
        const at = l.text.lastIndexOf(' → ');
        const f: FigureSaid = { label: l.label, values: at < 0 ? [l.text] : [l.text.slice(0, at), l.text.slice(at + 3)] };
        if (figureSaid(f, texts)) return true;
    }
    return !tooShort(says) && holdersOf(says, texts).length > 0;
}

/** A kept line of the note: the line its brief rendered when it still reads so (its label and figure kept), else its words as written */
function keptLine(part: Kept, b: SectionBullet<Part>, hints: readonly Line[]): Line {
    const under = b.under.map((u): Line => ({ text: storableAsIs(u) }));
    const hint = hints.find((h) => shownAs(part, h) === b.text);
    if (hint) {
        // A figure has no id; any other line gets one below (an id of the reading before means nothing in this one)
        const figureLine = hint.id === undefined && hint.label !== undefined;
        return {
            ...(figureLine ? {} : { id: '' }), ...(hint.label !== undefined ? { label: hint.label } : {}), text: hint.text,
            ...(hint.at !== undefined ? { at: hint.at } : {}), ...(under.length > 0 ? { under } : {}),
        };
    }
    const moment = part === 'worth' ? null : MOMENT.exec(b.text);
    const words = moment ? b.text.slice(0, moment.index) : b.text;
    const at = moment ? moment[0].trim().slice(1, -1) : undefined;
    // Words a stored line may not hold (a block id, a comment marker, past its length) are made storable, the rest stays as written
    return { id: '', text: storableAsIs(words), ...(at !== undefined ? { at } : {}), ...(under.length > 0 ? { under } : {}) };
}

/** The words as written when a stored line may hold them, else as `storable` makes them, an HTML comment (which the note does not show) left out */
const storableAsIs = (text: string): string => (text.length <= BRIEF_BOUNDS.line && !/<!--|-->|\^aio-/.test(text) ? text : storable(text.replace(/<!--[\s\S]*?-->/g, ' ')));

/** Every id the brief places, the Bottom line's aside */
const idsOf = (b: ExecBriefV1): string[] => [b.sections.decided, b.sections.open, b.sections.worth, b.detail.alsoDiscussed, b.detail.dropped, b.detail.small]
    .flat().flatMap((l) => (l.id === undefined || l.id === '' ? [] : [l.id]));

/** Decided and Still open as shown, line by line with the lines under them, in any order */
const topShown = (lines: ReadonlyArray<{ text: string; under: readonly string[] }>): string => lines.map((l) => [l.text, ...l.under].join('\n')).sort().join('\n\n');

/**
 * The brief a remake of the same talk writes: `made`, the new reading's, with the lines the note shows kept (see the module comment).
 * `before`: the brief the note's glance block was rendered from, when it is on file; it tells a line the person took out, the label and
 * figure of a kept line, and the ids of the Bottom line's bullets. Without it every shown line is kept all the same, nothing taken out is
 * known, and the Bottom line is the new reading's.
 */
export function keepShownLines(made: ExecBriefV1, note: string, before: ExecBriefV1 | null, onlyNew = false): KeptShown {
    const parts = noteParts(note);
    const of = (p: Part): Array<SectionBullet<Part>> => parts.filter((b) => b.section === p);
    const counts: Record<Kept, KeptCount> = { worth: { kept: 0, added: 0 }, also: { kept: 0, added: 0 }, small: { kept: 0, added: 0 } };
    const none = (refused?: string): KeptShown => ({ brief: made, counts, bottom: 'remade', ...(refused ? { refused } : {}) });
    const shown = parts.filter((b) => SAYS.has(b.section));
    const shownText = new Set(shown.flatMap((b) => [b.text, ...b.under]));
    // What the note says anywhere it shows, and what Decided and Still open say now (the kept lines and a row that adds to them)
    const sayings = [
        ...shown.flatMap((b) => [b.text, ...b.under]),
        ...[...made.sections.decided, ...made.sections.open].flatMap((l) => [shownAs('decided', l), ...(l.under ?? []).map((u) => bullet(u, false).slice(2))]),
    ];
    // A line the brief the note was written with showed, which the note no longer shows: the person took it out (or changed it)
    // (a line indented under another included)
    const underOf = (l: Line): string[] => (l.under ?? []).map((u) => bullet(u, false).slice(2));
    const gone = before === null ? [] : (['decided', 'open', 'worth', 'also', 'small'] as const)
        .flatMap((p) => linesOf(before, p).flatMap((l) => [shownAs(p, l), ...underOf(l)])).concat(before.detail.dropped.flatMap((l) => [bullet(l, true).slice(2), ...underOf(l)]))
        .filter((t) => !shownText.has(t));

    // A line with no words a brief can hold (only a comment, say) has nothing to keep; under lines likewise
    const worded = (l: Line): Line => {
        const under = (l.under ?? []).filter((u) => u.text !== '');
        const bare: Line = { ...l };
        delete bare.under;
        return under.length > 0 ? { ...bare, under } : bare;
    };
    const keptOf = (p: Kept, hints: readonly Line[]): Line[] => of(p).map((b) => worded(keptLine(p, b, hints))).filter((l) => l.text !== '' || l.label !== undefined);
    const kept: Record<Kept, Line[]> = {
        worth: keptOf('worth', before?.sections.worth ?? []),
        also: keptOf('also', before?.detail.alsoDiscussed ?? []),
        small: keptOf('small', before?.detail.small ?? []),
    };
    const additions: Record<Kept, Line[]> = { worth: [], also: [], small: [] };
    const addedSays: string[] = [];
    for (const part of KEPT) {
        for (const l of linesOf(made, part)) {
            const says = saysOf(l);
            // The same follow-up at the same moment is the same one, however many rows of the reading stand there
            const sameTime = part === 'small' && l.at !== undefined ? kept.small.find((k) => k.at === l.at) : undefined;
            if (sameTime || said(l, sayings) || (onlyNew && sayings.some((t) => sameFigures(says, t)))) {
                // A kept line of the same matter takes the row's id, so what the reading keyed by it (a bullet of the Bottom line) still finds it
                const holder = sameTime?.id === '' ? sameTime : sameTime ? undefined : KEPT.flatMap((p) => kept[p]).find((k) => k.id === '' && said(l, [saysOf(k)]));
                if (holder && l.id !== undefined) holder.id = l.id;
                continue;
            }
            if (said(l, gone) || said(l, addedSays)) continue;
            additions[part].push(l);
            addedSays.push(says);
        }
    }
    // Fresh ids for the kept lines no row stood for: after every id the brief places, under a letter of their own
    const taken = new Set([...idsOf(made), ...KEPT.flatMap((p) => kept[p]).flatMap((l) => (l.id ? [l.id] : []))]);
    let n = 0;
    for (const l of KEPT.flatMap((p) => kept[p])) {
        if (l.id !== '') continue;
        do n++; while (taken.has(`K${n}`));
        l.id = `K${n}`;
        taken.add(l.id);
    }
    // Worth knowing: kept lines first, then additions, within its limits; what has no room stands in Also discussed
    const worth: Line[] = [];
    const overflow: Line[] = [];
    const fits = (l: Line): boolean => worth.length < WORTH_KNOWING_MAX
        && (l.id === undefined ? worth.filter((w) => w.id === undefined).length < BRIEF_BOUNDS.figures : worth.filter((w) => w.id !== undefined).length < BRIEF_BOUNDS.worth);
    for (const l of kept.worth) (fits(l) ? worth : overflow).push(l);
    const addedWorth: Line[] = [];
    for (const l of additions.worth) {
        if (fits(l)) { worth.push(l); addedWorth.push(l); } else overflow.push(l);
    }
    const alsoDiscussed = [...overflow.filter((l) => kept.worth.includes(l)), ...kept.also, ...overflow.filter((l) => !kept.worth.includes(l)), ...additions.also];
    const small = [...kept.small, ...additions.small];
    counts.worth = { kept: kept.worth.length, added: addedWorth.length };
    counts.also = { kept: kept.also.length, added: additions.also.length + additions.worth.length - addedWorth.length };
    counts.small = { kept: kept.small.length, added: additions.small.length };
    const body: ExecBriefV1 = { ...made, sections: { ...made.sections, worth }, detail: { ...made.detail, alsoDiscussed, small } };

    // The Bottom line: the note's, while Decided and Still open show what they showed
    const noteTop = topShown([...of('decided'), ...of('open')]);
    const madeTop = topShown([...made.sections.decided, ...made.sections.open].map((l) => ({ text: shownAs('decided', l), under: underOf(l) })));
    const own = of('bottom').map((b) => b.text).filter((t) => !`- ${t}`.startsWith(YOUR_MOVE_PREFIX));
    const keptBottom = onlyNew || noteTop === madeTop ? bottomAgain(before, body, own) : null;
    const remade: ExecBriefV1 = { ...body, bottom: restingBottom(made.bottom, body) };
    const brief: ExecBriefV1 | null = keptBottom ? { ...body, bottom: keptBottom } : null;
    if (brief !== null && isExecBrief(brief)) return { brief, counts, bottom: 'kept' };
    if (!isExecBrief(remade)) return none('the kept lines do not make a valid brief');
    return { brief: remade, counts, bottom: 'remade' };
}

/**
 * The Bottom line the note shows (`own`, "Your move" aside, which the write makes again), for the brief `now`. Bullets that are exactly
 * those `before` rendered keep what they rest on, each id taken to the line of `now` that reads as that line did. Bullets the person wrote,
 * or ones whose brief is not on file, rest on the lines at the top they tell (`tellsMatter` either way), else on the first line there:
 * only one line of the brief's own counts ("2 decided · 1 still open") is the code's. Null when there is no bullet, or more than the brief
 * holds, or a bullet's lines cannot be found: then the new reading's stands.
 */
function bottomAgain(before: ExecBriefV1 | null, now: ExecBriefV1, own: readonly string[]): ExecBriefV1['bottom'] | null {
    if (own.length === 0 || own.length > BRIEF_BOUNDS.bullets) return null;
    if (before !== null && own.length === before.bottom.length && own.every((t, i) => t === before.bottom[i].text)) {
        const moved = movedBottom(before, now);
        if (moved !== null) return moved;
    }
    const counts = codeBottomLine(now.sections.decided.length, now.sections.open.filter((l) => l.id !== undefined).length);
    if (own.length === 1 && own[0] === counts) return [{ text: counts, ids: [], by: 'code' }];
    const top = [...now.sections.decided, ...now.sections.open, ...now.sections.worth].filter((l): l is Line & { id: string } => l.id !== undefined && l.id !== '');
    if (top.length === 0) return null;
    return own.map((text) => {
        const told = top.filter((l) => tellsMatter(text, saysOf(l)) || tellsMatter(saysOf(l), text)).slice(0, BRIEF_BOUNDS.bulletIds);
        return { text, ids: (told.length > 0 ? told : top.slice(0, 1)).map((l) => l.id), by: 'model' as const };
    });
}

/** The Bottom line of `before`, its bullets moved to the lines of `now` that read as theirs did; null when one is not shown the same way */
function movedBottom(before: ExecBriefV1, now: ExecBriefV1): ExecBriefV1['bottom'] | null {
    const parts = ['decided', 'open', 'worth', 'also'] as const;
    const idFor = (id: string): string | undefined => {
        for (const p of parts) {
            const was = linesOf(before, p).find((l) => l.id === id);
            if (was === undefined) continue;
            for (const q of parts) {
                const is = linesOf(now, q).find((l) => l.id !== undefined && shownAs(q, l) === shownAs(p, was));
                if (is) return is.id;
            }
            return undefined;
        }
        return undefined;
    };
    const out: ExecBriefV1['bottom'] = [];
    for (const b of before.bottom) {
        const ids = b.ids.map(idFor);
        if (ids.some((id) => id === undefined)) return null;
        const moved = { ...b, ids: ids as string[] };
        if (b.by === 'model' && !bulletRests(moved, now)) return null;
        out.push(moved);
    }
    return out;
}

/** The new reading's Bottom line, without a bullet whose lines are no longer where it may rest; none left: the code's counts */
function restingBottom(bottom: ExecBriefV1['bottom'], brief: ExecBriefV1): ExecBriefV1['bottom'] {
    const model = bottom.filter((b) => b.by === 'model' && bulletRests(b, brief));
    if (model.length > 0) return model;
    const { decided, open } = brief.sections;
    return [{ text: codeBottomLine(decided.length, open.filter((l) => l.id !== undefined).length), ids: [], by: 'code' }];
}

/**
 * The brief a remake writes, without the lines of Worth knowing, Also discussed and Smaller follow-ups the person took out of the note
 * while the remake ran: a line the note showed when the remake read it (`before`) and no longer shows (`now`) is not written back, and a
 * line it still shows has under it what the note has under it now (a line indented under it that was taken out stays out). A Bottom line
 * bullet that rests on a line taken out goes with it; with none left, the Bottom line is the code's counts line. The same brief, unchanged,
 * when nothing was taken out. (`withoutTakenOut` does the same for Decided and Still open.)
 */
export function withoutTakenOutShown(brief: ExecBriefV1, before: string, now: string): ExecBriefV1 {
    if (before === now) return brief;
    const tops = (note: string, p: Kept): Map<string, readonly string[]> => new Map(noteParts(note).filter((b) => b.section === p).map((b) => [b.text, b.under]));
    const removed = new Set<string>();
    let changed = false;
    const keep = (p: Kept, lines: readonly Line[]): Line[] => {
        const was = tops(before, p);
        const is = tops(now, p);
        return lines.flatMap((l): Line[] => {
            const shown = shownAs(p, l);
            const under = was.get(shown);
            if (under === undefined) return [l];
            const still = is.get(shown);
            if (still === undefined) { changed = true; if (l.id !== undefined) removed.add(l.id); return []; }
            const gone = under.filter((u) => !still.includes(u));
            if (gone.length === 0) return [l];
            changed = true;
            const left = (l.under ?? []).filter((u) => !gone.includes(bullet(u, false).slice(2)));
            const bare: Line = { ...l };
            delete bare.under;
            return [left.length > 0 ? { ...bare, under: left } : bare];
        });
    };
    const worth = keep('worth', brief.sections.worth);
    const alsoDiscussed = keep('also', brief.detail.alsoDiscussed);
    const small = keep('small', brief.detail.small);
    if (!changed) return brief;
    const body: ExecBriefV1 = { ...brief, sections: { ...brief.sections, worth }, detail: { ...brief.detail, alsoDiscussed, small } };
    return { ...body, bottom: restingBottom(brief.bottom.filter((b) => !b.ids.some((id) => removed.has(id))), body) };
}
