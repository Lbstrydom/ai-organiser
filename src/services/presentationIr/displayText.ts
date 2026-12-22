/**
 * Display text versus internal annotations (the slide designer's exhibits).
 *
 * Text drawn on a slide is the deck's own words: labels, dates, phases, and a few fixed words
 * the renderer prints on purpose (a legend, a header). Reviewer and internal annotations
 * (provenance words, the "unverified: <reason>" mark, spacing and degrade notes) belong to the
 * deck's notices and slide checks, never to the slide.
 *
 * Every module that defines such an annotation registers it here, next to its definition. Every
 * text a layout emits then passes through `assertDisplayItems`, which throws a `DisplayTextLeak`
 * when a registered phrase appears. Both renderers isolate blocks (`renderBlockSafe`,
 * `flowBlocks`), so a leak drops that block and adds a notice instead of printing reviewer text.
 *
 * Phrases are matched case-insensitively as substrings, so register only forms that cannot be
 * ordinary content: whole sentences and composed marks such as "(proposed)", never a bare word.
 *
 * Pure module: no Obsidian, no DOM.
 */

import { logger } from '../../utils/logger';

const PHRASES = new Map<string, string>();   // lower-cased phrase → owner

/** Register the internal annotation phrases a module defines (idempotent). */
export function registerInternalText(owner: string, phrases: readonly string[]): void {
    for (const p of phrases) {
        const k = p.trim().toLowerCase();
        // Enforced, not just documented: a bare word ("planned", "sourced") would match ordinary
        // content and drop real slides. A phrase must be a composed form (a space or punctuation).
        // Refused with an error log, never a throw: registration runs at module load, where a throw
        // would crash the plugin. A test pins every registered phrase as composed.
        if (k.length < 4 || /^[\p{L}\p{N}]+$/u.test(k)) { logger.error('Presentation', `displayText: "${p}" from ${owner} is a bare word and was not registered`); continue; }
        PHRASES.set(k, owner);
    }
}

export class DisplayTextLeak extends Error {
    constructor(readonly phrase: string, readonly owner: string) {
        super(`internal ${owner} annotation reached slide text ("${phrase}")`);
        this.name = 'DisplayTextLeak';
    }
}

/** The registered phrase a text carries, or null. */
export function findInternalText(text: string): { phrase: string; owner: string } | null {
    const t = text.toLowerCase();
    for (const [phrase, owner] of PHRASES) if (t.includes(phrase)) return { phrase, owner };
    return null;
}

/** Throws `DisplayTextLeak` when a text carries a registered internal annotation. */
export function assertDisplayText(text: string): void {
    const hit = findInternalText(text);
    if (hit) throw new DisplayTextLeak(hit.phrase, hit.owner);
}

/** The text-bearing shape of every layout item (patterns, timelines, trees). */
type TextBearing = { k: string; lines?: readonly string[]; headers?: readonly string[]; rows?: ReadonlyArray<readonly string[]> };

/** The one guard every exhibit layout runs on its items before a renderer paints them. */
export function assertDisplayItems<T extends TextBearing>(items: readonly T[]): readonly T[] {
    for (const it of items) {
        // Joined too: a wrapped item splits a phrase across its lines.
        if (it.lines) assertDisplayText(it.lines.join(' '));
        for (const h of it.headers ?? []) assertDisplayText(h);
        for (const r of it.rows ?? []) for (const c of r) assertDisplayText(c);
    }
    return items;
}
