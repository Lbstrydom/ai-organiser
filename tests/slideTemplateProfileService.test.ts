import { describe, expect, it, vi } from 'vitest';
import { confirmedProfile, TemplateProfileService, type TemplateFilePort } from '../src/services/slideTemplate/templateProfileService';
import { migrateOldSettings, DEFAULT_SETTINGS } from '../src/core/settings';
import { buildTemplate, xmlPorts } from './helpers/slideTemplateFixture';

function files(store: Map<string, { bytes: Uint8Array; mtime: number }>): TemplateFilePort & { reads: number } {
    const port = {
        reads: 0,
        stat: (p: string) => { const f = store.get(p); return f ? { mtime: f.mtime, size: f.bytes.length } : null; },
        read: async (p: string) => { port.reads++; const f = store.get(p); return f ? f.bytes.slice().buffer : null; },
    };
    return port;
}

const PATH = 'Brand/house.potx';

async function confirmed() {
    const store = new Map([[PATH, { bytes: await buildTemplate({ potx: true }), mtime: 1 }]]);
    const port = files(store);
    const svc = new TemplateProfileService(port, xmlPorts);
    const scanned = await svc.scan(PATH);
    if (!scanned.ok) throw new Error(scanned.error);
    const profile = confirmedProfile(scanned.value, scanned.value.derivation.bindings, new Date('2026-12-22T10:00:00Z'));
    return { store, port, svc, scanned: scanned.value, settings: { slideTemplateEnabled: true, slideTemplatePath: PATH, slideTemplateProfile: profile } };
}

describe('TemplateProfileService', () => {
    it('is off unless the switch is on and the deck is on-brand', async () => {
        const { svc, settings } = await confirmed();
        expect(await svc.loadActive({ ...settings, slideTemplateEnabled: false }, true)).toEqual({ ok: true, value: null });
        expect(await svc.loadActive(settings, false)).toEqual({ ok: true, value: null });
    });

    it('hands the export the confirmed template, re-reading the bytes every time', async () => {
        const { svc, settings, port } = await confirmed();
        const before = port.reads;
        const r = await svc.loadActive(settings, true);
        if (!r.ok || !r.value) throw new Error('expected a template');
        expect(r.value.profile.path).toBe(PATH);
        expect(r.value.inspection.layouts.length).toBeGreaterThan(0);
        expect(port.reads).toBe(before + 1);
    });

    it('refuses a file that changed since it was confirmed', async () => {
        const { svc, settings, store } = await confirmed();
        store.set(PATH, { bytes: await buildTemplate(), mtime: 2 });
        expect(await svc.loadActive(settings, true)).toEqual({ ok: false, error: 'slide-template-changed' });
    });

    it('refuses a profile confirmed for another path, an unconfirmed one and a missing file', async () => {
        const { svc, settings, store } = await confirmed();
        expect(await svc.loadActive({ ...settings, slideTemplatePath: 'Brand/other.potx' }, true)).toEqual({ ok: false, error: 'slide-template-changed' });
        expect(await svc.loadActive({ ...settings, slideTemplateProfile: null }, true)).toEqual({ ok: false, error: 'slide-template-not-confirmed' });
        expect(await svc.loadActive({ ...settings, slideTemplatePath: '' }, true)).toEqual({ ok: false, error: 'slide-template-missing' });
        store.delete(PATH);
        expect(await svc.loadActive(settings, true)).toEqual({ ok: false, error: 'slide-template-missing' });
    });

    it('caches one scan per file version', async () => {
        const { svc, port, store } = await confirmed();
        const reads = port.reads;
        expect((await svc.scan(PATH)).ok).toBe(true);
        expect(port.reads).toBe(reads);
        store.set(PATH, { bytes: store.get(PATH)!.bytes, mtime: 5 });
        expect(svc.cached(PATH)).toBeNull();
        expect((await svc.scan(PATH)).ok).toBe(true);
        expect(port.reads).toBe(reads + 1);
    });

    it('refuses files that are not templates without reading them', async () => {
        const { svc } = await confirmed();
        expect(await svc.scan('Brand/notes.md')).toEqual({ ok: false, error: 'slide-template-unreadable' });
    });
});

describe('settings', () => {
    it('starts off with nothing chosen', () => {
        expect(DEFAULT_SETTINGS.slideTemplateEnabled).toBe(false);
        expect(DEFAULT_SETTINGS.slideTemplatePath).toBe('');
        expect(DEFAULT_SETTINGS.slideTemplateProfile).toBeNull();
    });

    it('drops a stored profile its reader refuses, and keeps a valid one', async () => {
        const { settings } = await confirmed();
        expect(migrateOldSettings({ slideTemplateProfile: { schemaVersion: 2 } })?.slideTemplateProfile).toBeNull();
        expect(migrateOldSettings({ slideTemplateProfile: settings.slideTemplateProfile })?.slideTemplateProfile).toEqual(settings.slideTemplateProfile);
        expect(migrateOldSettings({})).not.toHaveProperty('slideTemplateProfile');
    });
});

