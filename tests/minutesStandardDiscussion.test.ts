/**
 * Standard minutes: every notable point reaches the note, and no "Summary" that
 * only joins the first two of them.
 *
 * Without agenda links the other points used to be dropped without a word; all
 * are now listed under "Discussion". The snapshots of the other styles were
 * written by the renderer before that change, so they prove those styles kept
 * their exact bytes.
 */
import { describe, it, expect } from 'vitest';
import { renderMinutesFromJson } from '../src/utils/minutesUtils';
import type { MinutesJSON } from '../src/services/prompts/minutesPrompts';

const POINTS = [
    'The harbour kiosk opens in May.',
    'Two suppliers sent quotes.',
    'The paint needs three dry days.',
    'The next meeting is on 4 June.',
    'Volunteers asked for a shorter rota.',
];

function meeting(overrides: Partial<MinutesJSON> = {}, pointCount = POINTS.length): MinutesJSON {
    return {
        metadata: {
            title: 'Harbour kiosk planning', date: '2026-05-07', start_time: '09:00', end_time: '10:00', timezone: 'UTC',
            meeting_context: 'internal', output_audience: 'internal', confidentiality_level: 'internal',
            chair: 'Robin', minute_taker: 'Sam', location: 'Boathouse', quorum_present: true,
        },
        participants: [{ name: 'Robin', attendance: 'present' }, { name: 'Sam', attendance: 'present' }],
        agenda: [],
        notable_points: POINTS.slice(0, pointCount).map((text, i) => ({ id: `N${i + 1}`, text, confidence: 'high' })),
        decisions: [{ id: 'D1', text: 'Use the blue paint', owner: 'Robin', due_date: '2026-05-10', confidence: 'high' }],
        actions: [{ id: 'A1', text: 'Order the paint', owner: 'Sam', due_date: '2026-05-09', confidence: 'high' }],
        risks: [{ id: 'R1', text: 'Rain may delay painting', confidence: 'high' }],
        open_questions: [],
        deferred_items: [],
        ...overrides,
    };
}

/** The same meeting with two items tied to the agenda; the rest stay unlinked. */
function groupedMeeting(): MinutesJSON {
    const json = meeting({ agenda: ['Painting', 'Rota'] });
    json.notable_points[2].agenda_item_ref = 1;
    json.notable_points[4].agenda_item_ref = 2;
    return json;
}

const count = (text: string, part: string): number => text.split(part).length - 1;

describe('Standard minutes, flat layout', () => {
    it('has no Summary section', () => {
        expect(renderMinutesFromJson(meeting(), 'standard')).not.toContain('## Summary');
    });

    it.each([
        ['no agenda', [] as string[]],
        ['an agenda that no item refers to', ['Painting', 'Rota']],
    ])('shows every point exactly once with %s', (_name, agenda) => {
        const result = renderMinutesFromJson(meeting({ agenda }), 'standard');
        for (const point of POINTS) expect(count(result, point)).toBe(1);
        expect(result).toContain(
            '## Discussion\n\n- The harbour kiosk opens in May.\n- Two suppliers sent quotes.\n- The paint needs three dry days.\n- Volunteers asked for a shorter rota.\n\n## Decisions'
        );
        expect(result).toContain('## Next meeting\n\nThe next meeting is on 4 June.');
    });

    it('lists a second point about the next meeting, which the Next meeting section does not show', () => {
        const json = meeting();
        json.notable_points.push({ id: 'N6', text: 'Bring the quotes to the next meeting.', confidence: 'high' });
        const result = renderMinutesFromJson(json, 'standard');
        expect(count(result, 'Bring the quotes to the next meeting.')).toBe(1);
        expect(count(result, 'The next meeting is on 4 June.')).toBe(1);
    });

    it('adds no Discussion section when the only point is the next meeting', () => {
        const json = meeting();
        json.notable_points = [json.notable_points[3]];
        const result = renderMinutesFromJson(json, 'standard');
        expect(result).not.toContain('## Discussion');
        expect(count(result, 'The next meeting is on 4 June.')).toBe(1);
    });

    it('puts the sections of a multi-part meeting before the Discussion list', () => {
        const json = meeting({
            sections: [{
                kind: 'content', sectionId: 's1', name: 'Tea stall', summary: 'The stall moves.',
                decisions: [], actions: [], risks: [], notable_points: [], open_questions: [], deferred_items: [],
            }],
        } as Partial<MinutesJSON>);
        const result = renderMinutesFromJson(json, 'standard');
        expect(result).toContain('## Tea stall');
        expect(result.indexOf('## Tea stall')).toBeLessThan(result.indexOf('## Discussion'));
    });
});

describe('Standard minutes, grouped by agenda', () => {
    it('has no Summary section and shows every point', () => {
        const result = renderMinutesFromJson(groupedMeeting(), 'standard');
        expect(result).not.toContain('## Summary');
        for (const point of POINTS) expect(result).toContain(point);
    });

    it.each([
        ['no agenda item', undefined],
        ['an agenda item that does not exist', 9],
    ])('puts a point with %s under General Items', (_name, ref) => {
        const json = groupedMeeting();
        json.notable_points[0].agenda_item_ref = ref;
        const general = renderMinutesFromJson(json, 'standard').split('## General Items')[1];
        expect(general).toContain(`- ${POINTS[0]}`);
    });

    it('keeps an unlinked point whose id repeats the id of a linked one', () => {
        const json = groupedMeeting();
        json.notable_points[0].id = json.notable_points[2].id;
        const result = renderMinutesFromJson(json, 'standard');
        expect(count(result, POINTS[0])).toBe(1);
        expect(count(result, POINTS[2])).toBe(1);
    });
});

