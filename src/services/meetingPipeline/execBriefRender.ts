/**
 * The brief layout, rendered from the stored brief alone, and its self-check before a write. Pure.
 *
 * Every section is a plain `##` heading with `-` bullets, in the fixed order, and only with content (the Bottom line always has some).
 * No callout, no tag, no time at the top: Detailed minutes keep the times. "Your move" is made at the write from the action lines as
 * they will stand (`finalizeBrief` in `execBriefFinish.ts`), never stored. This module loads only types and the note format, which
 * imports it.
 */
import { BOTTOM_OWN_MAX, BRIEF_HEADING, DEFAULT_EMPHASIS, YOUR_MOVE_PREFIX, type ExecBriefV1, type Line, type SectionId, type StoredLayout } from './execBriefShape';
import {
    GLANCE_CLOSE, MINUTES_CLOSE, MINUTES_OPEN, fencedLines, glanceOpenLine, renderActions, sectionEnd, withoutCheckbox,
    type MeetingAction, type RenderOptions,
} from './meetingNoteFormat';

/** The content of a brief meeting note, as stored */
export interface BriefContent { kind: 'meeting'; layout: StoredLayout; brief: ExecBriefV1; actions: MeetingAction[] }

/** The sections of the glance block; the rest stand in the minutes block, after the actions. */
const TOP: ReadonlySet<SectionId> = new Set(['bottom', 'decided', 'open']);

/** One line of a brief section as the note shows it: its label, its words and, in the detail, its time. The one rendering of a line. */
export const bullet = (l: Line, timed: boolean): string => `- ${l.label ? `${l.label}:${l.text === '' ? '' : ' '}` : ''}${l.text}${timed && l.at ? ` (${l.at})` : ''}`;
export const withUnder = (l: Line, timed: boolean): string[] => [bullet(l, timed), ...(l.under ?? []).map((u) => `  ${bullet(u, false)}`)];
/** A figure of Worth knowing: its value in bold, or the new value of a change */
export const figure = (l: Line): string => {
    const at = l.text.lastIndexOf(' → ');
    return at < 0 ? `- ${l.label}: **${l.text}**` : `- ${l.label}: ${l.text.slice(0, at)} → **${l.text.slice(at + 3)}**`;
};

/** The subheadings of Detailed minutes, as the note shows them under `###` */
export const DETAIL_SUBHEADING = { byPoint: 'Agenda by point', alsoDiscussed: 'Also discussed', small: 'Smaller follow-ups', dropped: 'Dropped' } as const;

/** A later note about an action, which it names */
const aboutAction = (a: ExecBriefV1['aboutActions'][number]): string => `- ${a.later.label}, on "${a.action}": ${a.later.text}`;

/** "Agenda: 10 of 12 covered · Still to cover: X, Y", or "Agenda: all 12 covered" */
export function agendaSummary(a: NonNullable<ExecBriefV1['agenda']>): string {
    return a.covered === a.total ? `Agenda: all ${a.total} covered` : `Agenda: ${a.covered} of ${a.total} covered · Still to cover: ${a.none.join(', ')}`;
}

function sectionBody(id: SectionId, b: ExecBriefV1): string[] {
    switch (id) {
        case 'bottom': return b.bottom.map((x) => `- ${x.text}`);
        case 'decided': return b.sections.decided.flatMap((l) => withUnder(l, false));
        case 'open': return b.sections.open.flatMap((l) => withUnder(l, false));
        case 'worth': return b.sections.worth.flatMap((l) => (l.id === undefined ? [figure(l)] : withUnder(l, false)));
        case 'agenda': return b.agenda ? [agendaSummary(b.agenda)] : [];
        case 'added': return [
            ...b.sections.added.map((l) => bullet(l, false)),
            ...b.aboutActions.map(aboutAction),
        ];
        case 'detail': {
            const d = b.detail;
            const sub = (heading: string, ls: readonly Line[]): string => (ls.length === 0 ? '' : [`### ${heading}`, ...ls.flatMap((l) => withUnder(l, true))].join('\n'));
            // No "How it went" line: the shape a brief stored before is never shown (it came and went between remakes of one recording)
            return [
                ...d.header,
                sub(DETAIL_SUBHEADING.byPoint, d.byPoint), sub(DETAIL_SUBHEADING.alsoDiscussed, d.alsoDiscussed), sub(DETAIL_SUBHEADING.small, d.small), sub(DETAIL_SUBHEADING.dropped, d.dropped),
                d.checks.trim(),
            ].filter((x) => x !== '').join('\n\n').split('\n').filter((l, i, all) => all.length > 1 || l !== '');
        }
        case 'next': return [];
    }
}

const section = (id: SectionId, b: ExecBriefV1): string => {
    const body = sectionBody(id, b).map(withoutCheckbox);
    return body.length === 0 ? '' : `${BRIEF_HEADING[id]}\n\n${body.join('\n')}\n`;
};

