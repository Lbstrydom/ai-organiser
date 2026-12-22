import { describe, expect, it } from 'vitest';
import { otherKind, outlineKindFor } from '../src/services/presentationIr/outlineKind';
import { markdownToStoryboard } from '../src/services/presentationIr/dotDashParser';

describe('outlineKindFor', () => {
    it.each([
        'Summarise this', 'Summarize this note for the board', 'Create an executive-style summary of this meeting', 'Give me a recap of the meeting',
        'Slides with the key points of this note', 'An overview of the attached report', 'Make slides of what was discussed', 'The main takeaways, please',
        'Executive summary presentation of the notes', 'Maak een samenvatting van deze notitie', 'Fasse zusammen: Zusammenfassung der Sitzung', 'Tee yhteenveto kokouksesta',
        'Résumé de la réunion', 'Summarise this proposal', 'A recap of the committee recommendations', 'Summary of what was recommended', 'Overview of the business case', 'Summarise the meeting; do not recommend any action', 'Summarise the meeting, with a summary slide first',
        'Summarise the meeting rather than recommend actions', 'A recap instead of a recommendation',
        'I was not there so please summarise the meeting', 'Summarise the sell-side analyst call', 'Summarise the meeting about the budget proposal', 'Recap the notes on the new sales pitch',
    ])('summarise: %s', (q) => expect(outlineKindFor(q)).toBe('summarise'));

    it.each([
        '', 'Make a presentation about this', 'Turn this into slides', 'Convince the board to repair the roof', 'Summarise the case for a new roof and recommend an option',
        'A pitch deck with an executive summary', 'Build a deck with a summary slide', 'Slides on ticket sales that end with a summary', "Don't summarise, make the argument",
        'A deck, not a summary', 'No summary please, make the case', 'I do not want a summary', 'Do not summarise this', 'Summarise the proposal and convince the board', 'Summarise the meeting about the roof and recommend an option', 'Business case for the northern berth', 'Create a proposal from this note', 'Why we should close the coffee corner', 'Overview slides',
    ])('persuade: %s', (q) => expect(outlineKindFor(q)).toBe('persuade'));

    it('has one other kind', () => {
        expect(otherKind('persuade')).toBe('summarise');
        expect(otherKind('summarise')).toBe('persuade');
    });
});

describe('the kind a saved outline has', () => {
    const slide = '\n\n## The roof needs repair now\n- It leaks above the store\n';
    it.each([
        ['> **Thesis:** Use the **In one line:** format for every handover.', 'persuade'],
        ['> **In one line:** The **Thesis:** label is gone.', 'summarise'],
    ])('is read from the label only: %s', (line, kind) => {
        const r = markdownToStoryboard(`${line}${slide}`);
        expect(r.ok && r.value.kind).toBe(kind);
    });
});
