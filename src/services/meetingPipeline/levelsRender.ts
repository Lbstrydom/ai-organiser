/**
 * The two layouts in levels, rendered from the stored brief alone, and their self-check before a write. Pure.
 *
 * A working meeting (`levels`): In short, Decided and Still open in the glance block; Actions; then folded Topics and what was added since,
 * in the minutes block. An information meeting (`info`) keeps its topics and its questions in the glance block, because the actions section
 * stands between the two blocks and "Asked of you" comes last; that section is left out when nothing was asked. The code's line in In short
 * is made at the write (`finalizeBrief`), never stored.
 */
import { LEVELS_BOUNDS, LEVELS_HEADING, type Change, type ExecBriefV1, type LevelsV1, type StoredLayout, type TopicEnd } from './execBriefShape';
import { agendaSummary, bullet, withUnder } from './execBriefRender';
import {
    GLANCE_CLOSE, MINUTES_CLOSE, MINUTES_OPEN, fencedLines, glanceOpenLine, renderActions, sectionEnd, withoutCheckbox, writtenActions,
    type MeetingAction, type RenderOptions,
} from './meetingNoteFormat';
import { ACTIONS_HEADING, ASKED_HEADING } from './noteHeadings';

export interface LevelsContent { layout: StoredLayout; brief: ExecBriefV1; actions: MeetingAction[] }

/** The headings of each layout, in the order they stand */
export const LEVELS_ORDER: Readonly<Record<LevelsV1['kind'], readonly string[]>> = {
    levels: [LEVELS_HEADING.inShort, LEVELS_HEADING.decided, LEVELS_HEADING.open, ACTIONS_HEADING, LEVELS_HEADING.topics, LEVELS_HEADING.added],
    info: [LEVELS_HEADING.inShort, LEVELS_HEADING.changes, LEVELS_HEADING.meaning, LEVELS_HEADING.topics, LEVELS_HEADING.questions, LEVELS_HEADING.terms, ASKED_HEADING, LEVELS_HEADING.added],
};

const section = (heading: string, lines: readonly string[]): string => (lines.length === 0 ? '' : `${heading}\n\n${lines.map(withoutCheckbox).join('\n')}\n`);
const behind = (text: string, at: string | undefined): string => (at ? `${text} (${at})` : text);

/** A folded callout: a title and its lines */
const folded = (title: string, lines: readonly string[]): string => [`> [!note]- ${title}`, ...lines.map((l) => `> ${withoutCheckbox(l)}`.trimEnd())].join('\n');

