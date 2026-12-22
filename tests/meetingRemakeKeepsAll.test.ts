/**
 * A remake of the same talk keeps the rest of the note as the reader knows it: Worth knowing, Also discussed and Smaller follow-ups as
 * written, a new reading only adding a matter the note does not say, and the Bottom line while Decided and Still open did not change. Each
 * case is a failure seen on a real remake (a fact reworded or silently dropped), rebuilt with an invented village-choir meeting.
 */
import { describe, expect, it } from 'vitest';
import { isExecBrief, type ExecBriefV1, type Row } from '../src/services/meetingPipeline/execBrief';
import { renderBriefBody } from '../src/services/meetingPipeline/execBriefRender';
import { keepShownLines, shownLinesOf, withoutTakenOutShown } from '../src/services/meetingPipeline/remakeKeep';
import { briefReply as reply, briefInput as input, builtBrief as brief, figure as fig } from './helpers/briefFixtures';

const note = (b: ExecBriefV1, writeId = 'w1'): string => `---\naio-layout: brief\n---\n${renderBriefBody({ kind: 'meeting', layout: 'brief', brief: b, actions: [] }, { writeId, myNames: ['Louis'] })}`;
/** The bullets of one section of a rendered note: `##` or `###` heading, up to the next heading or marker */
const section = (text: string, heading: string): string[] => {
    const lines = text.split('\n');
    const at = lines.indexOf(heading);
    if (at < 0) return [];
    const out: string[] = [];
    for (const l of lines.slice(at + 1)) {
        if (/^#{2,3} /.test(l) || l.startsWith('<!--')) break;
        if (l.startsWith('- ')) out.push(l);
    }
    return out;
};
const WORTH = '## Worth knowing';
const ALSO = '### Also discussed';
const SMALL = '### Smaller follow-ups';
const BOTTOM = '## Bottom line';

const CONCERT = 'The spring concert is held in the church hall.';
const TUNER = 'Who books the piano tuner before the concert?';
const SIGNOFF = 'The required sign-off from two section leads slows every programme change.';
const ALTOS = 'The alto section is split across two rehearsal nights, with separate attendance sheets.';
const LIBRARY = 'Greta believed the music library followed the old catalogue numbers.';
const TEA = 'The tea rota stays with the same three volunteers through spring.';
const INVOICE = 'Ask the treasurer for the hall invoice, including what is needed from the parish office and from the diocese.';

/** The first reading and the note it made */
const FIRST: Row[] = [
    { id: 'D1', kind: 'decision', text: CONCERT, at: '00:40' },
    { id: 'Q1', kind: 'question', text: TUNER, at: '01:10' },
    { id: 'T1', kind: 'told', text: SIGNOFF, at: '02:00' },
    { id: 'T2', kind: 'told', text: ALTOS, at: '02:30' },
    { id: 'W1', kind: 'inform-point', text: LIBRARY, at: '03:00' },
    { id: 'W2', kind: 'inform-point', text: TEA, at: '03:20' },
    { id: 'S1', kind: 'small', text: INVOICE, at: '04:00' },
];
const firstBrief = (): ExecBriefV1 => brief(input(FIRST), reply({
    bullets: [{ kind: 'upshot', text: 'The concert stays in the church hall', ids: ['D1'] }], worth: ['W1'], figures: [fig('Ticket price', '€12')],
}));

/** The remake's reading of the same talk: one matter reworded, two passed over, one new point, one follow-up reworded and one new */
const NEW_POINT = 'The new choir folders arrive in the second week of March.';
const PRINTER = 'Print the raffle tickets on the parish printer.';
const SECOND: Row[] = [
    { id: 'D1', kind: 'decision', text: CONCERT, at: '00:40' },
    { id: 'Q1', kind: 'question', text: TUNER, at: '01:10' },
    { id: 'T1', kind: 'told', text: 'Programme changes need two section leads to sign off, which slows them down.', at: '02:00' },
    { id: 'W1', kind: 'inform-point', text: NEW_POINT, at: '03:40' },
    { id: 'S1', kind: 'small', text: 'Ask the treasurer for the hall invoice.', at: '04:00' },
    { id: 'S2', kind: 'small', text: PRINTER, at: '05:10' },
];
const secondBrief = (rows: Row[] = SECOND): ExecBriefV1 => brief(input(rows), reply({
    bullets: [{ kind: 'upshot', text: 'The hall is kept for the concert', ids: ['D1'] }], worth: ['W1'],
}));

describe('a remake of the same talk keeps the rest of the note', () => {
    it('keeps every line of Worth knowing, Also discussed and Smaller follow-ups as written, and adds only a matter the note does not say', () => {
        const b1 = firstBrief();
        const n1 = note(b1);
        const out = keepShownLines(secondBrief(), n1, b1);
        expect(out.refused).toBeUndefined();
        expect(isExecBrief(out.brief)).toBe(true);
        const n2 = note(out.brief, 'w2');
        // Every line the note showed, exactly as it showed it, in its order; the new point after them
        expect(section(n2, WORTH)).toEqual([...section(n1, WORTH), `- ${NEW_POINT}`]);
        expect(section(n2, ALSO)).toEqual(section(n1, ALSO));
        expect(section(n2, SMALL)).toEqual([...section(n1, SMALL), `- ${PRINTER} (05:10)`]);
        // The facts the reworded and the missing rows would have lost
        for (const fact of ['two section leads slows every programme change', 'separate attendance sheets', 'Greta believed', 'parish office and from the diocese', '€12']) expect(n2).toContain(fact);
        expect(n2).not.toContain('which slows them down');
        expect(out.counts).toEqual({ worth: { kept: 4, added: 1 }, also: { kept: 1, added: 0 }, small: { kept: 1, added: 1 } });
    });

    it('keeps a hand edit as written and leaves a line the person took out out, though the new reading says it again', () => {
        const b1 = firstBrief();
        const n1 = note(b1)
            .replace(`- ${SIGNOFF}`, '- Every programme change needs sign-off from two section leads (Greta to raise it with the board).')
            .replace(`- ${ALTOS}\n`, '');
        const again = secondBrief([...SECOND, { id: 'T2', kind: 'told', text: 'The altos are split over two rehearsal nights with their own attendance sheets.', at: '02:30' }]);
        const n2 = note(keepShownLines(again, n1, b1).brief, 'w2');
        expect(section(n2, WORTH)).toContain('- Every programme change needs sign-off from two section leads (Greta to raise it with the board).');
        expect(n2).not.toMatch(/alto/i);
    });

    it('keeps Worth knowing to its limit: the kept lines first, and an addition with no room goes to Also discussed', () => {
        const rows: Row[] = [...FIRST, { id: 'T3', kind: 'told', text: 'The choir robes go to the cleaners after the carol service.', at: '02:45' }];
        const b1 = brief(input(rows), reply({ worth: ['W1'], figures: [fig('Ticket price', '€12')] }));
        const n1 = note(b1);
        expect(section(n1, WORTH)).toHaveLength(5);
        const out = keepShownLines(secondBrief(), n1, b1);
        const n2 = note(out.brief, 'w2');
        expect(section(n2, WORTH)).toEqual(section(n1, WORTH));
        expect(section(n2, ALSO)).toEqual([...section(n1, ALSO), `- ${NEW_POINT} (03:40)`]);
        expect(out.counts.worth).toEqual({ kept: 5, added: 0 });
        expect(out.counts.also).toEqual({ kept: section(n1, ALSO).length, added: 1 });
    });

    it('keeps the Bottom line the note shows while Decided and Still open are as they were', () => {
        const b1 = firstBrief();
        const n1 = note(b1);
        const out = keepShownLines(secondBrief(), n1, b1);
        expect(out.bottom).toBe('kept');
        expect(section(note(out.brief, 'w2'), BOTTOM)).toEqual(['- The concert stays in the church hall']);
    });

    it('makes the Bottom line again when the remake shows a new line in Decided or Still open', () => {
        const b1 = firstBrief();
        const changed = secondBrief([...SECOND, { id: 'D2', kind: 'decision', text: 'Tickets are sold at the door only.', at: '06:00' }]);
        const out = keepShownLines(changed, note(b1), b1);
        expect(out.bottom).toBe('remade');
        expect(section(note(out.brief, 'w2'), BOTTOM)).toEqual(['- The hall is kept for the concert']);
    });

    it('keeps a Bottom line the person edited, and keeps it with no stored brief, while Decided and Still open are as they were', () => {
        const b1 = firstBrief();
        const edited = note(b1).replace('- The concert stays in the church hall', '- My own summary of the concert plans');
        const out = keepShownLines(secondBrief(), edited, b1);
        expect(out.bottom).toBe('kept');
        expect(section(note(out.brief, 'w2'), BOTTOM)).toEqual(['- My own summary of the concert plans']);
        expect(isExecBrief(out.brief)).toBe(true);
        const lost = keepShownLines(secondBrief(), note(b1), null);
        expect(lost.bottom).toBe('kept');
        expect(section(note(lost.brief, 'w2'), BOTTOM)).toEqual(['- The concert stays in the church hall']);
        // Without the brief the lines are kept all the same
        expect(section(note(lost.brief, 'w2'), WORTH).slice(0, 4)).toEqual(section(note(b1), WORTH));
    });

    it('keeps a line the person indented two levels deep under a kept line: no word the note shows is lost', () => {
        const b1 = firstBrief();
        const n1 = note(b1).replace(`- ${TEA} (03:20)`, `- ${TEA} (03:20)\n  - Rota sheet\n    - Ingrid swaps in for March only`);
        const n2 = note(keepShownLines(secondBrief(), n1, b1).brief, 'w2');
        expect(n2).toContain('Rota sheet');
        expect(n2).toContain('Ingrid swaps in for March only');
    });

    it('a line with no words a brief can hold is left out, never a reason to drop the others', () => {
        const b1 = firstBrief();
        const n1 = note(b1).replace(`- ${TEA} (03:20)`, `- ${TEA} (03:20)\n- <!-- a comment of the person -->`);
        const out = keepShownLines(secondBrief(), n1, b1);
        expect(out.refused).toBeUndefined();
        expect(section(note(out.brief, 'w2'), ALSO)).toEqual(section(note(b1), ALSO));
    });

    it('a matter the note gives as an action in Next steps is not added again as a follow-up', () => {
        const b1 = firstBrief();
        const n1 = note(b1).replace('No actions.', '### Louis\n\n- [ ] Print the raffle tickets on the parish printer [due:: 2027-01-08] ^aio-k3m9qz');
        const n2 = note(keepShownLines(secondBrief(), n1, b1).brief, 'w2');
        expect(section(n2, SMALL)).toEqual(section(n1, SMALL));
    });

    it('a line under a kept line that the person took out stays out, before and while the remake runs', () => {
        const rows: Row[] = FIRST.map((r) => r);
        const b1 = brief(input(rows, { later: [{ about: 'T1', text: 'The board meets on this in January.', day: '2026-12-18' }] }), reply({ worth: ['W1'] }));
        const n1 = note(b1);
        const child = section(n1, WORTH).length > 0 ? /\n {2}- (Added[^\n]*January\.)\n/.exec(n1)?.[1] : undefined;
        expect(child).toBeDefined();
        const without = n1.replace(`\n  - ${child}`, '');
        expect(withoutTakenOutShown(b1, n1, without).sections.worth.find((l) => l.id === 'T1')?.under).toBeUndefined();
        const again = keepShownLines(secondBrief([...SECOND, { id: 'T9', kind: 'told', text: 'The board meets on this in January.', at: '06:30' }]), without, b1);
        expect(note(again.brief, 'w2')).not.toContain('January');
    });

    it('a follow-up at the same time is the same follow-up, though reworded, however many rows stand there', () => {
        const b1 = firstBrief();
        const twice = secondBrief([...SECOND, { id: 'S3', kind: 'small', text: 'Check the parish office paperwork for the hall.', at: '04:00' }]);
        const n2 = note(keepShownLines(twice, note(b1), b1).brief, 'w2');
        expect(n2).not.toContain('- Ask the treasurer for the hall invoice. (04:00)');
        expect(n2).not.toContain('paperwork');
    });

    it('says each matter once across the sections: a new row the note shows elsewhere is not added', () => {
        const b1 = firstBrief();
        // The new reading puts the tea rota (Also discussed in the note) into Worth knowing, in other words
        const again = secondBrief([...SECOND.filter((r) => r.id !== 'W1'), { id: 'W1', kind: 'inform-point', text: 'The same three volunteers keep the tea rota through the spring.', at: '03:20' }]);
        const n2 = note(keepShownLines(again, note(b1), b1).brief, 'w2');
        expect(n2.match(/tea rota/g)).toHaveLength(1);
    });

    it('lists the lines kept, so a hand edit there makes a text made before stale', () => {
        const n1 = note(firstBrief());
        expect(shownLinesOf(n1)).not.toEqual(shownLinesOf(n1.replace(TEA, 'The tea rota changes in May.')));
    });
});

describe('a line the person takes out while the remake runs', () => {
    it('is not written back from Worth knowing, Also discussed or Smaller follow-ups', () => {
        const b1 = firstBrief();
        const before = note(b1);
        const now = before.replace(`- ${TEA} (03:20)\n`, '').replace(`- ${INVOICE} (04:00)\n`, '').replace(`- ${LIBRARY}\n`, '');
        const out = withoutTakenOutShown(b1, before, now);
        const text = note(out, 'w2');
        expect(text).not.toContain(TEA);
        expect(text).not.toContain(INVOICE);
        expect(text).not.toContain(LIBRARY);
        expect(isExecBrief(out)).toBe(true);
        expect(withoutTakenOutShown(b1, before, before)).toBe(b1);
    });
});