describe('TemplateProfileService reads', () => {
    it('refuses a file over the size limit before reading or hashing it', async () => {
        const { svc, settings, port, store } = await confirmed();
        const huge = { stat: () => ({ mtime: 3, size: 101 * 1024 * 1024 }), read: async () => { port.reads++; return new ArrayBuffer(8); } };
        const big = new TemplateProfileService(huge, xmlPorts);
        const before = port.reads;
        expect(await big.scan(PATH)).toEqual({ ok: false, error: 'slide-template-too-large' });
        expect(await big.loadActive(settings, true)).toEqual({ ok: false, error: 'slide-template-too-large' });
        expect(port.reads).toBe(before);
        expect(store.size).toBe(1);
        void svc;
    });

    it('hands the export the exact confirmed bytes and caches the inspection after a cold load', async () => {
        const { settings, store, scanned } = await confirmed();
        const cold = new TemplateProfileService(files(store), xmlPorts);
        const r = await cold.loadActive(settings, true);
        if (!r.ok || !r.value) throw new Error('expected a template');
        expect(Array.from(r.value.bytes)).toEqual(Array.from(store.get(PATH)!.bytes));
        expect(r.value.profile).toEqual(settings.slideTemplateProfile);
        expect(r.value.inspection).toEqual(scanned.inspection);
        expect(cold.cached(PATH)?.sha256).toBe(scanned.sha256);
    });
});

describe('confirming a review', () => {
    function host(chosen: { path: string; generation: number }, save: () => Promise<void> = async () => undefined) {
        const h = {
            profile: null as unknown,
            saves: 0,
            current: () => chosen,
            getProfile: () => h.profile as never,
            setProfile: (p: unknown) => { h.profile = p; },
            save: async () => { h.saves++; await save(); },
            now: () => new Date('2026-12-22T12:00:00Z'),
        };
        return h;
    }

    it('saves nothing when the chosen file changes while the file is re-read', async () => {
        const { svc, scanned } = await confirmed();
        const chosen = { path: PATH, generation: 1 };
        const h = host(chosen);
        const origScan = svc.scan.bind(svc);
        svc.scan = async (p: string) => { const r = await origScan(p); chosen.generation = 2; return r; };
        const r = await svc.confirm({ path: PATH, sha: scanned.sha256, generation: 1 }, scanned.derivation.bindings, h);
        expect(r).toEqual({ ok: false, error: 'slide-template-changed' });
        expect(h.profile).toBeNull();
        expect(h.saves).toBe(0);
    });

    it('runs one confirmation at a time across windows', async () => {
        const { svc, scanned } = await confirmed();
        const order: string[] = [];
        let release: () => void = () => undefined;
        const gate = new Promise<void>((r) => { release = r; });
        const h1 = host({ path: PATH, generation: 1 }, async () => { order.push('save1-start'); await gate; order.push('save1-end'); });
        const h2 = host({ path: PATH, generation: 1 }, async () => { order.push('save2'); });
        const target = { path: PATH, sha: scanned.sha256, generation: 1 };
        const a = svc.confirm(target, scanned.derivation.bindings, h1);
        const b = svc.confirm(target, scanned.derivation.bindings, h2);
        // Wait for the first save to start (the confirm re-reads and hashes the file first; slow runners take longer),
        // then give the second window time to run if the lock were missing.
        await vi.waitFor(() => expect(order.length).toBeGreaterThan(0), { timeout: 5000 });
        await new Promise((r) => setTimeout(r, 50));
        expect(order).toEqual(['save1-start']);
        release();
        expect((await a).ok).toBe(true);
        expect((await b).ok).toBe(true);
        expect(order).toEqual(['save1-start', 'save1-end', 'save2']);
    });

    it('refuses layout choices that cannot be used, and keeps the profile that was there', async () => {
        const { svc, scanned } = await confirmed();
        const h = host({ path: PATH, generation: 1 });
        const previous = { marker: 'old' };
        h.profile = previous;
        const target = { path: PATH, sha: scanned.sha256, generation: 1 };
        expect(await svc.confirm(target, {}, h)).toEqual({ ok: false, error: 'slide-template-not-confirmed' });
        const content = scanned.derivation.bindings['content-slide']!;
        const broken = { ...scanned.derivation.bindings, 'end-slide': { ...content, slots: { title: 'nope:99' } } };
        expect(await svc.confirm(target, broken, h)).toEqual({ ok: false, error: 'slide-template-not-confirmed' });
        expect(h.profile).toBe(previous);
        expect(h.saves).toBe(0);
    });

    it('puts the previous profile back when saving fails', async () => {
        const { svc, scanned } = await confirmed();
        const h = host({ path: PATH, generation: 1 }, async () => { throw new Error('disk'); });
        const previous = { marker: 'old' };
        h.profile = previous;
        const r = await svc.confirm({ path: PATH, sha: scanned.sha256, generation: 1 }, scanned.derivation.bindings, h);
        expect(r).toEqual({ ok: false, error: 'save-failed' });
        expect(h.profile).toBe(previous);
    });
});
