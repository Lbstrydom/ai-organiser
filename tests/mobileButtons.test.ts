import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';

describe('buttons on a phone', () => {
    it('one rule gives every plugin button a 44 px height, the people chips included', () => {
        const css = readFileSync('styles.css', 'utf8');
        const rule = /\.is-mobile \[class\*="ai-organiser-"\] button[^{]*\{[^}]*min-height:\s*44px/;
        expect(rule.test(css)).toBe(true);
        expect(/\.is-mobile \.ai-organiser-names-chips button[^{]*\{[^}]*min-height:\s*44px/.test(css) || /\.is-mobile \.ai-organiser-names-chips button,?[^{]*\{[^}]*min-height:\s*44px/.test(css)).toBe(true);
    });
});
