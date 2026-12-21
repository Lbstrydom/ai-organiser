/**
 * House-style code checks on the IR (plan §3 R10, §6 status colours). No DOM, no model.
 * - `V-EMPHASIS` (R10): a chart uses at most one emphasis colour; the rest stay neutral.
 * - `STATUS-CONTRADICTION`: a status card whose own words name a different status
 *   ("on track" on an off-track mark).
 * Both run only with `statusColours` (the house-colour member) on, and start in shadow (O8). Never throws: a failure is logged and yields no findings.
 */
import { logger } from '../../utils/logger';
import type { Finding } from './findings';
import type { PlanMode, PresentationFeaturePolicy } from './featurePolicy';
import type { SlideDeckIr } from './slideIr';
import { codeFinding } from './slideDefects';
import { STATUS_WORDS, statusLabel, type StatusWord } from './patternBlocks';
import synonymsJson from './data/status-synonyms.json';

const SYNONYMS = (synonymsJson as { synonyms: Record<StatusWord, string[]> }).synonyms;
/** A grey (equal channels; IR colours are 6-digit hex) is neutral, never an emphasis. */
function isNeutral(h: string): boolean {
    return h.slice(0, 2) === h.slice(2, 4) && h.slice(2, 4) === h.slice(4, 6);
}

const NEGATORS = /\b(?:not|no|never|isn't|aren't|wasn't|no longer)\s+(?:\w+\s+)?$/i;

/** The statuses a text names, skipping negated mentions ("not on track"). */
function statusesNamed(text: string): Set<StatusWord> {
    const out = new Set<StatusWord>();
    const lower = ` ${text.toLowerCase()} `;
    for (const s of STATUS_WORDS) {
        for (const phrase of SYNONYMS[s] ?? []) {
            const re = new RegExp(`(^|[^\\p{L}])${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[^\\p{L}]|$)`, 'giu');
            for (const m of lower.matchAll(re)) {
                const before = lower.slice(0, (m.index ?? 0) + m[1].length);
                if (!NEGATORS.test(before)) out.add(s);
            }
        }
    }
    return out;
}

export interface HouseRuleOptions {
    readonly policy: PresentationFeaturePolicy;
    readonly path?: PlanMode;
}

export function runHouseRules(deck: SlideDeckIr, opts: HouseRuleOptions): Finding[] {
    const path = opts.path ?? 'storyline';
    const out: Finding[] = [];
    if (!opts.policy.statusColours) return out;
    try {
        deck.slides.forEach((slide) => {
            // Two-column children are checked like top-level blocks, at their own path.
            const leaves = slide.blocks.flatMap((b, bi) => b.kind === 'two-column'
                ? [...b.left.map((x, i) => ({ b: x, at: `${bi}.left.${i}` })), ...b.right.map((x, i) => ({ b: x, at: `${bi}.right.${i}` }))]
                : [{ b, at: String(bi) }]);
            leaves.forEach(({ b, at: bi }) => {
                if (b.kind === 'bar-chart') {
                    const accents = new Set(b.bars.map((x) => x.color?.replace('#', '').toLowerCase()).filter((c): c is string => !!c && !isNeutral(c)));
                    if (accents.size > 1) {
                        out.push(codeFinding('V-EMPHASIS', `V-EMPHASIS:${slide.id}:${bi}`, { slideId: slide.id, path: `blocks.${bi}` }, 'ir-text', `The chart uses ${accents.size} emphasis colours; use one and keep the rest neutral.`, path));
                    }
                }
                if (b.kind === 'pattern' && b.pattern === 'status-cards' && Array.isArray(b.cards)) {
                    (b.cards as { title?: unknown; status?: unknown; note?: unknown }[]).forEach((c, ci) => {
                        if (typeof c.status !== 'string' || !(STATUS_WORDS as readonly string[]).includes(c.status)) return;
                        const words = [c.title, c.note].filter((t): t is string => typeof t === 'string').join(' ');
                        const named = statusesNamed(words);
                        named.delete(c.status as StatusWord);
                        if (named.size === 0) return;
                        const other = [...named][0];
                        out.push(codeFinding('STATUS-CONTRADICTION', `STATUS-CONTRADICTION:${slide.id}:${bi}.${ci}`, { slideId: slide.id, path: `blocks.${bi}.cards.${ci}` },
                            'ir-text', `The card is marked "${statusLabel(c.status as StatusWord)}" but its words say "${statusLabel(other)}".`, path));
                    });
                }
            });
        });
    } catch (e) {
        logger.debug('Presentation', `house-rules-skipped: ${e instanceof Error ? e.message : String(e)}`);
        return [];
    }
    return out;
}
