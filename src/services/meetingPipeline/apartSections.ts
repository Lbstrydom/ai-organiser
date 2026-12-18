/**
 * What a whole reading set apart, as short lists below the minutes: plain lines without a checkbox or an id, so they are never tracked or
 * sent. Nothing found is left out of the note in silence. Pure; '' when there is nothing to list.
 */
import type { SettledMinutes, SetApart } from '../minutes/minutesEvidence';
import { ownerHeading, plainLine } from './meetingNoteFormat';
import { addedMark, notesAdded } from './leanMinutes';

// Under a heading of its own: text that follows the minutes' action list would be dropped with it.
const AGAIN = '### From the new reading\nThe actions above were not changed, so some may appear twice.';

/**
 * `again`: the note exists already and keeps its action lines, so nothing is said about actions it may not have. `appendix`: the minutes
 * above end with the open questions and what was put off (the detailed style), so they are not listed twice.
 */
export function apartSections(settled: SettledMinutes, o: { myNames: readonly string[]; again: boolean; appendix?: boolean; /** The minutes list these under what the meeting did */ functions?: boolean }): string {
    const { apart, json } = settled;
    const line = (text: string, owner?: string, at?: string): string => {
        const person = owner ? ownerHeading(owner, o.myNames) : 'Unassigned';
        return `- ${person === 'Unassigned' ? '' : `${person}: `}${plainLine(text)}${at ? ` (${at})` : ''}`;
    };
    const items = (list: readonly SetApart[], letter = ''): string[] => list.flatMap((x, i) => (plainLine(x.text) === '' ? [] : [
        letter === '' ? line(x.text, x.owner, x.at) : notes.item(`${letter}${i + 1}`, line(x.text, x.owner, x.at)),
    ]));
    // What the person's notes added about an idea stands under it, numbered as the minutes number them
    const notes = notesAdded(settled);
    const lists: Array<[string, string[]]> = o.functions ? [] : [
        ...(o.appendix ? [] : [['### Open questions', items(apart.open)], ['### Put off to later', items(apart.later)]] as Array<[string, string[]]>),
        ['### Smaller follow-ups', items(apart.small)],
        ['### Proposed, not agreed', items(apart.proposed, 'O')],
        ['### Dropped during the meeting', items(apart.dropped)],
        ['### For people not at the meeting', items(apart.told ?? [])],
    ];
    const parts = lists.filter(([, l]) => l.length > 0).map(([heading, l]) => [heading, ...l].join('\n'));
    if (o.again) return parts.length > 0 ? [AGAIN, ...parts].join('\n\n') : '';

    // An item whose words stand only in the person's notes says so here too, action or decision alike.
    const marked = (id: string, text: string): string => (settled.added && Object.prototype.hasOwnProperty.call(settled.added, id) ? `${text}${addedMark(settled.added[id])}` : text);
    const named = (ids: readonly string[]): string[] => {
        const asked = new Set(ids);
        return [
            ...json.actions.filter((a) => asked.has(a.id)).map((a) => marked(a.id, line(a.text, a.owner))),
            ...json.decisions.filter((d) => asked.has(d.id)).map((d) => marked(d.id, line(d.text))),
        ];
    };
    const unproven = named(settled.unproven);
    const unstated = named(settled.unstated);
    const checks: Array<[string, string[]]> = [
        ['The words behind these actions were not found in the transcript:', unproven],
        ['It is not clear whether these were agreed:', unstated],
        ['It is not clear who does these:', named(settled.ownerOpen)],
    ];
    const asked = checks.filter(([, l]) => l.length > 0).map(([why, l]) => [why, '', ...l].join('\n'));
    if (asked.length > 0) parts.push(`### Check these\n${asked.join('\n\n')}`);
    return parts.join('\n\n');
}
