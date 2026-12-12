/** Every continuously animated selector is covered by the reduced-motion block, and the modal floors fit a narrow screen. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const css = readFileSync(resolve(__dirname, '..', 'styles.css'), 'utf8');

function blockAt(text: string, openIdx: number): string {
    let depth = 0;
    for (let i = openIdx; i < text.length; i++) {
        if (text[i] === '{') depth++;
        else if (text[i] === '}' && --depth === 0) return text.slice(openIdx + 1, i);
    }
    throw new Error('unbalanced css');
}

const mediaStart = css.indexOf('@media (prefers-reduced-motion: reduce)');
const reduced = blockAt(css, css.indexOf('{', mediaStart));
const outside = css.slice(0, mediaStart) + css.slice(mediaStart + reduced.length + 60);
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Selector -> declarations, for the rules inside the reduced-motion block. */
function reducedRules(): Map<string, string> {
    const map = new Map<string, string>();
    const re = /([^{}]+)\{([^{}]*)\}/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(reduced))) for (const sel of m[1].split(',')) map.set(norm(sel), m[2]);
    return map;
}
/** Effective: the animation is switched off, or replaced by a rotation of 3 s or longer (a spinner stays a spinner, slowly). */
function stopsAnimation(decl: string): boolean {
    if (/animation\s*:\s*none/.test(decl)) return true;
    const slow = /animation\s*:[^;]*?(\d+(?:\.\d+)?)s/.exec(decl);
    return slow !== null && Number(slow[1]) >= 3;
}

/** Rules outside the reduced-motion block that animate without end. */
function animatedSelectors(): string[] {
    const out: string[] = [];
    const re = /([^{}]+)\{([^{}]*)\}/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(outside))) {
        if (/animation\s*:[^;]*infinite/.test(m[2])) {
            for (const sel of m[1].split(',')) out.push(norm(sel.replace(/\/\*[\s\S]*?\*\//g, '')));
        }
    }
    return out;
}

describe('reduced motion coverage', () => {
    const selectors = animatedSelectors();
    const covered = new Set(reduced.split(/[,{}]/).map((s) => norm(s)));

    it('finds the animated selectors (vacuous-pass guard)', () => {
        expect(selectors.length).toBeGreaterThan(8);
        expect(selectors).toContain('.ai-organiser-busy-indicator::before');
    });

    it('lists every infinitely animated selector in the reduced-motion block', () => {
        const missing = selectors.filter((s) => !covered.has(s));
        expect(missing).toEqual([]);
    });

    it('each listed selector really stops or slows its animation (not just named)', () => {
        const rules = reducedRules();
        const ineffective = selectors.filter((s) => !stopsAnimation(rules.get(s) ?? ''));
        expect(ineffective).toEqual([]);
    });

    it('stops the bottom-sheet slide with transition: none', () => {
        const decl = reducedRules().get('.ai-organiser-pres-narrow > .ai-organiser-pres-rail') ?? '';
        expect(decl).toMatch(/transition\s*:\s*none/);
    });

    it('the effectiveness check can fail (negative control)', () => {
        expect(stopsAnimation('animation: ai-organiser-spin 1s linear infinite;')).toBe(false);
        expect(stopsAnimation('animation: none;')).toBe(true);
    });
});

describe('viewport-safe floors', () => {
    it('no modal forces a pixel minimum wider than a phone', () => {
        expect(css).not.toMatch(/\.ai-organiser-(transcribe-only|audio-player)-modal\s*\{[^}]*min-width:\s*4\d\dpx/);
        expect(css).toMatch(/\.ai-organiser-audio-player-modal\s*\{\s*min-width:\s*min\(480px,\s*100%\)/);
    });
    it('the suggestion row wraps instead of overflowing', () => {
        expect(css).toMatch(/\.ai-organiser-suggestion-item \.setting-item\s*\{[^}]*flex-wrap:\s*wrap/);
    });
    it('the resizer stays inside the rail it is clipped by', () => {
        const rule = /\.ai-organiser-pres-resizer\s*\{([^}]*)\}/.exec(css);
        expect(rule).not.toBeNull();
        expect(rule![1]).not.toMatch(/translateX\(-50%\)/);
    });
});
