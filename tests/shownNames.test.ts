/** One name for putting text in the note, and styles listed by what you get. */
import { describe, expect, it } from 'vitest';
import { shownStyleName } from '../src/utils/styleNames';
import { en } from '../src/i18n/en';

describe('shown names', () => {
    it('lists two styles by what you get, and others by their own name', () => {
        expect(['Business Operator', 'Feynman', 'Mine', 'constructor'].map(shownStyleName))
            .toEqual(['Business: for a decision', 'Simple words: three levels', 'Mine', 'constructor']);
    });

    it('does not say "add" on the research button, which replaces selected text', () => {
        expect(en.modals.unifiedChat.insertResearch).not.toMatch(/add/i);
        expect(en.modals.unifiedChat.insertResearchTooltip).toMatch(/replaced/);
    });

    it('says "Add to my note" wherever text goes in', () => {
        const names = [en.modals.summaryResult.insertAtCursor, en.modals.mermaidChat.applyButton, en.modals.improveNote.previewInsert];
        expect(new Set(names)).toEqual(new Set(['Add to my note']));
    });
});
