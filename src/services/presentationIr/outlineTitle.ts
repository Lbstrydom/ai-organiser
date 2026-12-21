/**
 * A short title for an outline from the person's request, used as the saved note's file
 * name and the slides' label. The request is often a whole paragraph ("Create a
 * presentation about our Q3 results for the board, focus on…"), which made a long,
 * truncated file name. Pure; no Obsidian imports.
 */

/** Request phrasing that says what to make, not what it is about. */
const LEAD_IN = /^(?:please\s+)?(?:(?:can|could|would)\s+you\s+)?(?:create|make|build|generate|draft|write|prepare|produce|put together|give me|i need|i want)\b\s*(?:me\s+)?(?:an?\s+|the\s+|some\s+)?(?:(?:short|quick|brief|simple|\d+[- ]slide)\s+)*(?:slide\s+deck|slides?|deck|presentation|outline|storyline|storyboard|pitch)\b(?:\s+(?:on|about|for|of|covering|that\s+covers|explaining)\b)?\s*/i;

const MAX_WORDS = 8;
const MAX_CHARS = 60;

/** Characters a file name cannot hold in Obsidian on any platform. */
const UNSAFE = /[\\/:*?"<>|#^[\]]/g;

/**
 * The first sentence of the request, without its lead-in, cut at a word boundary to at
 * most eight words and sixty characters, safe as a file name. `fallback` when nothing is left.
 */
export function outlineTitle(request: string, fallback = 'Outline'): string {
    const firstLine = (request ?? '').split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0) ?? '';
    const firstSentence = (/^.*?[.!?](?=\s|$)/.exec(firstLine)?.[0] ?? firstLine);
    const subject = firstSentence.replace(LEAD_IN, '').replace(UNSAFE, ' ').replace(/[.!?,;]+$/, '').replace(/\s+/g, ' ').trim();
    const words = subject.split(' ').filter(Boolean).slice(0, MAX_WORDS);
    let title = '';
    for (const word of words) {
        const next = title ? `${title} ${word}` : word;
        if (next.length > MAX_CHARS) break;
        title = next;
    }
    if (!title && words[0]) title = words[0].slice(0, MAX_CHARS);
    if (!title) return fallback;
    return title.charAt(0).toUpperCase() + title.slice(1);
}
