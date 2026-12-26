import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const css = fs.readFileSync(path.resolve(__dirname, '..', 'styles.css'), 'utf8').replace(/\r\n/g, '\n');

/** The value that wins for `property` among the rules whose selector is exactly `selector` (later rules win). */
function declared(selector: string, property: string): string {
    let value = '';
    for (const rule of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!rule[1].split(',').map(s => s.trim()).includes(selector)) continue;
        for (const line of rule[2].split(';')) {
            const at = line.indexOf(':');
            if (line.slice(0, at).trim() === property) value = line.slice(at + 1).trim();
        }
    }
    return value;
}

describe('windows stay readable on a phone', () => {
    it('never shrinks an explaining sentence', () => {
        expect(declared(":where([class*='ai-organiser-']) > .setting-item-description", 'flex-shrink')).toBe('0');
    });

    it('wraps the row of buttons in the diagram window', () => {
        expect(declared('.ai-organiser-mermaid-actions', 'flex-wrap')).toBe('wrap');
    });

    it.each([
        '.ai-organiser-multi-source-item-context',
        '.ai-organiser-multi-source-item-desc',
        '.ai-organiser-detected-badge',
        '.ai-organiser-multi-source-count-badge',
        '.ai-organiser-pres-create-hint',
        '.ai-organiser-pres-brand-hint',
        '.ai-organiser-pres-create-plan-desc',
        '.ai-organiser-chat-msg-time',
    ])('%s is at least 12 pixels', (selector) => {
        expect(declared(selector, 'font-size')).toBe('max(12px, var(--font-ui-smaller))');
    });

    it.each([
        '.ai-organiser-multi-source-item-context',
        '.ai-organiser-chat-msg-time',
        '.ai-organiser-resume-section-count',
        '.ai-organiser-pres-create-hint',
        '.ai-organiser-pres-brand-hint',
        '.ai-organiser-diff-line-unchanged',
    ])('%s does not use the pale text colour', (selector) => {
        expect(declared(selector, 'color')).toBe('var(--text-muted)');
    });

    it.each([
        '.ai-organiser-scope-card.selected',
        '.ai-organiser-pres-create-pill.is-active',
    ])('%s shows the choice with a frame, not white text on the accent colour', (selector) => {
        expect(declared(selector, 'color')).not.toBe('var(--text-on-accent)');
        expect(declared(selector, 'box-shadow')).toBe('inset 0 0 0 1px var(--interactive-accent)');
    });
});
