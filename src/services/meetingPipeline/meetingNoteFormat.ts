/**
 * The meeting and voice note formats, rendered and linted. Pure.
 *
 * A meeting note is: frontmatter, the audio embed, `aio:meeting-glance` (callouts), `## Actions` (grouped by person, one real checkbox
 * line per action with a block id), `aio:meeting-minutes` (`## Detailed minutes`). A voice note is a summary, ideas and the same Actions
 * with no owner groups. The two owned blocks may be regenerated; everything between `## Actions` and the next owned marker is the
 * person's once written.
 */
import type { AgendaForCheck } from './meetingDocs/agendaCheck';
import { looseTimeOf } from '../minutes/looseTime';
import * as yaml from 'js-yaml';
import type { ActionEvidence } from '../minutes/minutesEvidence';
import type { AppliedNames } from './people/namesForMeeting';
import { SECTION_ORDER, type Figure, type GlanceSection, type GlanceV2 } from './glanceSections';
import type { ExecBriefV1, StoredLayout } from './execBriefShape';
import { renderBriefBody } from './execBriefRender';
import { renderLevelsBody } from './levelsRender';
import { ACTIONS_HEADING, ASKED_HEADING, NEXT_STEPS_HEADING } from './noteHeadings';
import { randomId } from '../../utils/smallHelpers';

export const GLANCE_OPEN = '<!-- aio:meeting-glance';
export const GLANCE_CLOSE = '<!-- /aio:meeting-glance -->';
export const VOICE_OPEN = '<!-- aio:voice-summary';
export const VOICE_CLOSE = '<!-- /aio:voice-summary -->';
export const MINUTES_OPEN = '<!-- aio:meeting-minutes -->';
/** Decided and Still open of a note in levels, order two, where they cannot stand in the glance block */
export const DECISIONS_OPEN = '<!-- aio:meeting-decisions -->';
export const DECISIONS_CLOSE = '<!-- /aio:meeting-decisions -->';
export const MINUTES_CLOSE = '<!-- /aio:meeting-minutes -->';
export { ACTIONS_HEADING, ASKED_HEADING, NEXT_STEPS_HEADING };
/** The frontmatter property that binds a note to its layout: a {@link StoredLayout}, or absent for the classic layout. */
export const LAYOUT_KEY = 'aio-layout';
/** The layout a meeting note is written in. Every note written before the brief layout existed is classic. */
export type Layout = 'classic' | StoredLayout;
export const STORED_LAYOUTS: readonly StoredLayout[] = ['brief', 'levels', 'info'];
export const isStoredLayout = (v: unknown): v is StoredLayout => (STORED_LAYOUTS as readonly unknown[]).includes(v);
/** A layout drawn from a stored brief: every one but the classic. Its glance marker and property name it. */
export const hasStoredBrief = (layout: Layout): layout is StoredLayout => layout !== 'classic';
/** The two layouts in levels: folded topics, bold actions with their Why */
export const isLevels = (layout: Layout): layout is 'levels' | 'info' => layout === 'levels' || layout === 'info';

/**
 * The opening line of the glance block of one write. A brief render names its layout BEFORE `write=`, so the line still starts with
 * {@link GLANCE_OPEN} and still ends with ` write=<id> -->`, the two shapes every reader of the marker matches.
 */
export const glanceOpenLine = (writeId: string, layout: Layout = 'classic'): string =>
    `${GLANCE_OPEN}${hasStoredBrief(layout) ? ` layout=${layout}` : ''} write=${writeId} -->`;

/** The note carries the glance block of the write `writeId`, in either marker shape. */
export const glanceMarkerHasWrite = (text: string, writeId: string): boolean =>
    (['classic', ...STORED_LAYOUTS] as const).some((l) => text.includes(glanceOpenLine(writeId, l)));

const LAYOUT_MARKER = /^<!-- aio:meeting-glance layout=(brief|levels|info) write=\S+ -->\s*$/;

/**
 * Per line: inside fenced code. Fenced code is example text, not structure: it neither opens nor closes a section nor yields actions or
 * markers. The one fence definition every reader of a meeting note's structure uses (CommonMark: up to three spaces of indent, three or
 * more backticks or tildes; a backtick fence's info string has no backtick, so such a line is inline code; a closing fence uses the same
 * character, is at least as long as the opener, and carries nothing else).
 */
