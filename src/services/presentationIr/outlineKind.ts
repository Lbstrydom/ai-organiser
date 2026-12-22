/**
 * Which outline a request asks for: one that argues for a point (`persuade`, the default) or one that tells what a source holds
 * (`summarise`). Read from the person's own words; anything unclear is `persuade`. The outline step has a switch, so a wrong guess
 * costs one click. Pure.
 */
export type OutlineKind = 'persuade' | 'summarise';

export const otherKind = (kind: OutlineKind): OutlineKind => (kind === 'summarise' ? 'persuade' : 'summarise');

/** Asking for what a source says: English, and the summary words of the other languages notes are often written in. */
const SUMMARY = new RegExp([
    String.raw`\bsummar(?:y|ies|i[sz]e[ds]?|i[sz]ing|i[sz]ation)\b`, String.raw`\bre-?cap(?:s|ped|ping)?\b`, String.raw`\bsynopsis\b`, String.raw`\bdigest\b`,
    String.raw`\boverview of\b`, String.raw`\b(?:key|main) (?:points|messages|topics|take-?aways)\b`, String.raw`\btake-?aways\b`,
    String.raw`\bwhat (?:was|were|we|got) (?:discussed|decided|said|agreed|covered)\b`,
    String.raw`\bsamenvat\w*`, String.raw`\bzusammenfass\w*`, String.raw`\brésum\w*`, String.raw`\bresum(?:en|ir|ín|o|a)\b`, String.raw`\briassun\w*`,
    String.raw`\bsammanfatt\w*`, String.raw`\bsammendrag\w*`, String.raw`\bopsummer\w*`, String.raw`\boppsummer\w*`, String.raw`\bti+vistel\w*`, String.raw`\byhteenve\w*`,
].join('|'), 'iu');
/** Asking to argue for something. */
const ARGUE = /\b(?:convinc\w*|persua\w*|pitch\w*|recommend\w*|business case|propos(?:e|al|als|ing)|argu(?:e|es|ing|ment|ments)|make (?:the|a|our|my) case|sell(?!-)|justif\w*|get (?:approval|buy-in)|ask(?:ing)? for (?:approval|budget|funding))\b/i;
/** The thing to be summarised may itself be a proposal or a recommendation: that asks for no argument. */
const OF_AN_ARGUMENT = /\b(?:summar\w+|re-?cap\w*|overview|(?:key|main) (?:points|messages|topics)|take-?aways)\b(?:\s+(?:of|from|on|for))?\s+(?:(?:the|this|that|these|our|their|all|what|was|were|\w+['’]s)\s+)*(?:\w+\s+)?(?:proposals?|pitch|recommend(?:ations?|ed)|business case|arguments?)\b/gi;
/** A proposal the meeting or note was about is its topic, not a wish for an argument. */
const ABOUT_AN_ARGUMENT = /\b(?:about|on|regarding|covering|discussing)\s+(?:[\w'’-]+\s+){0,4}?(?:proposals?|pitch|recommendations?|business case|justifications?|arguments?)\b/gi;
/** A summary that is one part of a deck, or is not wanted. */
const PART = /\b(?:with|includ\w*|add\w*|plus|ends?|ending|start\w*|open\w*|clos\w*|finish\w*|conclud\w*)\b(?:\s+\w+){0,4}?\s+(?:summar\w+|recap|takeaways|take-aways|key points)\b(?!\s+of\b)|\bsummary (?:slide|page|section)\b/i;
const NOT = /(?:\b(?:not|no|never|without|instead of|rather than)(?:\s+(?:a|an|the|just|another|only|to|want|need|please|give|make|write|me|us))*|\bdon['’]?t(?:\s+\w+){0,3}?)\s+(?:summar\w+|recap\w*|overview)\b/i;

/** "Do not recommend anything" asks for no argument. */
const NO_ARGUMENT = new RegExp(String.raw`\b(?:not|don['’]?t|no|never|without|avoid|instead of|rather than)\b(?:\s+\w+){0,2}?\s+${ARGUE.source}`, 'gi');

export function outlineKindFor(request: string): OutlineKind {
    if (!SUMMARY.test(request) || ARGUE.test(request.replace(NO_ARGUMENT, ' ').replace(OF_AN_ARGUMENT, ' ').replace(ABOUT_AN_ARGUMENT, ' ')) || NOT.test(request)) return 'persuade';
    // "Summarise the note, with a summary slide first" still asks for a summary: only the part-of-a-deck words are taken out
    const rest = request.replace(new RegExp(PART.source, 'gi'), ' ');
    return SUMMARY.test(rest) ? 'summarise' : 'persuade';
}
