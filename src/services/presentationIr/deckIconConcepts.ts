/**
 * Extract the icon concepts a deck actually references (plan §5a G1).
 *
 * Walks the IR for `stat-grid` card icons + `process-flow` step icons, resolves
 * each through the shared `resolvePresentationIcon` (so emoji/casing variance
 * collapses to the same canonical name the renderer + brand-asset lookup use),
 * and returns the unique set. The brand resolver uses this to bound
 * rasterization to only the icons on the slides — never the whole vault folder.
 *
 * Pure module — no Obsidian, no pptxgenjs.
 */

import type { Block, SlideDeckIr } from './slideIr';
import { normalizeIconName, resolvePresentationIcon } from './iconRegistry';

function addConcept(icon: string | undefined, out: string[], extra: ReadonlySet<string> | undefined): void {
    const ic = resolvePresentationIcon(icon);
    if (ic.kind === 'svg') { out.push(ic.name); return; }
    const name = normalizeIconName(icon ?? '');
    if (extra?.has(name)) out.push(name);
}

function blockConcepts(block: Block, out: string[], extra?: ReadonlySet<string>): void {
    switch (block.kind) {
        case 'stat-grid':
            for (const card of block.cards) {
                addConcept(card.icon, out, extra);
            }
            break;
        case 'process-flow':
            for (const step of block.steps) {
                addConcept(step.icon, out, extra);
            }
            break;
        case 'two-column':
            for (const c of block.left) blockConcepts(c, out, extra);
            for (const c of block.right) blockConcepts(c, out, extra);
            break;
        default:
            break;
    }
}

/** Every icon placement in deck order, repeats included. `extra` are the brand folder's own names. */
export function collectDeckIconPlacements(deck: SlideDeckIr | null | undefined, extra?: ReadonlySet<string>): string[] {
    if (!deck || !Array.isArray(deck.slides)) return [];
    const out: string[] = [];
    for (const slide of deck.slides) {
        for (const block of slide.blocks) blockConcepts(block, out, extra);
    }
    return out;
}

/** Unique icon names the deck references, built-in ones plus `extra`. */
export function collectDeckIconConcepts(deck: SlideDeckIr | null | undefined, extra?: ReadonlySet<string>): string[] {
    return Array.from(new Set(collectDeckIconPlacements(deck, extra)));
}