describe('Whole output', () => {
    it('Standard, flat, two points', () => {
        expect(renderMinutesFromJson(meeting({}, 2), 'standard')).toMatchInlineSnapshot(`
          "# Harbour kiosk planning

          **Date:** 2026-05-07 | **Time:** 09:00–10:00 (UTC)
          **Location:** Boathouse
          **Chair:** Robin
          **Minute taker:** Sam
          **Confidentiality:** internal

          **Attendees:** Robin, Sam

          ## Discussion

          - The harbour kiosk opens in May.
          - Two suppliers sent quotes.

          ## Decisions

          | ID | Decision | Owner | Due |
          |----|----------|-------|-----|
          | D1 | Use the blue paint | Robin | 2026-05-10 |

          ## Actions

          | ID | Action | Owner | Due |
          |----|--------|-------|-----|
          | A1 | Order the paint | Sam | 2026-05-09 |

          ## Opportunities and obstacles

          - Rain may delay painting"
        `);
    });

    it('Standard, grouped by agenda', () => {
        expect(renderMinutesFromJson(groupedMeeting(), 'standard')).toMatchInlineSnapshot(`
          "# Harbour kiosk planning

          **Date:** 2026-05-07 | **Time:** 09:00–10:00 (UTC)
          **Location:** Boathouse
          **Chair:** Robin
          **Minute taker:** Sam
          **Confidentiality:** internal

          **Attendees:** Robin, Sam

          ## 1. Painting

          - The paint needs three dry days.

          ## 2. Rota

          - Volunteers asked for a shorter rota.

          ## General Items

          - The harbour kiosk opens in May.
          - Two suppliers sent quotes.
          - The next meeting is on 4 June.

          **Decisions**

          | ID | Decision | Owner | Due |
          |----|----------|-------|-----|
          | D1 | Use the blue paint | Robin | 2026-05-10 |

          **Actions**

          | ID | Action | Owner | Due |
          |----|--------|-------|-----|
          | A1 | Order the paint | Sam | 2026-05-09 |

          ## Opportunities and obstacles

          - Rain may delay painting

          ## Next meeting

          The next meeting is on 4 June."
        `);
    });

    it('Smart Brevity', () => {
        expect(renderMinutesFromJson(meeting(), 'smart-brevity')).toMatchInlineSnapshot(`
          "## The big thing

          Use the blue paint

          ## Why it matters

          The harbour kiosk opens in May. Two suppliers sent quotes. The paint needs three dry days.

          ## Decisions

          1. Use the blue paint

          ## Actions

          1. Order the paint — Sam — 2026-05-09

          ## Go deeper

          **N1** The harbour kiosk opens in May.

          **N2** Two suppliers sent quotes.

          **N3** The paint needs three dry days.

          **N4** The next meeting is on 4 June.

          **N5** Volunteers asked for a shorter rota."
        `);
    });

    it('Detailed, flat', () => {
        expect(renderMinutesFromJson(meeting(), 'detailed')).toMatchInlineSnapshot(`
          "# Harbour kiosk planning

          **Date:** 2026-05-07 | **Time:** 09:00–10:00 (UTC)
          **Location:** Boathouse
          **Chair:** Robin
          **Minute taker:** Sam
          **Confidentiality:** internal
          **Quorum:** Yes

          **Attendees:** Robin, Sam

          ## Key Points

          - The harbour kiosk opens in May.
          - Two suppliers sent quotes.
          - The paint needs three dry days.
          - The next meeting is on 4 June.
          - Volunteers asked for a shorter rota.

          ## Decisions

          | ID | Decision | Owner |
          |----|----------|-------|
          | D1 | Use the blue paint | Robin |

          ## Actions

          | ID | Action | Owner | Due |
          |----|--------|-------|-----|
          | A1 | Order the paint | Sam | 2026-05-09 |

          ## Appendix

          ### Risks & Issues

          - **R1:** Rain may delay painting"
        `);
    });

    it('Detailed, grouped by agenda', () => {
        expect(renderMinutesFromJson(groupedMeeting(), 'detailed')).toMatchInlineSnapshot(`
          "# Harbour kiosk planning

          **Date:** 2026-05-07 | **Time:** 09:00–10:00 (UTC)
          **Location:** Boathouse
          **Chair:** Robin
          **Minute taker:** Sam
          **Confidentiality:** internal
          **Quorum:** Yes

          **Attendees:** Robin, Sam

          ## 1. Painting

          The paint needs three dry days.

          ## 2. Rota

          Volunteers asked for a shorter rota.

          ## General Items

          The harbour kiosk opens in May.

          Two suppliers sent quotes.

          The next meeting is on 4 June.

          **Decisions**

          | ID | Decision | Owner |
          |----|----------|-------|
          | D1 | Use the blue paint | Robin |

          **Actions**

          | ID | Action | Owner | Due |
          |----|--------|-------|-----|
          | A1 | Order the paint | Sam | 2026-05-09 |

          ## Appendix

          ### Risks & Issues

          - **R1:** Rain may delay painting"
        `);
    });

    it('Guided, written by the model', () => {
        const markdown = `# Harbour kiosk planning\n\n## Talks\n\n${Array(10).fill('The team spoke about paint.').join(' ')}`;
        expect(renderMinutesFromJson(meeting(), 'guided', false, markdown)).toBe(markdown);
    });
});
