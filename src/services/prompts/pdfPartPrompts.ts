/** Prompts for a PDF that is read in parts. */
import { OWN_REMARKS_REQUIREMENT } from './summaryPrompts';

/** Stands where the document would, in the summary prompt. The pages themselves come before the prompt. */
export function buildPdfPartInstructions(from: number, to: number, total: number): string {
    return `The document is given above, page by page: each page's text and a picture of it.
<part_instructions>
- These are pages ${from} to ${to} of ${total}. Summarise only what is on them.
- Cover these pages in order, the last ones as fully as the first. Put pages that belong together under one heading. Start headings at ##, without numbers.
- The style and the reader's focus decide how much you write. For a quick read, keep only what that reader would be sorry to have missed, and pass over legal text, lists of sources, examples and repetition. For study, go through every section.
- Give the page after each point as (p. N), with the number in the page tag.
- Read the pictures too: handwriting, diagrams, tables and forms.
- Keep it in proportion: a page with little on it needs little.
- No introduction or conclusion for the whole document, and do not mention parts. Opening or closing sections that the style asks for (a lede, a bottom line and the like) are about the whole document: leave them out here.
</part_instructions>`;
}

export function buildPdfOverviewPrompt(partTexts: string, language?: string, focus?: string): string {
    return `<task>
Write the short summary that stands on top of the section summaries of one document, which follow. It is what most readers read; they open a section below it only for more.
</task>

<requirements>
- Start with the heading "## Overview" (translated if you write in another language).
- Say what the document holds, never what is missing from it or from the summaries: they may be shortened here, and the reader has them in full.
- Say what the document is, then its main points from beginning to end, the end as much as the start, each with its page as (p. N).
- When the document says what its reader should or can do with it, say that too.
- Make it something read in a minute or two, about a page: the points that matter most, not every section.
- Use only what the summaries say.
- ${language ? `Write in ${language}.` : 'Write in the language of the summaries.'}
- ${OWN_REMARKS_REQUIREMENT}
</requirements>${focus ? `\n\n<reader_focus>\n${focus}\n</reader_focus>` : ''}

<section_summaries>
${partTexts}
</section_summaries>`;
}
