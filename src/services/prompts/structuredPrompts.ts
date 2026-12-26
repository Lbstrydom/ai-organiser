/**
 * Structured Prompts
 * The web summary prompt and the shape its answer is read into
 */

import { getLanguageNameForPrompt } from '../languages';
import { fillTrailingSlot } from './promptParts';
import { COVERAGE_REQUIREMENT, CRITICAL_INSTRUCTIONS_DOCUMENT } from './summaryPrompts';

/**
 * Structured summary response format
 */
export interface StructuredSummaryResponse {
    /** 280-character summary hook for Bases preview */
    summary_hook: string;

    /** Full formatted summary for note body */
    body_content: string;

    /** 3-7 relevant tags */
    suggested_tags: string[];

    /** Content type classification */
    content_type: 'note' | 'research' | 'meeting' | 'project' | 'reference';

    /** Detected language (optional) */
    detected_language?: string;

    /** Optional narrative companion content (Study persona dual-output) */
    companion_content?: string;
}

export interface StructuredSummaryOptions {
    length?: 'brief' | 'standard' | 'detailed';
    language?: string;
    personaPrompt?: string;
    userContext?: string;
    /** The source is long and read in one call: ask for coverage from beginning to end. */
    longSource?: boolean;
}

// 'standard' says nothing: the style and the content decide the length.
const LENGTH_REQUIREMENTS: Record<string, string> = {
    brief: 'Use Smart Brevity format: ### The Lede (1-2 sentences: the single most important takeaway), ### Why It Matters (2-3 bullets on significance/stakes), ### Go Deeper (key details as bold-topic bullets), ### The Bottom Line (1 sentence conclusion or action). Active voice, no filler, bold key terms.',
    detailed: 'Cover every significant point in detail, with its explanation or example.',
};

/**
 * Build the web summary prompt. The answer is a HOOK line and the note as plain Markdown;
 * `parseStructuredResponse` reads it. Everything up to the source stays the same between calls.
 */
export function buildStructuredSummaryPrompt(options: StructuredSummaryOptions = {}): string {
    const language = options.language ? getLanguageNameForPrompt(options.language) : undefined;
    const lengthRequirement = LENGTH_REQUIREMENTS[options.length || 'standard'];
    const persona = options.personaPrompt;

    const requirements = [
        lengthRequirement,
        "Use only what the source says. Keep its figures, names and reservations. If you add an explanation or comparison of your own, make it recognisable as yours.",
        'Say each thing once.',
        options.longSource ? COVERAGE_REQUIREMENT : 'Let the length follow the content: an article usually needs 400 to 700 words, a thin text much less.',
        'Keep links that a reader would want to follow, as [text](url). Do not start with a link to the source: its address is stored separately.',
        `Write in ${language ?? 'the language of the source'}, in Markdown.`,
    ].filter(Boolean);

    return `<task>
Write a note about the source below${persona ? ', for the reader described in <style>' : ''}.
</task>

${persona ? `<style>\n${persona}\n</style>\n\n` : ''}<requirements>
${requirements.map(r => `- ${r}`).join('\n')}
</requirements>
${options.userContext ? `\n<user_context>\n${options.userContext}\n</user_context>\n` : ''}
<output_format>
First line: HOOK: one sentence of at most 280 characters that says what this is about.
Then an empty line, then the note. Nothing before or after.
</output_format>

${CRITICAL_INSTRUCTIONS_DOCUMENT}

<content>
{{CONTENT}}
</content>`;
}

/**
 * Insert content into the structured summary prompt
 */
export function insertContentIntoStructuredPrompt(
    promptTemplate: string,
    content: string
): string {
    // Last sentinel = the real slot; inserted literally (no `$` expansion).
    return fillTrailingSlot(promptTemplate, '{{CONTENT}}', content);
}
