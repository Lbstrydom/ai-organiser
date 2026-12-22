import { describe, expect, it } from 'vitest';
import { bindLayoutAs, compatibleLayouts, deriveBindings } from '../src/services/slideTemplate/templateDeriver';
import { scanTemplate } from '../src/services/slideTemplate/templateScanner';
import { checkBindings, layoutLabel, parseTemplateProfile } from '../src/services/slideTemplate/templateTypes';
import { buildTemplate, layoutPath, parseXml, scannedProfile, type LayoutSpec } from './helpers/slideTemplateFixture';

async function inspect(layouts?: LayoutSpec[], secondMaster = false) {
    const r = await scanTemplate(await buildTemplate({ layouts, secondMaster }), { parseXml });
    if (!r.ok) throw new Error(r.error);
    return r.value;
}

describe('deriveBindings', () => {
    it('matches every archetype of a typical template to the right layout and roles', async () => {
        const d = deriveBindings(await inspect());
        if (!d.ok) throw new Error(d.error);
        const b = d.value.bindings;
        expect(b['title-slide']).toMatchObject({ layoutPath: layoutPath(1), slots: { title: 'ctrTitle:-', subtitle: 'subTitle:1', caption: 'body:13' } });
        expect(b['content-slide']).toMatchObject({ layoutPath: layoutPath(2), slots: { title: 'title:-', body: 'obj:10' } });
        expect(b['content-subtitle']).toMatchObject({ layoutPath: layoutPath(3), slots: { title: 'title:-', subtitle: 'body:14', body: 'obj:15' } });
        expect(b['content-two-column']).toMatchObject({ layoutPath: layoutPath(4), slots: { 'body-left': 'obj:1', 'body-right': 'obj:2' } });
        expect(b['section-divider']).toMatchObject({ layoutPath: layoutPath(5), slots: { title: 'title:-', subtitle: 'body:13' } });
        expect(b['end-slide']).toMatchObject({ layoutPath: layoutPath(6), slots: {} });
    });

    it('marks the cover and every optional match for review, not the plain content layout', async () => {
        const d = deriveBindings(await inspect());
        if (!d.ok) throw new Error(d.error);
        const guessed = d.value.review.filter((r) => r.reason === 'archetype-guess').map((r) => r.archetype);
        expect(guessed).toEqual(expect.arrayContaining(['title-slide', 'section-divider', 'content-subtitle', 'content-two-column', 'end-slide']));
        expect(guessed).not.toContain('content-slide');
    });

    it('falls back to the largest body and says so', async () => {
        const d = deriveBindings(await inspect([
            { name: 'Cover', placeholders: [{ type: 'ctrTitle', name: 'T', at: [1, 1, 10, 1] }, { type: 'subTitle', idx: 1, name: 'S', at: [1, 3, 10, 1] }] },
            { name: 'Busy', placeholders: [{ type: 'title', name: 'T' }, { idx: 1, name: 'Small', at: [0.6, 1.5, 4, 2] }, { idx: 2, name: 'Big', at: [5, 1.5, 7, 5] }, { type: 'pic', idx: 3, name: 'P', at: [0.6, 4, 3, 2] }] },
        ]));
        if (!d.ok) throw new Error(d.error);
        expect(d.value.bindings['content-slide']?.slots.body).toBe('obj:2');
        expect(d.value.review).toContainEqual({ archetype: 'content-slide', layoutPath: layoutPath(2), reason: 'ambiguous-body' });
    });

    it('uses a plain title layout as the cover when there is no centred title', async () => {
        const d = deriveBindings(await inspect([
            { name: 'Title only', placeholders: [{ type: 'title', name: 'T', at: [1, 3, 11, 1.2] }] },
            { name: 'Content', placeholders: [{ type: 'title', name: 'T' }, { idx: 10, name: 'C', at: [0.6, 1.5, 12, 5] }] },
        ]));
        if (!d.ok) throw new Error(d.error);
        expect(d.value.bindings['title-slide']?.layoutPath).toBe(layoutPath(1));
    });

    it('refuses a template with no content-capable layout', async () => {
        const d = deriveBindings(await inspect([{ name: 'Cover', placeholders: [{ type: 'ctrTitle', name: 'T', at: [1, 1, 10, 1] }, { type: 'subTitle', idx: 1, name: 'S', at: [1, 3, 10, 1] }] }]));
        expect(d).toEqual({ ok: false, error: 'slide-template-no-layouts' });
    });

    it('drops an optional match that is too small to use', async () => {
        const d = deriveBindings(await inspect([
            { name: 'Cover', placeholders: [{ type: 'ctrTitle', name: 'T', at: [1, 1, 10, 1] }, { type: 'subTitle', idx: 1, name: 'S', at: [1, 3, 10, 1] }] },
            { name: 'Content', placeholders: [{ type: 'title', name: 'T' }, { idx: 10, name: 'C', at: [0.6, 1.5, 12, 5] }] },
            { name: 'Narrow columns', placeholders: [{ type: 'title', name: 'T' }, { idx: 1, name: 'L', at: [0.6, 1.5, 0.8, 5] }, { idx: 2, name: 'R', at: [2, 1.5, 0.8, 5] }] },
        ]));
        if (!d.ok) throw new Error(d.error);
        expect(d.value.bindings['content-two-column']).toBeUndefined();
    });

    it('drops an optional layout under a master with another theme (D11)', async () => {
        const d = deriveBindings(await inspect([
            { name: 'Cover', placeholders: [{ type: 'ctrTitle', name: 'T', at: [1, 1, 10, 1] }, { type: 'subTitle', idx: 1, name: 'S', at: [1, 3, 10, 1] }] },
            { name: 'Content', placeholders: [{ type: 'title', name: 'T' }, { idx: 10, name: 'C', at: [0.6, 1.5, 12, 5] }] },
        ], true));
        if (!d.ok) throw new Error(d.error);
        expect(Object.values(d.value.bindings).map((b) => b?.layoutPath)).not.toContain(layoutPath(3));
    });
});