/** The one last callout: every row nothing else shows, the outcome of agenda points, who was there, the documents and "Check these" */
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** "10 December 2026": the year too, for a page read months later */
const longDay = (day: string): string => `${Number(day.slice(8))} ${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;
const WHO = /^\*\*(?:Attendees|Apologies):\*\*/;
/** The day and the people, one line at the top. Only for a brief that carries the day */
function headLine(brief: ExecBriefV1, levels: LevelsV1): string {
    if (levels.day === undefined) return '';
    const parts = [levels.day ? longDay(levels.day) : '', ...brief.detail.header.filter((l) => WHO.test(l))].filter((x) => x !== '');
    return parts.length === 0 ? '' : `${parts.join(' · ')}\n`;
}

function alsoSaid(brief: ExecBriefV1, levels: LevelsV1): string {
    const d = brief.detail;
    const header = levels.day === undefined ? d.header : d.header.filter((l) => !WHO.test(l));
    const agenda = brief.agenda ? [agendaSummary(brief.agenda), ...d.byPoint.map((l) => bullet(l, true))] : [];
    const blocks = [levels.also.flatMap((l) => withUnder(l, true)), agenda, header, d.checks.trim() === '' ? [] : d.checks.trim().split(/\r?\n/)].filter((b) => b.length > 0);
    return blocks.length === 0 ? '' : folded('Also said', blocks.flatMap((b, i) => (i === 0 ? b : ['', ...b])));
}

const ENDED: Readonly<Record<TopicEnd['state'], string>> = { decided: 'Decided', open: 'Still open', info: 'For information', none: 'No outcome stated' };
const ended = (e: TopicEnd): string => (e.text ? `**${ENDED[e.state]}:** ${e.text}` : `**${ENDED[e.state]}.**`);

function topics(brief: ExecBriefV1, levels: LevelsV1): string {
    const each = levels.topics.map((t) => folded(behind(t.title, t.at), [...(t.end && (t.end.state !== 'none' || t.end.text) ? [ended(t.end)] : []), ...t.bullets.map((b) => `- ${b.lead ? `**${b.lead}:** ` : ''}${b.text}`)]));
    const callouts = [...each, alsoSaid(brief, levels)].filter((c) => c !== '');
    return callouts.length === 0 ? '' : `${LEVELS_HEADING.topics}\n\n${callouts.join('\n\n')}\n`;
}

const changeLine = (text: string, c: Change | undefined, at: string | undefined): string => {
    const said = [c?.from ? `from ${c.from}` : '', c?.who ? `affects ${c.who}` : ''].filter((x) => x !== '').join('; ');
    return `- ${behind(said === '' ? text : `${text} (${said})`, at)}`;
};
/** What is new: the decisions, each with what its change adds (the row's own words stay), then the changes that tell no decision */
function changes(brief: ExecBriefV1, levels: LevelsV1): string[] {
    const all = levels.changes ?? [];
    const decided = new Set(brief.sections.decided.map((l) => l.id));
    return [
        ...brief.sections.decided.flatMap((l) => [changeLine(l.text, all.find((c) => c.id === l.id), l.at), ...(l.under ?? []).map((u) => `  ${bullet(u, false)}`)]),
        ...all.filter((c) => !decided.has(c.id)).map((c) => changeLine(c.text, c, c.at)),
    ];
}

const UNANSWERED = 'Not answered';
const questions = (brief: ExecBriefV1, levels: LevelsV1): string[] => [
    ...(levels.questions ?? []).flatMap((q) => [`- ${behind(q.q, q.at)}`, `  - ${q.a ?? UNANSWERED}`]),
    ...brief.sections.open.flatMap((l) => [bullet(l, true), ...(l.under ?? []).map((u) => `  ${bullet(u, false)}`), `  - ${UNANSWERED}`]),
];

const meaning = (levels: LevelsV1): string[] => (levels.meaning ?? []).map((m) => `- ${behind(m.text, m.at)}`);
const terms = (levels: LevelsV1): string[] => (levels.terms ?? []).map((t) => `- **${t.term}:** ${behind(t.text, t.at)}`);

export function renderLevelsBody(c: LevelsContent, opts: RenderOptions & { actionsHeading?: string }): string {
    const { brief } = c;
    const levels: LevelsV1 = brief.levels ?? { kind: 'levels', topics: [], also: [] };
    const info = c.layout === 'info';
    const inShort = section(LEVELS_HEADING.inShort, brief.bottom.map((x) => `- ${x.text}`));
    const added = section(LEVELS_HEADING.added, [...brief.sections.added.map((l) => bullet(l, false)), ...brief.aboutActions.map((a) => `- ${a.later.label}, on "${a.action}": ${a.later.text}`)]);
    const head = headLine(brief, levels);
    const glance = (info
        ? [inShort, section(LEVELS_HEADING.changes, changes(brief, levels)), section(LEVELS_HEADING.meaning, meaning(levels)), topics(brief, levels),
            section(LEVELS_HEADING.questions, questions(brief, levels)), section(LEVELS_HEADING.terms, terms(levels))]
        : [inShort, section(LEVELS_HEADING.decided, brief.sections.decided.flatMap((l) => withUnder(l, true))), section(LEVELS_HEADING.open, brief.sections.open.flatMap((l) => withUnder(l, true)))]
    ).filter((s) => s !== '');
    const minutes = (info ? [added] : [topics(brief, levels), added]).filter((s) => s !== '');
    const actions = info && writtenActions(c.actions).length === 0 ? ''
        : `${renderActions(c.actions, { ...opts, grouped: true, lean: true, layout: c.layout, heading: opts.actionsHeading ?? (info ? ASKED_HEADING : ACTIONS_HEADING) })}\n`;
    return `${glanceOpenLine(opts.writeId, c.layout)}\n${[head, ...glance].filter((s) => s !== '').join('\n')}${GLANCE_CLOSE}\n\n${actions}${MINUTES_OPEN}\n${minutes.join('\n')}${MINUTES_CLOSE}\n`;
}

export interface LevelsProblem { code: 'empty-section' | 'in-short' | 'heading' | 'order' | 'callout'; line: number }

/** A rendered note in levels the writer must refuse. As `lintBrief`: every check is about what the render made, never about what was said. */
export function lintLevels(md: string, kind: LevelsV1['kind']): LevelsProblem[] {
    const order = LEVELS_ORDER[kind];
    const problems: LevelsProblem[] = [];
    const lines = md.split(/\r?\n/);
    const fenced = fencedLines(lines);
    let rank = -1;
    let heading = '';
    let inShort = 0;
    lines.forEach((l, i) => {
        if (fenced[i]) return;
        if (/^>/.test(l) && heading !== LEVELS_HEADING.topics) problems.push({ code: 'callout', line: i + 1 });
        if (l.startsWith('<!--')) heading = '';
        if (!/^## /.test(l)) return;
        heading = l.trim();
        const r = order.indexOf(heading);
        if (r < 0) { problems.push({ code: 'heading', line: i + 1 }); return; }
        if (r <= rank) problems.push({ code: 'order', line: i + 1 });
        rank = r;
        const body = lines.slice(i + 1, sectionEnd(lines, fenced, i + 1)).filter((x) => x.trim() !== '');
        if (body.length === 0) problems.push({ code: 'empty-section', line: i + 1 });
        if (heading === LEVELS_HEADING.inShort) {
            inShort++;
            const bullets = body.filter((x) => x.startsWith('- ')).length;
            if (bullets < 1 || bullets > LEVELS_BOUNDS.short + 1) problems.push({ code: 'in-short', line: i + 1 });
        }
    });
    if (inShort !== 1) problems.push({ code: 'in-short', line: 1 });
    return problems;
}
