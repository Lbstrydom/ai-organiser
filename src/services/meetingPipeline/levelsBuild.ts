/**
 * The stored brief of the layouts in levels, made by code alone from the checked reading: counts in In short, no why, no topics, and every
 * row that has no line of its own in "Also said". Pure.
 */
import { err, ok, type Result } from '../../core/result';
import { codeOnlyBrief, isStoredExecBrief, type BriefInput, type ExecBriefV1 } from './execBrief';
import type { LevelsV1, Line } from './execBriefShape';
import { ownerHeading, plainLine } from './meetingNoteFormat';
import { countOf } from '../../utils/smallHelpers';

const infoCounts = (news: number, open: number): string =>
    [news > 0 ? `${news} new or changing` : '', open > 0 ? countOf(open, 'question not answered', 'questions not answered') : ''].filter((x) => x !== '').join(' · ') || 'Nothing new or open';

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
        sections: { ...sections, open, worth: [] },
        detail: { ...detail, alsoDiscussed: [], small: [], dropped: [] },
        levels: { kind, topics: [], also },
    };
    return isStoredExecBrief(brief) ? ok(brief) : err('brief-invalid');
}
