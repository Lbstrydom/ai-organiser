/** Prompts for a PDF that is read in parts. */
import { OWN_REMARKS_REQUIREMENT } from './summaryPrompts';

/** Stands where the document would, in the summary prompt. The pages themselves come before the prompt. */
export function buildPdfPartInstructions(from: number, to: number, total: number): string {
    return `The document is given above, page by page: each page's text and a picture of it.
<part_instructions>
- These are pages ${from} to ${to} of ${total}. Summarise only what is on them.
- Go through every section of these pages in order, under its own heading, the last pages as fully as the first.
- Give the page after each point as (p. N), with the number in the page tag.
- Read the pictures too: handwriting, diagrams, tables and forms.
- Keep it in proportion: a page with little on it needs little.
- No introduction or conclusion for the whole document, and do not mention parts. Opening or closing sections that the style asks for (a lede, a bottom line and the like) are about the whole document: leave them out here.
</part_instructions>`;
}

export function buildPdfOverviewPrompt(partTexts: string, language?: string, focus?: string): string {
    return `<task>
Write a short overview of the document whose section summaries follow: what it is and its main points, from beginning to end.
</task>

<requirements>
- Start with the heading "## Overview" (translated if you write in another language).
- Say what the document holds, never what is missing from it or from the summaries: they may be shortened here, and the reader has them in full.
- A few sentences or bullets. Use only what the summaries say. The full summaries follow your overview, so do not repeat them.
- ${language ? `Write in ${language}.` : 'Write in the language of the summaries.'}
- ${OWN_REMARKS_REQUIREMENT}
</requirements>${focus ? `\n\n<reader_focus>\n${focus}\n</reader_focus>` : ''}

<section_summaries>
${partTexts}
</section_summaries>`;
}