/** The note body of a brief meeting: the glance block (Bottom line, Decided, Still open), Next steps, then the minutes block. */
export function renderBriefBody(c: BriefContent, opts: RenderOptions & { actionsHeading?: string }): string {
    const order = DEFAULT_EMPHASIS.order;
    const top = order.filter((id) => TOP.has(id)).map((id) => section(id, c.brief)).filter((s) => s !== '');
    const rest = order.filter((id) => !TOP.has(id) && id !== 'next').map((id) => section(id, c.brief)).filter((s) => s !== '');
    const actions = renderActions(c.actions, { ...opts, grouped: true, lean: true, heading: opts.actionsHeading ?? BRIEF_HEADING.next });
    const glance = `${glanceOpenLine(opts.writeId, 'brief')}\n${top.join('\n')}${GLANCE_CLOSE}\n`;
    const minutes = `${MINUTES_OPEN}\n${rest.join('\n')}${MINUTES_CLOSE}\n`;
    return `${glance}\n${actions}\n${minutes}`;
}

// ---- the self-check ---------------------------------------------------------------------------------------------------------

export interface BriefProblem { code: 'empty-section' | 'bottom-bullets' | 'missing-bottom' | 'heading' | 'order' | 'time-at-top' | 'callout' | 'tag'; line: number }

const TOP_TIMELESS: ReadonlySet<SectionId> = new Set(['bottom', 'decided', 'open', 'worth', 'added']);
/** The moment in the recording as the render puts it behind a line */
export const MOMENT = / \((?:\d+:)?\d{1,2}:\d{2}\)$/;

/**
 * Whether a top line is one of the brief's own lines with a moment put behind it. Judged against the brief, never by the look of the
 * line: a time in the words of a row ("Lunch moves to noon (12:30)") is what was said, and the line without it is no line of the brief.
 * The lines are made here without a moment, not taken from `sectionBody`: that is what is being checked.
 */
function momentAdded(brief: ExecBriefV1): (line: string) => boolean {
    const { decided, open, worth, added } = brief.sections;
    const bare = (l: Line): Line => ({ ...l, at: undefined, ...(l.under ? { under: l.under.map(bare) } : {}) });
    const own = new Set([
        ...brief.bottom.map((b) => `- ${b.text}`), ...brief.aboutActions.map(aboutAction),
        ...[...decided, ...open, ...worth, ...added].flatMap((l) => withUnder(bare(l), false)),
        ...worth.filter((l) => l.id === undefined).map(figure),
    ].map((l) => withoutCheckbox(l).trim()));
    return (line) => !own.has(line.trim()) && MOMENT.test(line) && own.has(line.trim().replace(MOMENT, ''));
}

/**
 * A rendered brief note the writer must refuse: a heading outside the vocabulary or out of order, a section with nothing under it, a
 * Bottom line missing, given twice, or of no or more than three bullets, a moment of the recording at the top (only with the `brief` it
 * was rendered from), a callout, or a tag behind a heading.
 *
 * Every check is about what the render made, never about what was said: a finding here stops the note for good, so the words of the
 * meeting or the person must never be able to cause one.
 */
export function lintBrief(md: string, brief?: ExecBriefV1): BriefProblem[] {
    const problems: BriefProblem[] = [];
    const timed = brief ? momentAdded(brief) : () => false;
    const lines = md.split(/\r?\n/);
    const fenced = fencedLines(lines);
    const byHeading = new Map(Object.entries(BRIEF_HEADING).map(([id, h]) => [h, id as SectionId]));
    let current: { id: SectionId; line: number; until: number; content: number; body: string[] } | null = null;
    let rank = -1;
    let bottoms = 0;
    const end = (): void => {
        if (!current) return;
        if (current.content === 0) problems.push({ code: 'empty-section', line: current.line });
        // A sanity check of the render: at most two bullets of its own, and the one "Your move" the write makes (it renders the whole
        // section). A bullet of its own may open with those words too, so it counts as a bullet like any other.
        if (current.id === 'bottom') {
            const bullets = current.body.filter((l) => l.startsWith('- '));
            const own = bullets.filter((l) => !l.startsWith(YOUR_MOVE_PREFIX)).length;
            if (bullets.length < 1 || own > BOTTOM_OWN_MAX || bullets.length > BOTTOM_OWN_MAX + 1) problems.push({ code: 'bottom-bullets', line: current.line });
        }
        current = null;
    };
    lines.forEach((l, i) => {
        if (fenced[i]) return;
        if (/^>/.test(l)) problems.push({ code: 'callout', line: i + 1 });
        const h2 = /^## /.test(l);
        if (current && i >= current.until) end();
        if (h2) {
            if (l.includes(' · ')) problems.push({ code: 'tag', line: i + 1 });
            const id = byHeading.get(l.trim());
            if (id === undefined) { problems.push({ code: 'heading', line: i + 1 }); return; }
            const r = DEFAULT_EMPHASIS.order.indexOf(id);
            if (r <= rank) problems.push({ code: 'order', line: i + 1 });
            rank = r;
            if (id === 'bottom') bottoms++;
            current = { id, line: i + 1, until: sectionEnd(lines, fenced, i + 1), content: 0, body: [] };
            return;
        }
        if (!current || l.trim() === '' || l.startsWith('<!--')) return;
        current.content++;
        current.body.push(l);
        if (TOP_TIMELESS.has(current.id) && timed(l)) problems.push({ code: 'time-at-top', line: i + 1 });
    });
    end();
    // The one section a brief always has: a missing Bottom line (an empty stored one renders none) is refused, not passed
    if (bottoms !== 1) problems.push({ code: 'missing-bottom', line: 1 });
    return problems;
}
