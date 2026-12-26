import { bodyOf } from './frontmatterBlock';

/** A note's words as a person sees them in reading view, on one line: no properties, no comments. */
export const previewText = (content: string): string =>
    bodyOf(content).replace(/%%[\s\S]*?(%%|$)/g, '').replace(/<!--[\s\S]*?(-->|$)/g, '').replace(/\s+/g, ' ').trim();
