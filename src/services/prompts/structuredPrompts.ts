/**
 * Structured Prompts
 * Prompts that request structured JSON responses from LLMs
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

/**
 * Build a structured summary prompt that requests JSON output
 */
export function buildStructuredSummaryPrompt(options: StructuredSummaryOptions = {}): string {
    const length = options.length || 'standard';
    const language = (options.language && getLanguageNameForPrompt(options.language)) || 'the language of the source';
    const personaPrompt = options.personaPrompt || '';
    const userContext = options.userContext || '';
    
    // Length-specific instructions
    const lengthInstructions: Record<string, string> = {
        brief: 'Use Smart Brevity format. Structure body_content as: ### The Lede (1-2 sentences: the single most important takeaway), ### Why It Matters (2-3 bullets on significance/stakes), ### Go Deeper (key details as bold-topic bullets), ### The Bottom Line (1 sentence conclusion or action). Active voice, no filler, bold key terms.',
        standard: 'Create a comprehensive summary covering key concepts, arguments, and conclusions (4-6 paragraphs).',
        detailed: 'Create an extensive summary with detailed explanations, examples, and all significant points (6+ paragraphs).'
    };
    
    const lengthInstruction = lengthInstructions[length];
    
    return `<task>
You are a professional note-taker creating structured summaries. You must return your response as valid JSON.
</task>

${personaPrompt ? `<persona>\n${personaPrompt}\n</persona>\n` : ''}
${userContext ? `<user_context>\n${userContext}\n</user_context>\n` : ''}

<instructions>
1. ${lengthInstruction}
2. Create a 280-character summary hook (concise overview for quick preview)
3. Write everything in ${language}
4. Format as markdown with proper headings and structure${options.longSource ? `\n5. ${COVERAGE_REQUIREMENT}` : ''}
</instructions>

<output_format>
You MUST return valid JSON with this exact structure (no additional text before or after):

{
  "summary_hook": "A concise 280-character preview...",
  "body_content": "## Main heading\\n\\nFull formatted summary with markdown..."
}

CRITICAL:
- summary_hook must be 280 characters or less
- body_content should use markdown formatting (headers, lists, emphasis)
- body_content must NOT start with a link to the source URL - jump straight into the summary content
- Do NOT include any reference to the source URL in body_content (it's stored separately in metadata)
- Return ONLY the JSON object, no explanations or wrapper text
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