export function fencedLines(all: readonly string[]): boolean[] {
    const fenced: boolean[] = [];
    let open: string | null = null;
    for (const l of all) {
        fenced.push(open !== null);
        if (open === null) open = fenceOpener(l);
        else if (fenceCloses(l, open)) open = null;
    }
    return fenced;
}
/** The fence a line opens (its backticks or tildes), or null: the one rule behind {@link fencedLines}, for a reader that walks the lines itself. */
export function fenceOpener(line: string): string | null {
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    return m && !(m[1][0] === '`' && m[2].includes('`')) ? m[1] : null;
}
/** The line closes the fence `open`: the same character, at least as long, and nothing else on the line. */
export function fenceCloses(line: string, open: string): boolean {
    const m = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
    return m !== null && m[1][0] === open[0] && m[1].length >= open.length;
}

/**
 * The first line after a section whose text starts at `from`: the next level-1 or level-2 heading or owned marker outside fenced code, or
 * the end. The one extent every reader and checker of a note's sections uses.
 */
export function sectionEnd(lines: readonly string[], fenced: readonly boolean[], from: number): number {
    for (let i = from; i < lines.length; i++) {
        if (!fenced[i] && (/^ {0,3}#{1,2}(?:[ \t]|$)/.test(lines[i]) || /^<!--\s*\/?aio:/.test(lines[i].trim()))) return i;
    }
    return lines.length;
}

/**
 * The layout the glance marker says the note was rendered in, outside fenced code. Evidence only, for refusing and telling: the note's
 * `aio-layout` property decides how a note is read, never this.
 */
export function layoutEvidence(text: string): Layout {
    const lines = text.split(/\r?\n/);
    const fenced = fencedLines(lines);
    const named = lines.flatMap((l, i) => (fenced[i] ? [] : [LAYOUT_MARKER.exec(l)?.[1]])).find(isStoredLayout);
    return named ?? 'classic';
}
export const ACTIONS_GUIDANCE = 'Ticks mark done. Send from Review the actions.';
/** As notes of earlier versions have it: read as the same line, never written again */
const EARLIER_GUIDANCE = 'Ticks mark done. Send from Review meeting actions.';
export const isActionsGuidance = (line: string): boolean => line === ACTIONS_GUIDANCE || line === EARLIER_GUIDANCE;
/** Under the heading of a lean note without actions */
export const NO_ACTIONS = 'No actions.';

export interface MeetingAction {
    text: string;
    /** The owner as the minutes named them; '' / TBC = unassigned */
    owner: string;
    /** YYYY-MM-DD, only when a date was stated */
    due?: string;
    /** mm:ss (or h:mm:ss) in the recording */
    at?: string;
    /** The words behind it, for a meeting that was read in one call. Never in the note. */
    evidence?: ActionEvidence;
    /** The layouts in levels: why it matters, one sentence, shown under the line */
    why?: string;
    /** A time was said that is no day (it stands in the text): no "date needed" */
    dueSaid?: true;
    /** Its owner was not at the meeting */
    away?: true;
    /** Somebody waits for it, or it holds up other work: only then does a missing date show */
    awaited?: true;
}

export interface KeyFact { text: string; at: string }
export interface Glance {
    purpose?: string;
    coreIssue?: string;
    keyFacts: KeyFact[];
    options: string[];
    nextSteps: string[];
}

/** `title` is the short generated title (no date); absent in content generated before titles existed. */
/** `glance` is the classic shape (no `schemaVersion`) or the sections shape (`schemaVersion: 2`); each renders by its own version. */
export interface ClassicMeetingContent { kind: 'meeting'; layout?: undefined; glance: Glance | GlanceV2; actions: MeetingAction[]; minutes: string; title?: string; /** Written without the line that explains the actions: the note does not talk about itself */ lean?: true; /** Only when the person said who was there */ names?: AppliedNames; /** Hash of the file with what was added from the transcript of the call itself; absent without one */ added?: string; /** Lines under the subtitle: the agenda line and how the meeting went. Absent: none */ outline?: string[]; /** The agenda named with the meeting, for its part of the Agenda check; written after the note. Absent: none */ agendaCheck?: AgendaForCheck }
/** A meeting note in the brief layout: rendered from the stored brief alone (`execBriefRender.ts`). */
export interface BriefMeetingContent { kind: 'meeting'; layout: StoredLayout; brief: ExecBriefV1; actions: MeetingAction[]; title?: string; /** Only when the person said who was there */ names?: AppliedNames; /** As on the classic content */ added?: string; /** As on the classic content */ agendaCheck?: AgendaForCheck }
export type MeetingContent = ClassicMeetingContent | BriefMeetingContent;
export interface VoiceContent { kind: 'voice'; summary: string; ideas: string[]; actions: MeetingAction[]; title?: string }
export type NoteContent = MeetingContent | VoiceContent;

export interface RenderOptions {
    writeId: string;
    myNames: readonly string[];
    /** Random source for block ids, 6 base36 characters; injectable for tests */
    newId?: () => string;
    /** The block ids of the actions, drawn before the write; one per action that has text */
    actionIds?: readonly string[];
    /** The vault path of the meeting's transcript file: rendered as one link line above the sections */
    transcriptPath?: string;
    /** The heading texts the importer may have written; the generated title replaces only a heading that still reads exactly one */
    importedHeadings?: readonly string[];
    /** Only for a remake that converts the layout: the actions heading the note has now, so the swap finds and keeps that line */
    actionsHeading?: string;
}

const TITLE_MAX_WORDS = 12;

/**
 * A generated title made safe for a heading and a file name, or undefined when nothing usable is left: one line, no markup, no
 * leading date or time (the file name and the `recorded` property carry the date), at most `max` characters and 12 words.
 */
export function cleanTitle(raw: unknown, max: number): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const t = plainLine(raw)
        .replace(/^\s*(?:\d{4}-\d{2}-\d{2}|\d{1,2}[./]\d{1,2}[./]\d{2,4})(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?[\s,:-]*/, '')
        .replace(/[<>`[\]|#^*_"\\/]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max)
        .replace(/[\s.,;:!?-]+$/, '')
        .trim();
    if (t === '' || t.split(' ').length > TITLE_MAX_WORDS || !/\p{L}/u.test(t)) return undefined;
    return t;
}

/** The link line to the transcript file, or '' when the path could not be written as a link. */
export function transcriptLinkLine(path: string | undefined): string {
    if (!path || /[[\]|#^\r\n]/.test(path)) return '';
    return `Transcript: [[${path.replace(/\.md$/i, '')}|Full transcript]]`;
}


/** One line of text with nothing that could open structure: no newline, no leading list or checkbox marker, no block id. */
export function plainLine(text: string): string {
    return text
        .replace(/[\r\n]+/g, ' ')
        .replace(/<!--|-->/g, '')
        .replace(/\s\^aio-[a-z0-9]+\b/g, '')
        .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]?\]\s*)?/, '')
        .replace(/^#+\s+/, '')
        .replace(/\s+/g, ' ')
        .trim();
}

export function validDue(due: string | undefined): string | undefined {
    if (!due || !/^\d{4}-\d{2}-\d{2}$/.test(due)) return undefined;
    const d = new Date(`${due}T00:00:00Z`);
    return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== due ? undefined : due;
}

const HALF_YEAR_MS = 183 * 86_400_000;
/**
 * The due day of something said on `meeting`. A model now and then writes the right day with a wrong year ("2020-12-19" in December 2026).
 * A day more than half a year before the meeting is no due day: it gets the year in which it falls within half a year after the meeting,
 * or, when there is none, it is not used. A day shortly before the meeting may have been meant (something that is late), and a later
 * year too, so both stay.
 */
export function dueFor(due: string | undefined, meeting: string | undefined): string | undefined {
    const day = validDue(due);
    const met = validDue(meeting);
    if (!day || !met) return day;
    const from = Date.parse(met);
    if (Date.parse(day) >= from - HALF_YEAR_MS) return day;
    const year = Number(met.slice(0, 4));
    return [year, year + 1].map((y) => validDue(`${y}${day.slice(4)}`)).find((d) => d !== undefined && d >= met && Date.parse(d) <= from + HALF_YEAR_MS);
}

/** A diarization label is not a person: "Speaker 2" is as good as no owner, and the reviewer can claim the line. */
const UNASSIGNED = /^(?:|tbc|tbd|n\/a|none|unassigned|no owner yet|unknown|(?:speaker|participant|guest|voice)\s*\d+)$/i;
/** The heading of nobody's actions in a `levels` note; every other layout says "Unassigned" */
export const NO_OWNER = 'No owner yet';
/** Under the heading of a person who was not at the meeting */
export const AWAY_LINE = '*Was not at the meeting: tell them.*';

/** A name the speaker step gave a diarization label keeps the label in brackets: "Rowan (Speaker 6)". */
const NAMED_LABEL = /\s*\((?:speaker|participant|guest|voice)\s*\d+\)$/i;

/**
 * The heading an owner is filed under: the person's own names collapse to the first one, TBC and empty to Unassigned, and a named
 * speaker label ("Rowan (Speaker 6)") files under the name. `nobody`: what the layout calls nobody ({@link NO_OWNER}).
 */
export function ownerHeading(owner: string, myNames: readonly string[], nobody = 'Unassigned'): string {
    const clean = ownerName(owner);
    if (UNASSIGNED.test(clean)) return nobody;
    return isMyName(owner, myNames) ? myNames[0].trim() : clean;
}

const ownerName = (owner: string): string => plainLine(owner).replace(/^#+/, '').trim().replace(NAMED_LABEL, '').trim();

/** No person: nobody, TBC, or a voice without a name */
export const isNobody = (owner: string): boolean => UNASSIGNED.test(ownerName(owner));

/** One of the person's own names, or the first name of one */
export function isMyName(owner: string, myNames: readonly string[]): boolean {
    const name = ownerName(owner).toLowerCase();
    return !UNASSIGNED.test(name) && myNames.some((mine) => {
        const m = mine.trim().toLowerCase();
        return m !== '' && (name === m || name.split(/\s+/)[0] === m.split(/\s+/)[0]);
    });
}

/** The action's own words say when ("in January", "next week", "in Q3"): no day can be set, and asking for one reads as if nothing was said */
const PART_OF_TIME = /\b(?:(?:first|second|third|fourth|last) (?:week|half)|(?:start|beginning|middle|end) of|early|mid|late)[ -](?:of )?(?:January|February|March|April|May|June|July|August|September|October|November|December|next (?:week|month|quarter|year)|the year)\b/i;
const saysWhen = (text: string): boolean => looseTimeOf(text).includes(' ') || PART_OF_TIME.test(text) || /\b(?:(?:in|by|before|during) Q[1-4]|beginning of \d{4})\b/i.test(text);

export function actionLine(a: MeetingAction, id: string, layout: Layout = 'classic'): string {
    const day = validDue(a.due);
    // Only a working meeting asks for a date: an information meeting tracks no gaps
    const due = day ?? (layout === 'levels' && !a.dueSaid && a.awaited && !saysWhen(a.text) ? 'needed' : undefined);
    const at = a.at && /^(?:\d+:)?\d{1,2}:\d{2}$/.test(a.at) ? a.at : undefined;
    const text = plainLine(a.text);
    return `- [ ] ${isLevels(layout) ? `**${text}**` : text}${due ? ` [due:: ${due}]` : ''}${at ? ` [at:: ${at}]` : ''} ^aio-${id}`;
}

/** The lines the app writes under an action line: its Why, in the layouts in levels */
export const underLines = (a: MeetingAction, layout: Layout): string[] => (isLevels(layout) && a.why && plainLine(a.why) !== '' ? [`  - Why: ${plainLine(a.why)}`] : []);

function idsFor(count: number, taken: Set<string>, newId: () => string): string[] {
    const out: string[] = [];
    while (out.length < count) {
        const id = newId();
        if (!/^[a-z0-9]{6}$/.test(id) || taken.has(id)) continue;
        taken.add(id);
        out.push(id);
    }
    return out;
}

/** The actions that get a line: those with text. */
export const writtenActions = (actions: readonly MeetingAction[]): MeetingAction[] => actions.filter((a) => plainLine(a.text) !== '');
/** Block ids for the lines of a note that is about to be written. */
export const drawActionIds = (count: number): string[] => idsFor(count, new Set(), randomId);

/** `heading`: the layout's actions heading; the classic one when absent. */
export function renderActions(actions: readonly MeetingAction[], opts: RenderOptions & { grouped: boolean; lean?: boolean; heading?: string; layout?: Layout }, taken: Set<string> = new Set()): string {
    const layout = opts.layout ?? 'classic';
    const nobody = layout !== undefined && isLevels(layout) ? NO_OWNER : 'Unassigned';
    const heading = opts.heading ?? ACTIONS_HEADING;
    const newId = opts.newId ?? randomId;
    const clean = writtenActions(actions);
    const ids = opts.actionIds?.length === clean.length ? opts.actionIds : idsFor(actions.length, taken, newId);
    if (clean.length === 0) return opts.lean ? `${heading}\n\n${NO_ACTIONS}\n` : `${heading}\n\n${ACTIONS_GUIDANCE}\n`;
    const out: string[] = opts.lean ? [heading, ''] : [heading, '', ACTIONS_GUIDANCE, ''];
    if (!opts.grouped) {
        clean.forEach((a, i) => out.push(actionLine(a, ids[i], layout), ...underLines(a, layout)));
        return `${out.join('\n')}\n`;
    }
    const order: string[] = [];
    const byOwner = new Map<string, string[]>();
    const mine = opts.myNames[0]?.trim() ?? '';
    clean.forEach((a, i) => {
        const h = ownerHeading(a.owner, opts.myNames, nobody);
        if (!byOwner.has(h)) { byOwner.set(h, []); order.push(h); }
        byOwner.get(h)!.push(actionLine(a, ids[i], layout), ...underLines(a, layout));
    });
    // Own first. Nobody's last; in a `levels` note right after one's own, because somebody has to take them
    const rank = (h: string): number => (h === mine && mine !== '' ? 0 : h !== nobody ? 2 : layout === 'levels' ? 1 : 3);
    const sorted = [...order].sort((a, b) => rank(a) - rank(b));
    const away = new Set(isLevels(layout) ? clean.filter((a) => a.away).map((a) => ownerHeading(a.owner, opts.myNames, nobody)) : []);
    for (const h of sorted) out.push(`### ${h}`, ...(away.has(h) ? [AWAY_LINE] : []), ...byOwner.get(h)!, '');
    return `${out.join('\n').replace(/\n+$/, '')}\n`;
}

const callout = (type: string, title: string, lines: readonly string[]): string => `> [!${type}] ${title}\n${lines.map((l) => `> ${l}`).join('\n')}\n`;

/** The glance block, rendered by the stored content's own version (a classic glance renders exactly as before sections existed). */
export function renderGlance(g: Glance | GlanceV2, writeId: string, lean = false, outline: readonly string[] = []): string {
    return 'schemaVersion' in g && g.schemaVersion === 2 ? renderSectionsGlance(g, writeId, lean, outline) : renderClassicGlance(g as Glance, writeId, outline);
}

/** The classic glance. Frozen: its bytes are pinned by tests, so notes and stored content from before sections never change. */
export function renderClassicGlance(g: Glance, writeId: string, outline: readonly string[] = []): string {
    const parts: string[] = [];
    if (g.purpose) parts.push(callout('aio-purpose', 'Purpose', [plainLine(g.purpose)]));
    if (g.coreIssue) parts.push(callout('aio-issue', 'Core issue', [plainLine(g.coreIssue)]));
    if (g.keyFacts.length > 0) parts.push(callout('aio-facts', 'Key facts', g.keyFacts.map((f) => `- ${plainLine(f.text)} (${f.at})`)));
    if (g.options.length > 0) parts.push(callout('aio-options', 'Options', g.options.map((o) => `- ${plainLine(o)}`)));
    if (g.nextSteps.length > 0) parts.push(callout('aio-next', 'Next steps', g.nextSteps.map((s) => `- ${plainLine(s)}`)));
    // The agenda and shape lines, when there are any, open the glance; without them the bytes are as they always were.
    const lead = outline.map(plainOutline).filter((l) => l !== '').map((l) => `${l}\n\n`).join('');
    return `${glanceOpenLine(writeId)}\n## At a glance\n\n${lead}${parts.join('\n')}${GLANCE_CLOSE}\n`;
}

/** An outline line is made by code from checked items; a line break or a block marker in it would end the glance block. */
const plainOutline = (l: string): string => l.replace(/[\r\n]+/g, ' ').replace(/<!--|-->/g, '');

const titled = (heading: string, tag: string | undefined): string => (tag ? `${heading} · ${tag}` : heading);
const figureLine = (f: Figure): string => (f.value !== undefined
    ? `- **${f.value}** · ${f.label} (${f.at})`
    : `- ${f.from} → **${f.to}** · ${f.label} (${f.at})`);

/** In a lean note an item brings its own time: where each text ends with one, the section's time is not added. */
const TIMED = /\((?:\d+:)?\d{1,2}:\d{2}\)$/;

/** One section as a callout. Every string was made safe and grounded by the parser and re-checked by the stored validator. */
function renderSection(s: GlanceSection, lean: boolean): string {
    const timed = (...texts: string[]): boolean => lean && texts.every((t) => TIMED.test(t));
    const at = (text: string): string => (timed(text) ? text : `${text} (${s.at})`);
    switch (s.kind) {
        case 'quote': return callout('aio-quote', 'In their words', [`"${s.text}"`, `— ${s.speaker ? `${s.speaker} ` : ''}(${s.at})`]);
        case 'decision': return callout('aio-decision', titled(s.heading, s.tag), [...s.points.map((p) => `- ${p}`), ...(timed(...s.points) ? [] : ['', `(${s.at})`])]);
        case 'risk': return callout('aio-risk', titled(s.heading, s.tag), [at(s.text)]);
        case 'context': return callout('aio-context', titled(s.heading, s.tag), [at(s.text)]);
        case 'figures': return callout('aio-figures', titled(s.heading, s.tag), s.figures.map(figureLine));
        case 'sequence': return callout('aio-sequence', titled(s.heading, s.tag), [...s.steps.map((t, i) => `${i + 1}. **${t.title}**${t.detail ? ` — ${t.detail}` : ''}`), '', `(${s.at})`]);
        case 'options': {
            const cards = s.options.map((o) => [`> [!aio-option] ${o.name}`, ...o.pros.map((x) => `> - Pro: ${x}`), ...o.cons.map((x) => `> - Con: ${x}`)].join('\n'));
            return callout('aio-options', titled(s.heading, s.tag), [...cards.join('\n\n').split('\n'), '', `(${s.at})`]);
        }
    }
}

/** The sections glance: the subtitle, then the sections in the fixed kind order (the stored order already is; sorted again here). */
export function renderSectionsGlance(g: GlanceV2, writeId: string, lean = false, outline: readonly string[] = []): string {
    const rank = (s: GlanceSection): number => SECTION_ORDER.indexOf(s.kind);
    const sections = g.sections.map((s, i) => ({ s, i })).sort((a, b) => rank(a.s) - rank(b.s) || a.i - b.i).map((x) => renderSection(x.s, lean));
    const lead = [g.subtitle, ...outline.map(plainOutline)].filter((x): x is string => !!x).map((x) => `${x}\n\n`).join('');
    return `${glanceOpenLine(writeId)}\n## At a glance\n\n${lead}${sections.join('\n')}${GLANCE_CLOSE}\n`;
}

/** The minutes without the title they open with, when it is one of `titles`: the note has its own. Any other opening heading stays. */
export function withoutMinutesTitle(markdown: string, titles: readonly (string | undefined)[]): string {
    const m = /^\s*# ([^\r\n]+)(?:\r?\n)*/.exec(markdown);
    return m && titles.some((t) => t?.trim() === m[1].trim()) ? markdown.slice(m[0].length) : markdown;
}

const TBC_ONLY = /^(?:[\s()–-]|TBC)+$/;

/** A line of the minutes' header block without the fields nobody filled in (`**Chair:** TBC`); null when nothing is left of it. */
function filledFields(line: string): string | null {
    if (!/^\*\*[^*]+:\*\*/.test(line) || !/\bTBC\b/.test(line)) return line;
    const kept = line.split(' | ').filter((f) => !TBC_ONLY.test(f.replace(/^\*\*[^*]+:\*\*/, '')));
    return kept.length > 0 ? kept.join(' | ') : null;
}

/** A list line without the checkbox it opens with: only the app's own actions are tasks, also when a row's own words start with "[x]" */
export const withoutCheckbox = (line: string): string => line.replace(/^(\s*(?:[-*+]|\d+[.)])\s+)\[[ xX]?\]\s*/, '$1');

/**
 * Headings of the minutes markdown demoted to level 3 or below, every checkbox made a plain bullet, and the header fields nobody filled
 * in left out.
 */
export function defuseMinutes(markdown: string): string {
    const out: string[] = [];
    let skip = false;
    let header = true;
    for (const line of markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').split(/\r?\n/)) {
        const h = /^(#{1,6})\s+(.*)$/.exec(line);
        if (h) header = false;
        const raw = header ? filledFields(line) : line;
        if (raw === null) continue;
        if (h) {
            // The minutes' own action list is dropped: the Actions section above is the one the person works from.
            skip = /^(?:action items?|actions?|next actions?)\b/i.test(h[2].trim());
            if (skip) continue;
            out.push(`${'#'.repeat(Math.max(3, h[1].length))} ${h[2]}`);
            continue;
        }
        if (skip) continue;
        out.push(withoutCheckbox(raw).replace(/<!--|-->/g, ''));
    }
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** A meeting note body, by the stored content's own layout. */
export function renderMeetingBody(c: MeetingContent, opts: RenderOptions): string {
    if (c.layout === 'brief') return renderBriefBody(c, opts);
    if (c.layout !== undefined) return renderLevelsBody(c, opts);
    const actions = renderActions(c.actions, { ...opts, grouped: true, lean: c.lean === true, ...(opts.actionsHeading !== undefined ? { heading: opts.actionsHeading } : {}) });
    const minutes = `${MINUTES_OPEN}\n## Detailed minutes\n\n${defuseMinutes(c.minutes)}\n${MINUTES_CLOSE}\n`;
    return `${renderGlance(c.glance, opts.writeId, c.lean === true, c.outline ?? [])}\n${actions}\n${minutes}`;
}

export function renderVoiceBody(c: VoiceContent, opts: RenderOptions): string {
    const ideas = c.ideas.length > 0 ? `## Ideas and points\n\n${c.ideas.map((i) => `- ${plainLine(i)}`).join('\n')}\n` : '';
    const head = `${VOICE_OPEN} write=${opts.writeId} -->\n## Summary\n\n${plainLine(c.summary)}\n\n${ideas}${VOICE_CLOSE}\n`;
    return `${head}\n${renderActions(c.actions, { ...opts, grouped: false })}`;
}

/**
 * The rendered sections and one transcript link line when the transcript is known (outside the owned blocks, so Regenerate keeps it):
 * above them, or below them in the layouts in levels, which end with it.
 */
export const renderNoteBody = (c: NoteContent, opts: RenderOptions): string => {
    const link = transcriptLinkLine(opts.transcriptPath);
    const body = c.kind === 'meeting' ? renderMeetingBody(c, opts) : renderVoiceBody(c, opts);
    if (link === '') return body;
    return c.kind === 'meeting' && c.layout !== undefined && isLevels(c.layout) ? `${body}\n${link}\n` : `${link}\n\n${body}`;
};

export interface LintProblem { code: 'checkbox-in-minutes' | 'action-id' | 'action-in-callout' | 'actions-position' | 'marker'; line: number }

/** A render the writer must refuse: it would put an action somewhere the review does not read, or two actions under one id. `heading`: the actions heading of the layout written. */
export function lintMeetingNote(md: string, heading: string = ACTIONS_HEADING): LintProblem[] {
    const lines = md.split(/\r?\n/);
    const problems: LintProblem[] = [];
    const ids = new Set<string>();
    let inMinutes = false;
    let inActions = false;
    let actionsSeen = 0;
    let minutesStart = -1;
    lines.forEach((l, i) => {
        if (l.startsWith(MINUTES_OPEN)) { inMinutes = true; minutesStart = i; }
        if (l.startsWith(MINUTES_CLOSE)) inMinutes = false;
        if (l.trim() === heading) { actionsSeen++; inActions = true; if (minutesStart >= 0 && i > minutesStart) problems.push({ code: 'actions-position', line: i + 1 }); }
        else if (/^##\s/.test(l) || l.startsWith('<!--')) inActions = inActions && /^###/.test(l);
        const box = /^\s*(?:[-*+]|\d+[.)])\s+\[[ xX]?\]/.test(l);
        if (box && inMinutes) problems.push({ code: 'checkbox-in-minutes', line: i + 1 });
        if (/^>\s*(?:[-*+]|\d+[.)])\s+\[[ xX]?\]/.test(l)) problems.push({ code: 'action-in-callout', line: i + 1 });
        if (box && inActions) {
            const id = /\^aio-([a-z0-9]{6})\s*$/.exec(l)?.[1];
            if (!id || ids.has(id)) problems.push({ code: 'action-id', line: i + 1 });
            else ids.add(id);
        }
    });
    if (actionsSeen > 1) problems.push({ code: 'actions-position', line: 0 });
    return problems;
}

/**
 * Add the meeting keys to a note's frontmatter (keeping everything already there); creates the block when there is none. Never the layout
 * property: that is set or removed only by {@link withLayoutKey}, which reads the frontmatter as YAML.
 */
export function withMeetingFrontmatter(text: string, adds: Record<string, string>, cssClass: string): string {
    const m = /^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/.exec(text);
    const lines = m ? m[1].split(/\r?\n/) : [];
    for (const [k, v] of Object.entries(adds)) {
        const at = lines.findIndex((l) => l.startsWith(`${k}:`));
        if (at >= 0) lines[at] = `${k}: ${v}`; else lines.push(`${k}: ${v}`);
    }
    if (!lines.some((l) => /^cssclasses:/.test(l))) lines.push('cssclasses:', `  - ${cssClass}`);
    const block = `---\n${lines.join('\n')}\n---\n`;
    return m ? block + text.slice(m[0].length) : `${block}\n${text}`;
}

/**
 * The note with its opening frontmatter naming `layout`: `aio-layout: <layout>` set (added as the last property), or the property removed
 * for the classic layout. The whole property goes, its value's continuation lines included (a folded, literal or nested value), and every
 * other property and the body stay byte for byte. The result is checked by reading both frontmatters as YAML: null, and nothing is
 * written, when the frontmatter does not read, when the property is not a top-level key, or when any other property would read differently.
 */
export function withLayoutKey(text: string, layout: Layout): string | null {
    const m = /^---(\r?\n)(?:([\s\S]*?)\r?\n)?---(?:\r?\n|$)/.exec(text);
    if (!m) return null;
    const eol = m[1];
    const fm = m[2] ?? '';
    const before = readMapping(fm);
    if (before === null) return null;
    const props = fm === '' ? [] : fm.split(/\r?\n/);
    const key = /^(["']?)aio-layout\1[ \t]*:/;
    const kept: string[] = [];
    // One pass: a key line and its value's lines (every following indented line, and the blank lines between them) are skipped;
    // blank lines after the value's last indented line stay
    for (let i = 0; i < props.length; i++) {
        if (!key.test(props[i])) { kept.push(props[i]); continue; }
        let end = i;
        for (let j = i + 1; j < props.length; j++) {
            if (/^[ \t]/.test(props[j]) && props[j].trim() !== '') end = j;
            else if (props[j].trim() !== '') break;
        }
        i = end;
    }
    const next = hasStoredBrief(layout) ? [...kept, `${LAYOUT_KEY}: ${layout}`] : kept;
    const out = `---${eol}${next.length > 0 ? `${next.join(eol)}${eol}` : ''}---${text.slice(m[0].length - (m[0].endsWith('\n') ? (m[0].endsWith('\r\n') ? 2 : 1) : 0))}`;
    const after = readMapping(next.join('\n'));
    if (after === null) return null;
    const { [LAYOUT_KEY]: was, ...others } = before;
    const { [LAYOUT_KEY]: now, ...rest } = after;
    void was;
    // A frontmatter whose aliases make a value refer to itself cannot be compared: it is refused, never thrown on
    const same = ((): boolean | null => { try { return JSON.stringify(others) === JSON.stringify(rest); } catch { return null; } })();
    if (same !== true) return null;
    if (now !== (hasStoredBrief(layout) ? layout : undefined)) return null;
    return out;
}

/** The frontmatter as a mapping (empty: none), or null when it does not read as one */
function readMapping(fm: string): Record<string, unknown> | null {
    try {
        const v: unknown = yaml.load(fm);
        if (v === null || v === undefined) return {};
        return typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
    } catch {
        return null;
    }
}
