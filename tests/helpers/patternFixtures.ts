/**
 * Shared fixtures for the pattern renderer tests (vitest + the Playwright spec): the five review
 * cases per wave-1 pattern (typical, minimum, maximum, long labels, overfull) and a one-slide deck.
 */
import { IR_SCHEMA_VERSION_PATTERNS, type SlideDeckIr } from '../../src/services/presentationIr/slideIr';
import type { PatternId } from '../../src/services/presentationIr/patternBlocks';

export const T = (text: string) => ({ text });
const many = <X,>(n: number, f: (i: number) => X): X[] => Array.from({ length: n }, (_, i) => f(i));
/** Text with markup characters, so escaping is exercised by every pattern. */
const tx = (label: string, i: number) => `${label} ${i + 1} R&D <x>`;
const LONG = (label: string, n = 400) => `${label} ${'word '.repeat(Math.ceil(n / 5))}`.slice(0, n).trim();

export type Variant = 'typical' | 'min' | 'max' | 'long' | 'overfull';
export type Raw = Record<string, unknown>;

/** The five review cases for each pattern (plan §6.1). */
export function fixture(p: PatternId, v: Variant): Raw {
    const k = { kind: 'pattern', pattern: p };
    const s = (label: string, i: number, long = false) => T(long ? LONG(`${label}${i}`, v === 'overfull' ? 400 : 70) : tx(label, i));
    const long = v === 'long' || v === 'overfull';
    switch (p) {
        case 'key-figure':
            return { ...k, figure: { value: T(v === 'overfull' ? '1'.repeat(60) : '€12.4M'), label: s('Revenue', 0, long) },
                lines: many(v === 'min' ? 0 : v === 'max' ? 3 : 2, (i) => s('Line', i, long)) };
        case 'kpi-row': {
            const n = v === 'min' ? 3 : v === 'max' ? 5 : 4;
            return { ...k, tiles: many(n, (i) => ({
                value: T(v === 'overfull' ? '9'.repeat(20) : `${40 + i}%`), label: s('Metric', i, long),
                ...(v === 'min' ? {} : { delta: T(`+${i + 1}.5 pts vs plan`), direction: (['up', 'down', 'flat'] as const)[i % 3] }),
            })) };
        }
        case 'chevron-process': {
            const n = v === 'min' ? 3 : v === 'max' ? 6 : 4;
            return { ...k, steps: many(n, (i) => ({
                label: v === 'overfull' ? T(LONG(`Step${i}`, 90)) : s('Step', i, v === 'long'),
                ...(v === 'min' ? {} : { detail: s('Detail', i, long) }),
            })) };
        }
        case 'from-to': {
            const n = v === 'min' ? 2 : v === 'max' ? 5 : 3;
            return { ...k, ...(v === 'min' ? {} : { header: { from: T('Today'), to: T('Target') } }),
                rows: many(n, (i) => ({ from: s('From', i, long), to: s('To', i, long) })) };
        }
        case 'status-cards': {
            const n = v === 'min' ? 2 : v === 'max' || v === 'overfull' ? 6 : 4;
            const st = ['on-track', 'at-risk', 'off-track', 'done', 'not-started'] as const;
            return { ...k, cards: many(n, (i) => ({
                title: s('Workstream', i, long), ...(i === 1 && v !== 'max' ? {} : { status: st[i % 5] }),
                ...(v === 'min' && i === 0 ? {} : { note: s('Note', i, long) }),
            })) };
        }
        case 'comparison-columns': {
            const o = v === 'min' ? 2 : v === 'max' ? 4 : 3; const a = v === 'min' ? 2 : v === 'max' || v === 'overfull' ? 6 : 4;
            return { ...k, options: many(o, (i) => s('Option', i, v === 'long')),
                attributes: many(a, (r) => ({ label: s('Attribute', r, long), cells: many(o, (c) => s(`Cell${r}-`, c, long)) })) };
        }
        case 'options-recommendation': {
            const o = v === 'min' ? 2 : v === 'max' || v === 'overfull' ? 4 : 3;
            return { ...k, options: many(o, (i) => ({
                name: s('Option', i, v === 'long'), recommended: i === 1,
                points: many(v === 'min' ? 1 : 3, (j) => s(`Point${i}-`, j, long)),
            })), ...(v === 'min' ? {} : { rationale: s('Rationale', 0, long) }) };
        }
        case 'pros-cons': {
            const n = v === 'min' ? 1 : 5;
            return { ...k, ...(v === 'min' ? {} : { subject: s('Subject', 0, v === 'long') }),
                pros: many(n, (i) => s('Pro', i, long)), cons: many(v === 'typical' ? 3 : n, (i) => s('Con', i, long)) };
        }
        case 'next-steps': {
            const n = v === 'min' ? 2 : v === 'max' || v === 'overfull' ? 7 : 4;
            return { ...k, steps: many(n, (i) => ({
                action: s('Action', i, long),
                ...(v === 'min' ? {} : { owner: T(`Owner ${i + 1}`), date: T(`2027-0${(i % 9) + 1}-15`) }),
            })) };
        }
        case 'before-after': {
            const n = v === 'min' ? 1 : v === 'max' || v === 'overfull' ? 5 : 3;
            return { ...k, ...(v === 'min' ? {} : { header: { before: s('Old way', 0, v === 'long'), after: s('New way', 0, v === 'long') } }),
                before: many(n, (i) => s('Before', i, long)), after: many(v === 'typical' ? 2 : n, (i) => s('After', i, long)) };
        }
        case 'agenda': {
            const n = v === 'min' ? 3 : v === 'max' || v === 'overfull' ? 8 : 5;
            return { ...k, sections: many(n, (i) => ({ title: s('Section', i, long), ...(i === 1 ? { current: true } : {}) })) };
        }
        case 'quote': {
            // A quote is capped at 240 characters by its schema, below what the slot holds: "overfull" is the fullest content.
            const n = v === 'min' ? 1 : 2;
            const body = (i: number): string => (v === 'overfull' ? LONG(`Said${i}`, 240) : v === 'long' ? LONG(`Said${i}`, 160) : `Said ${i + 1} R&D <x> in two days`);
            return { ...k, quotes: many(n, (i) => ({ text: T(body(i)), ...(v === 'min' ? {} : { attribution: T(v === 'overfull' ? LONG(`Person${i}`, 60) : `Person ${i + 1}, Customer`) }) })) };
        }
        case 'risk-matrix': {
            const n = v === 'min' ? 2 : v === 'max' || v === 'overfull' ? 8 : 5;
            const lv = ['low', 'medium', 'high'] as const;
            return { ...k, risks: many(n, (i) => ({ label: v === 'overfull' ? T(LONG(`Risk${i}`, 400)) : s('Risk', i, v === 'long'), likelihood: lv[i % 3], impact: lv[(i * 2 + 1) % 3] })) };
        }
    }
}

export const VARIANTS: Variant[] = ['typical', 'min', 'max', 'long', 'overfull'];


export function deckOf(block: Raw, schemaVersion = IR_SCHEMA_VERSION_PATTERNS): SlideDeckIr {
    return { schemaVersion, title: 'T', slides: [{ id: 'p', type: 'content', title: 'Pattern', blocks: [block] }] } as unknown as SlideDeckIr;
}