describe('hand-picked layouts', () => {
    it('binds any layout that has the roles, whatever its name, and offers only those', async () => {
        const t = await inspect();
        expect(bindLayoutAs('section-divider', t.layouts[0])).toMatchObject({ slots: { title: 'ctrTitle:-' } });
        expect(bindLayoutAs('content-slide', t.layouts[5])).toBeNull();
        expect(compatibleLayouts('content-two-column', t).map((l) => l.name)).toEqual(['Two columns']);
        expect(compatibleLayouts('end-slide', t).map((l) => l.name)).toContain('End');
    });

    it('labels layouts that share a name by master or position (D9)', async () => {
        const t = await inspect([
            { name: 'Content', placeholders: [{ type: 'title', name: 'T' }] },
            { name: 'Content', placeholders: [{ type: 'title', name: 'T' }] },
        ]);
        expect(t.layouts.map((l) => layoutLabel(t, l))).toEqual(['Content (1)', 'Content (2)']);
    });
});

describe('profile', () => {
    it('round-trips through the schema and refuses another version', async () => {
        const { profile, inspection } = await scannedProfile();
        expect(parseTemplateProfile(JSON.parse(JSON.stringify(profile)))).toEqual({ ok: true, value: profile });
        expect(parseTemplateProfile({ ...profile, schemaVersion: 2 })).toEqual({ ok: false, error: 'slide-template-not-confirmed' });
        const { ['content-slide']: _drop, ...rest } = profile.bindings;
        void _drop;
        expect(parseTemplateProfile({ ...profile, bindings: rest })).toEqual({ ok: false, error: 'slide-template-not-confirmed' });
        expect(checkBindings(profile.bindings, inspection)).toEqual({});
    });

    it('reports a binding to a placeholder the layout does not have', async () => {
        const { profile, inspection } = await scannedProfile();
        const bad = { ...profile.bindings, 'content-slide': { ...profile.bindings['content-slide']!, slots: { title: 'title:-', body: 'obj:99' } } };
        expect(checkBindings(bad, inspection)['content-slide']).toContain('unknown-placeholder');
    });
});

describe('only usable candidates are chosen', () => {
    const cover = { name: 'Cover', placeholders: [{ type: 'ctrTitle', name: 'T', at: [1, 1, 10, 1] as [number, number, number, number] }, { type: 'subTitle', idx: 1, name: 'S', at: [1, 3, 10, 1] as [number, number, number, number] }] };

    it('skips a content layout too narrow to use and takes the next one', async () => {
        const d = deriveBindings(await inspect([
            cover,
            { name: 'Narrow', placeholders: [{ type: 'title', name: 'T' }, { idx: 10, name: 'C', at: [0.6, 1.5, 0.8, 5] }] },
            { name: 'Wide', placeholders: [{ type: 'title', name: 'T' }, { idx: 10, name: 'C', at: [0.6, 1.5, 12, 5] }] },
        ]));
        if (!d.ok) throw new Error(d.error);
        expect(d.value.bindings['content-slide']?.layoutPath).toBe(layoutPath(3));
    });

    it('takes a later usable two-column layout when the first is too narrow', async () => {
        const d = deriveBindings(await inspect([
            cover,
            { name: 'Content', placeholders: [{ type: 'title', name: 'T' }, { idx: 10, name: 'C', at: [0.6, 1.5, 12, 5] }] },
            { name: 'Narrow columns', placeholders: [{ type: 'title', name: 'T' }, { idx: 1, name: 'L', at: [0.6, 1.5, 0.8, 5] }, { idx: 2, name: 'R', at: [2, 1.5, 0.8, 5] }] },
            { name: 'Wide columns', placeholders: [{ type: 'title', name: 'T' }, { idx: 1, name: 'L', at: [0.6, 1.5, 5.9, 5] }, { idx: 2, name: 'R', at: [6.8, 1.5, 5.9, 5] }] },
        ]));
        if (!d.ok) throw new Error(d.error);
        expect(d.value.bindings['content-two-column']?.layoutPath).toBe(layoutPath(4));
    });

    it('refuses when every content candidate is unusable', async () => {
        const d = deriveBindings(await inspect([cover, { name: 'Narrow', placeholders: [{ type: 'title', name: 'T' }, { idx: 10, name: 'C', at: [0.6, 1.5, 0.8, 5] }] }]));
        expect(d).toEqual({ ok: false, error: 'slide-template-no-layouts' });
    });

    it('does not offer a content layout as a divider or a cover by hand', async () => {
        const t = await inspect();
        const content = t.layouts[1];
        expect(bindLayoutAs('section-divider', content)).toBeNull();
        expect(bindLayoutAs('title-slide', content)).toBeNull();
        expect(bindLayoutAs('end-slide', content)).toBeNull();
        expect(compatibleLayouts('section-divider', t).map((l) => l.name)).not.toContain('Content');
    });
});
