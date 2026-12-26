// @vitest-environment happy-dom
/** An AI that finds no tag: the person is told what to do, not which check had nothing to check. */
import { expect, it, vi } from 'vitest';
import AIOrganiserPlugin from '../src/main';
import { getTranslations } from '../src/i18n';

it('says that no fitting tag was found when the AI returns none', async () => {
    const t = getTranslations('en');
    const validateTags = vi.fn(async () => ({ success: false, error: 'No tags to validate' }));
    const plugin = {
        t, app: {}, settings: { enableTaxonomyGuardrail: true, maxTags: 5, language: 'en' },
        configService: { getTaxonomyForPrompt: async () => '', getExcludedTags: async () => [], getTaxonomy: async () => ({}) },
        taxonomyGuardrailService: { validateTags },
        getTaggingService: async () => ({ generateTags: async () => ({ success: true, tags: [] }) }),
    };
    const result = await AIOrganiserPlugin.prototype.analyzeAndTagNote.call(plugin as never, { path: 'Note.md' } as never, 'Some words.');
    expect(result).toEqual({ success: false, message: t.messages.noFittingTag });
    expect(validateTags).not.toHaveBeenCalled();
});
