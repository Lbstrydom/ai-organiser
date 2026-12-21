// @vitest-environment jsdom
// jsdom has no layout: it proves only the marker plumbing, the byte-identical-off path and the
// "never throws / unavailable" paths. The real checks are proven in Chromium: tests/e2e/renderChecks.spec.ts.
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { renderDeckToHtml } from '../src/services/presentationIr/irToHtml';
import { runRenderChecks } from '../src/services/presentationIr/renderChecks';
import { sanitizePresentation } from '../src/services/chat/presentationSanitizer';
import { resolveTheme } from '../src/services/export/exportTheme';
import { coffeeDeckIr } from './fixtures/coffeeDeckIr';

const theme = resolveTheme('navy-gold', '', '', 'Inter', 14);
const render = (opts?: { markers?: boolean }): string => {
    const r = renderDeckToHtml(coffeeDeckIr, theme, opts);
    if (!r.ok) throw new Error(r.error);
    return r.value.html;
};
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

describe('irToHtml markers', () => {
    it('is byte-identical when the option is absent, false, or undefined', () => {
        const base = render();
        expect(render({ markers: false })).toBe(base);
        expect(render({})).toBe(base);
        expect(base).not.toContain('data-aio-');
        expect(sha(base)).toBe(sha(render()));   // deterministic
    });

    it('markers on only ADD attributes: stripping them gives the off output', () => {
        const on = render({ markers: true });
        const stripped = on.replace(/ data-aio-(slide|role)="[^"]*"/g, '');
        expect(stripped).toBe(render());
    });

    it('stamps the slide id and the roles', () => {
        const on = render({ markers: true });
        for (const s of coffeeDeckIr.slides) expect(on).toContain(`data-aio-slide="${s.id}"`);
        expect(on).toContain('data-aio-role="title"');
        expect(on).toContain('data-aio-role="block"');
    });

    it('the markers survive the sanitizer', () => {
        const res = sanitizePresentation(render({ markers: true }));
        expect(res.html).toContain('data-aio-slide="s2"');
        expect(res.html).toContain('data-aio-role="title"');
        expect(res.html).toContain('data-aio-role="block"');
    });
});

describe('runRenderChecks without layout', () => {
    it('is unavailable (not a pass) when no slide carries a marker', () => {
        const doc = document.implementation.createHTMLDocument('x');
        expect(runRenderChecks({ doc })).toEqual({ outcome: 'unavailable', findings: [] });
    });

    it('is unavailable on a layout-less document (every slide is zero-size)', () => {
        const doc = document.implementation.createHTMLDocument('x');
        doc.body.innerHTML = sanitizePresentation(render({ markers: true })).html;
        const r = runRenderChecks({ doc, minFontPx: { title: 10 } });
        expect(r.outcome).toBe('unavailable');
        expect(r.findings).toEqual([]);
        expect(r.unmeasured?.length).toBe(coffeeDeckIr.slides.length);
    });

    it('never throws on a hostile document', () => {
        const bad = { querySelectorAll: () => { throw new Error('boom'); } } as unknown as Document;
        expect(runRenderChecks({ doc: bad })).toEqual({ outcome: 'unavailable', findings: [] });
    });
});
