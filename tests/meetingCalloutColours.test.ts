/**
 * Meeting-note callout colours must use Obsidian's own --callout-* variables.
 *
 * Obsidian changed the format --callout-color has to hold: older releases read it as an "r, g, b" triplet
 * (rgba(var(--callout-color), …)), 1.16 reads it as a full colour (color-mix(in oklch, var(--callout-color) …)).
 * A --color-*-rgb triplet is unreadable in 1.16, so every Classic and Topic card rendered with a dark border and
 * no tint. Obsidian's own --callout-default / -success / -warning / … always hold the format the running
 * release expects, so pointing at them works on both, back to minAppVersion.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const css = readFileSync(resolve(__dirname, '../styles.css'), 'utf8');
const renderer = readFileSync(resolve(__dirname, '../src/services/meetingPipeline/meetingNoteFormat.ts'), 'utf8');

/** Obsidian's callout colour variables (theme docs + app.css), present in every supported release. */
const OBSIDIAN_CALLOUT_VARS = new Set([
    'default', 'info', 'todo', 'summary', 'tip', 'success', 'question', 'warning',
    'fail', 'error', 'bug', 'example', 'quote', 'important',
]);

/** Every callout type the meeting renderer writes, read from its source so a new type is covered automatically. */
function renderedTypes(): string[] {
    const found = new Set<string>();
    for (const m of renderer.matchAll(/callout\('(aio-[a-z]+)'/g)) found.add(m[1]);
    for (const m of renderer.matchAll(/\[!(aio-[a-z]+)\]/g)) found.add(m[1]);
    return [...found].sort();
}

/** The last --callout-color declared for a meeting callout type (later rules win, as in the cascade). */
function colourFor(type: string): string | undefined {
    const strip = css.replace(/\/\*[\s\S]*?\*\//g, '');
    let value: string | undefined;
    for (const rule of strip.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const selectors = rule[1].split(',').map((s) => s.trim());
        if (!selectors.includes(`.ai-organiser-meeting .callout[data-callout="${type}"]`)) continue;
        const decl = /--callout-color\s*:\s*([^;]+);?/.exec(rule[2]);
        if (decl) value = decl[1].trim();
    }
    return value;
}

describe('meeting callout colours', () => {
    const types = renderedTypes();

    it('finds the callout types the renderer writes', () => {
        // Classic (5) + Topic cards (7 incl. the nested option card); a drop here means the source scan broke.
        expect(types).toEqual(expect.arrayContaining([
            'aio-purpose', 'aio-issue', 'aio-facts', 'aio-options', 'aio-next',
            'aio-decision', 'aio-risk', 'aio-figures', 'aio-sequence', 'aio-context', 'aio-quote', 'aio-option',
        ]));
    });

    it.each(types)('%s takes its colour from an Obsidian --callout-* variable', (type) => {
        const value = colourFor(type);
        expect(value, `${type} has no --callout-color rule`).toBeDefined();
        const m = /^var\(--callout-([a-z]+)\)$/.exec(value ?? '');
        expect(m, `${type}: ${value} is not var(--callout-…)`).not.toBeNull();
        expect(OBSIDIAN_CALLOUT_VARS.has(m?.[1] ?? '')).toBe(true);
    });

    it('no --callout-color in styles.css holds a --color-*-rgb triplet', () => {
        const strip = css.replace(/\/\*[\s\S]*?\*\//g, '');
        const offenders = [...strip.matchAll(/--callout-color\s*:\s*([^;}]+)/g)].map((m) => m[1].trim()).filter((v) => /-rgb\b/.test(v));
        expect(offenders).toEqual([]);
    });
});
