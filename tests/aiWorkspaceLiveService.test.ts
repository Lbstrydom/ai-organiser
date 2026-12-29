import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import * as os from 'node:os';
import { DEFAULT_SETTINGS, type AIOrganiserSettings } from '../src/core/settings';
import { ok, err } from '../src/core/result';
import { LivePackService, type LiveEnv } from '../src/services/aiWorkspaces/livePackService';
import type { IntentJournal, LiveDeps, LiveIntent } from '../src/services/aiWorkspaces/liveFileWriter';
import { localStorageMemory } from '../src/services/aiWorkspaces/liveMemory';
import type { PackInput, PackNote } from '../src/services/aiWorkspaces/contextPack';
import type { PackNotes } from '../src/services/aiWorkspaces/workspaceService';
import { emptyWorkspace, type WorkspaceRecord } from '../src/services/aiWorkspaces/workspaceRecord';

const ID = '3f2b8f4e-1c2d-4e5f-8a6b-7c8d9e0f1a2b';
const ME = '11111111-1111-4111-8111-111111111111';
const THEM = '22222222-2222-4222-8222-222222222222';
const deps = { fs, path, crypto } as unknown as LiveDeps;

interface World {
    env: LiveEnv;
    settings: AIOrganiserSettings;
    notes: Map<string, string>;
    shared: Set<string>;
    policy: { value: string };
    device: { value: string };
    journal: IntentJournal;
    hooks: { beforeCollect?: () => void };
    saves: number;
}

let tmp: string;
let drive: string;
let vault: string;
const fileName = 'Pkm - live pack.md';
const livePath = () => path.join(drive, fileName);

function world(): World {
    const settings: AIOrganiserSettings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
    settings.aiWorkspaceLiveFolder = drive;
    settings.aiWorkspaces = { [ID]: { ...emptyWorkspace(ID), contextSources: ['P/Reading.md', 'P/New.md'] } };
    const notes = new Map<string, string>([['P/Pkm.md', '# Pkm\n\nproject words\n'], ['P/Reading.md', 'reading words\n']]);
    const shared = new Set(['P/Pkm.md', 'P/Reading.md', 'P/New.md']);
    const policy = { value: 'a'.repeat(64) };
    const device = { value: ME };
    const map = new Map<string, LiveIntent>();
    const journal: IntentJournal = { get: (d) => map.get(d) ?? null, set: (d, i) => { map.set(d, i); }, clear: (d) => { map.delete(d); }, all: () => [...map.entries()] };
    const stored = new Map<string, string>();
    const memory = localStorageMemory((k) => JSON.parse(stored.get(k) ?? 'null') as unknown, (k, v) => { stored.set(k, JSON.stringify(v)); });
    const w: World = { settings, notes, shared, policy, device, journal, hooks: {}, saves: 0, env: undefined as unknown as LiveEnv };
    w.env = {
        settings: () => settings,
        saveConsent: async () => { w.saves++; },
        saveStatus: async () => undefined,
        featureOn: () => true,
        collectNotes: async (aioId) => {
            w.hooks.beforeCollect?.();
            // As the real reader does: a project never saved in the editor reads as an empty record.
            const record = settings.aiWorkspaces[aioId] ?? emptyWorkspace(aioId);
            const project = notes.get('P/Pkm.md');
            if (!record || project === undefined) return err('project-not-found');
            const sources: PackNote[] = [];
            const missing: string[] = [];
            for (const p of record.contextSources) { const t = notes.get(p); if (t !== undefined) sources.push({ path: p, text: t }); else missing.push(p); }
            return ok<PackNotes>({ record, project: { path: 'P/Pkm.md', text: project }, area: null, sources, missing });
        },
        packInput: async (aioId, n): Promise<PackInput> => ({
            vaultId: 'v', aioId, projectName: 'Pkm', project: n.project, sources: n.sources,
            reasonNotShareable: (p) => (shared.has(p) ? null : 'outside-allow-list'),
            resolveLink: () => null, linksOf: () => [], sharePolicyRevision: policy.value,
            ...(n.record.live ? { livePackName: n.record.live.fileName } : {}),
        }),
        sharePolicy: async () => policy.value,
        deviceId: () => device.value,
        deps: () => deps,
        vaultBase: () => vault,
        journal,
        memory,
        now: () => new Date('2026-11-07T10:00:00.000Z'),
    };
    return w;
}

async function turnOn(w: World, svc: LivePackService, ticked = ['P/Pkm.md', 'P/Reading.md']) {
    const review = await svc.prepareReview(ID);
    if (!review.ok) throw new Error(review.error);
    const preview = await svc.previewSelection(review.value, ticked);
    if (!preview.ok) throw new Error(preview.error);
    return { review: review.value, preview: preview.value, res: await svc.confirm(review.value, preview.value) };
}

beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aio-live-svc-')));
    drive = path.join(tmp, 'My Drive');
    vault = path.join(tmp, 'vault');
    fs.mkdirSync(drive);
    fs.mkdirSync(vault);
});
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

describe('turning the live pack on', () => {
    it('writes exactly the approved notes and records the approval', async () => {
        const w = world();
        const svc = new LivePackService(w.env);
        const { res } = await turnOn(w, svc);
        expect(res.ok && res.value.kind).toBe('written');
        const text = fs.readFileSync(livePath(), 'utf8');
        expect(text).toContain('project words');
        expect(text).toContain('reading words');
        const live = w.settings.aiWorkspaces[ID].live;
        expect(live).toMatchObject({ approvedSources: ['P/Pkm.md', 'P/Reading.md'], deviceId: ME, folder: drive, fileName, generation: 1 });
        expect(w.settings.aiWorkspaceLiveStatus[ID]).toMatchObject({ state: 'live' });
    });

    it('turns on for a project whose workspace was never saved (no stored record)', async () => {
        const w = world();
        w.settings.aiWorkspaces = {};
        const svc = new LivePackService(w.env);
        const { res } = await turnOn(w, svc, ['P/Pkm.md']);
        expect(res.ok && res.value.kind).toBe('written');
        expect(fs.readFileSync(livePath(), 'utf8')).toContain('project words');
        expect(w.settings.aiWorkspaces[ID]).toMatchObject({ anchorId: ID, contextSources: [], live: { approvedSources: ['P/Pkm.md'], generation: 1 } });
    });

    it('a stale review is refused: a source edited, the policy changed, or another approval in between', async () => {
        for (const change of ['edit', 'policy', 'generation'] as const) {
            const w = world();
            const svc = new LivePackService(w.env);
            const review = await svc.prepareReview(ID);
            const preview = review.ok ? await svc.previewSelection(review.value, ['P/Pkm.md']) : null;
            if (!review.ok || !preview?.ok) throw new Error('setup');
            if (change === 'edit') w.notes.set('P/Pkm.md', '# Pkm\n\nchanged\n');
            if (change === 'policy') w.policy.value = 'c'.repeat(64);
            if (change === 'generation') await svc.confirm(review.value, preview.value);
            expect(await svc.confirm(review.value, preview.value)).toEqual({ ok: false, error: 'pack-preview-stale' });
        }
    });

    it('a project note that may not be shared says so, instead of "paused"', async () => {
        const w = world();
        w.shared.delete('P/Pkm.md');
        const svc = new LivePackService(w.env);
        const review = await svc.prepareReview(ID);
        if (!review.ok) throw new Error(review.error);
        const preview = await svc.previewSelection(review.value, ['P/Reading.md']);
        expect(!preview.ok && preview.error).toBe('live-project-not-shared');
    });

    it('the preview reports the selected bytes, and the project note is required', async () => {
        const w = world();
        const svc = new LivePackService(w.env);
        const review = await svc.prepareReview(ID);
        if (!review.ok) throw new Error('setup');
        const small = await svc.previewSelection(review.value, ['P/Pkm.md']);
        const big = await svc.previewSelection(review.value, ['P/Pkm.md', 'P/Reading.md']);
        expect(small.ok && big.ok && small.value.digest !== big.value.digest && big.value.held.length === 0).toBe(true);
        expect(small.ok && small.value.held).toEqual(['P/Reading.md']);
        expect(await svc.previewSelection(review.value, ['P/Reading.md'])).toEqual({ ok: false, error: 'live-needs-review' });
    });

    it('a turn-off while a re-review is being confirmed wins', async () => {
        const w = world();
        const svc = new LivePackService(w.env);
        await turnOn(w, svc);
        const review = await svc.prepareReview(ID);
        const preview = review.ok ? await svc.previewSelection(review.value, ['P/Pkm.md']) : null;
        if (!review.ok || !preview?.ok) throw new Error('setup');
        let once = true;
        w.hooks.beforeCollect = () => { if (once) { once = false; void svc.turnOff(ID); } };
        expect(await svc.confirm(review.value, preview.value)).toEqual({ ok: false, error: 'pack-preview-stale' });
        w.hooks.beforeCollect = undefined;
        await svc.reconcile();
        expect(w.settings.aiWorkspaces[ID].live).toBeUndefined();
        expect(fs.readFileSync(livePath(), 'utf8')).toContain('aio-live-state: no-longer-shared');
    });

    it('an approval that could not be saved is not an approval', async () => {
        const w = world();
        const svc = new LivePackService({ ...w.env, saveConsent: async () => { throw new Error('disk full'); } });
        const review = await svc.prepareReview(ID);
        const preview = review.ok ? await svc.previewSelection(review.value, ['P/Pkm.md']) : null;
        if (!review.ok || !preview?.ok) throw new Error('setup');
        expect((await svc.confirm(review.value, preview.value)).ok).toBe(false);
        expect(w.settings.aiWorkspaces[ID].live).toBeUndefined();
        expect(fs.existsSync(livePath())).toBe(false);
    });

    it('a turn-off that could not be saved still writes the stub and says so', async () => {
        const w = world();
        let fail = false;
        const svc = new LivePackService({ ...w.env, saveConsent: async () => { if (fail) throw new Error('disk full'); } });
        await turnOn(w, svc);
        fail = true;
        expect(await svc.turnOff(ID)).toEqual({ ok: false, error: 'live-revocation-unsaved' });
        expect(fs.readFileSync(livePath(), 'utf8')).toContain('aio-live-state: no-longer-shared');
    });

    it('is refused on another installation\'s publication', async () => {
        const w = world();
        const svc = new LivePackService(w.env);
        await turnOn(w, svc);
        w.device.value = THEM;
        expect(await svc.prepareReview(ID)).toEqual({ ok: false, error: 'live-other-device' });
        expect(await svc.refresh(ID)).toEqual({ ok: false, error: 'live-other-device' });
    });
});

describe('refreshing', () => {
    it('writes nothing when nothing changed and the file is intact, rewrites when it was edited or deleted', async () => {
        const w = world();
        const svc = new LivePackService(w.env);
        await turnOn(w, svc);
        const mtime = fs.statSync(livePath()).mtimeMs;
        expect(await svc.refresh(ID)).toMatchObject({ ok: true, value: { kind: 'unchanged' } });
        expect(fs.statSync(livePath()).mtimeMs).toBe(mtime);
        fs.appendFileSync(livePath(), 'x');
        expect(await svc.refresh(ID)).toMatchObject({ ok: true, value: { kind: 'written' } });
        expect(fs.readFileSync(livePath(), 'utf8').endsWith('x')).toBe(false);
        fs.unlinkSync(livePath());
        await svc.refresh(ID);
        expect(fs.existsSync(livePath())).toBe(true);
    });

    it('a new shareable note is held, listed, and never included until ticked', async () => {
        const w = world();
        const svc = new LivePackService(w.env);
        await turnOn(w, svc);
        w.notes.set('P/New.md', 'new private-ish words\n');
        const res = await svc.refresh(ID);
        expect(res.ok && res.value.kind).toBe('held');
        const text = fs.readFileSync(livePath(), 'utf8');
        expect(text).not.toContain('new private-ish words');
        expect(text).toContain('- P/New.md');
        expect(w.settings.aiWorkspaceLiveStatus[ID].held).toEqual(['P/New.md']);
    });

    it('a policy change pauses it; one that removes an approved note writes the stub', async () => {
        const w = world();
        const svc = new LivePackService(w.env);
        await turnOn(w, svc);
        const before = fs.readFileSync(livePath(), 'utf8');
        w.policy.value = 'c'.repeat(64);
        expect(await svc.refresh(ID)).toMatchObject({ ok: true, value: { kind: 'needs-review' } });
        expect(fs.readFileSync(livePath(), 'utf8')).toBe(before);
        w.shared.delete('P/Reading.md');
        w.policy.value = 'd'.repeat(64);
        expect(await svc.refresh(ID)).toMatchObject({ ok: true, value: { kind: 'revoked' } });
        expect(fs.readFileSync(livePath(), 'utf8')).toContain('aio-live-state: no-longer-shared');
        expect(fs.readFileSync(livePath(), 'utf8')).not.toContain('reading words');
        expect(w.settings.aiWorkspaceLiveRevocations).toEqual([]);
        expect(w.settings.aiWorkspaceLiveStatus[ID].state).toBe('needs-review');
    });

    it('a change of policy during the source reads, or between the build and the write, writes nothing', async () => {
        for (const when of ['collect', 'commit'] as const) {
            const w = world();
            const svc = new LivePackService(w.env);
            await turnOn(w, svc);
            const before = fs.readFileSync(livePath(), 'utf8');
            w.notes.set('P/Pkm.md', '# Pkm\n\nnewer words\n');
            let calls = 0;
            w.hooks.beforeCollect = () => {
                calls++;
                // first collect = the build's read; second = the commit-time re-check
                if ((when === 'collect' && calls === 1) || (when === 'commit' && calls === 2)) { w.shared.delete('P/Reading.md'); w.policy.value = 'e'.repeat(64); svc.bumpEpoch(); }
            };
            await svc.refresh(ID, { force: true });
            const after = fs.readFileSync(livePath(), 'utf8');
            expect(after.includes('newer words') && after.includes('reading words')).toBe(false);
            expect(after === before || after.includes('aio-live-state: no-longer-shared')).toBe(true);
            w.hooks.beforeCollect = undefined;
        }
    });

    it('a source deleted between the build and the write stops the write', async () => {
        const w = world();
        const svc = new LivePackService(w.env);
        await turnOn(w, svc);
        const before = fs.readFileSync(livePath(), 'utf8');
        w.notes.set('P/Pkm.md', '# Pkm\n\nnewer words\n');
        let calls = 0;
        w.hooks.beforeCollect = () => { calls++; if (calls === 2) w.notes.delete('P/Reading.md'); };
        await svc.refresh(ID, { force: true });
        w.hooks.beforeCollect = undefined;
        const after = fs.readFileSync(livePath(), 'utf8');
        expect(after === before || !after.includes('reading words')).toBe(true);
    });

    it('a stub that could not be written is never reported as revoked', async () => {
        const w = world();
        const svc = new LivePackService(w.env);
        await turnOn(w, svc);
        w.shared.delete('P/Reading.md');
        w.policy.value = 'd'.repeat(64);
        fs.renameSync(drive, path.join(tmp, 'gone'));
        const res = await svc.refresh(ID);
        expect(res.ok).toBe(false);
        expect(w.settings.aiWorkspaceLiveRevocations).toHaveLength(1);
    });

    it('after close nothing is published, revocations still run', async () => {
        const w = world();
        const svc = new LivePackService(w.env);
        await turnOn(w, svc);
        svc.close();
        expect(await svc.refresh(ID, { force: true })).toEqual({ ok: false, error: 'unknown' });
        const res = await svc.revokeAll('feature-off');
        expect(res.items).toEqual([ID]);
        expect(fs.readFileSync(livePath(), 'utf8')).toContain('aio-live-state: no-longer-shared');
    });

    it('turning the feature off asks for every live pack, including one another computer writes', async () => {
        const w = world();
        const svc = new LivePackService(w.env);
        await turnOn(w, svc);
        w.device.value = THEM;
        const res = await svc.revokeAll('feature-off');
        expect(res.items).toEqual([]);
        expect(w.settings.aiWorkspaceLiveRevocations).toEqual([expect.objectContaining({ aioId: ID, deviceId: ME })]);
        expect(w.settings.aiWorkspaces[ID].live).toBeUndefined();
    });

    it('a revocation that cannot be saved is reported, and the stub is still written', async () => {
        const w = world();
        const svc = new LivePackService({ ...w.env, saveStatus: async () => { throw new Error('disk full'); } });
        await turnOn(w, svc);
        const res = await svc.revokeAll('feature-off');
        expect(res.errors).toEqual([{ source: ID, error: 'live-revocation-unsaved' }]);
        expect(fs.readFileSync(livePath(), 'utf8')).toContain('aio-live-state: no-longer-shared');
    });

    it('notes that cannot be read under a changed policy withdraw the file; under the same policy it stays', async () => {
        const w = world();
        const svc = new LivePackService(w.env);
        await turnOn(w, svc);
        const before = fs.readFileSync(livePath(), 'utf8');
        w.notes.delete('P/Pkm.md');
        expect((await svc.refresh(ID)).ok).toBe(false);
        expect(fs.readFileSync(livePath(), 'utf8')).toBe(before);
        w.policy.value = 'f'.repeat(64);
        expect(await svc.refresh(ID)).toMatchObject({ ok: true, value: { kind: 'revoked' } });
        expect(fs.readFileSync(livePath(), 'utf8')).toContain('aio-live-state: no-longer-shared');
    });

    it('a finished revocation removes only its own entry', async () => {
        const w = world();
        const svc = new LivePackService(w.env);
        await turnOn(w, svc);
        const other = { aioId: '44444444-4444-4444-8444-444444444444', deviceId: THEM, folder: drive, fileName, projectName: 'Other', requestedAt: 'x' };
        w.settings.aiWorkspaceLiveRevocations = [other];
        await svc.turnOff(ID);
        expect(w.settings.aiWorkspaceLiveRevocations).toEqual([other]);
    });

    it('refreshes run one at a time and requests coalesce', async () => {
        const w = world();
        const svc = new LivePackService(w.env);
        await turnOn(w, svc);
        const a = svc.refresh(ID);
        const b = svc.refresh(ID);
        expect(a).toBe(b);
        await a;
    });
});

describe('turning off and revocation', () => {
    it('on the writing computer: stub written, approval and revocation cleared', async () => {
        const w = world();
        const svc = new LivePackService(w.env);
        await turnOn(w, svc);
        expect(await svc.turnOff(ID)).toEqual({ ok: true, value: 'stubbed' });
        expect(fs.readFileSync(livePath(), 'utf8')).toContain('aio-live-state: no-longer-shared');
        expect(w.settings.aiWorkspaces[ID].live).toBeUndefined();
        expect(w.settings.aiWorkspaceLiveRevocations).toEqual([]);
        expect(w.settings.aiWorkspaceLiveStatus[ID].state).toBe('off');
    });

    it('on another computer: the request is persisted and the owner carries it out', async () => {
        const w = world();
        const svc = new LivePackService(w.env);
        await turnOn(w, svc);
        w.device.value = THEM;
        expect(await svc.turnOff(ID)).toEqual({ ok: true, value: 'requested' });
        expect(w.settings.aiWorkspaceLiveRevocations).toHaveLength(1);
        expect(fs.readFileSync(livePath(), 'utf8')).not.toContain('aio-live-state: no-longer-shared');
        w.device.value = ME;
        const done = await svc.reconcile();
        expect(done.items).toEqual([ID]);
        expect(fs.readFileSync(livePath(), 'utf8')).toContain('aio-live-state: no-longer-shared');
        expect(w.settings.aiWorkspaceLiveRevocations).toEqual([]);
    });

    it('a stub that cannot be written stays pending; the reconciler writes stubs even with the feature off', async () => {
        const w = world();
        const svc = new LivePackService(w.env);
        await turnOn(w, svc);
        const gone = path.join(tmp, 'gone');
        fs.renameSync(drive, gone);
        const res = await svc.turnOff(ID);
        expect(res.ok).toBe(false);
        expect(w.settings.aiWorkspaceLiveRevocations).toHaveLength(1);
        fs.renameSync(gone, drive);
        const off = new LivePackService({ ...w.env, featureOn: () => false });
        expect((await off.reconcile()).items).toEqual([ID]);
        expect(fs.readFileSync(livePath(), 'utf8')).toContain('aio-live-state: no-longer-shared');
    });

    it('the start-up reconciler writes and saves nothing when nothing is pending (the off path)', async () => {
        const w = world();
        let saved = 0;
        const svc = new LivePackService({ ...w.env, featureOn: () => false, saveStatus: async () => { saved++; }, saveConsent: async () => { saved++; } });
        const res = await svc.reconcile();
        expect(res).toEqual({ items: [], errors: [], warnings: [], isPartial: false });
        expect(saved).toBe(0);
        expect(fs.readdirSync(drive)).toEqual([]);
        expect(w.settings.aiWorkspaceLiveStatus).toEqual({});
    });

    it('revokeAll reports each project', async () => {
        const w = world();
        const svc = new LivePackService(w.env);
        await turnOn(w, svc);
        const res = await svc.revokeAll('feature-off');
        expect(res).toMatchObject({ items: [ID], errors: [], isPartial: false });
    });

    it('never stubs a file that is not this project\'s', async () => {
        const w = world();
        const svc = new LivePackService(w.env);
        await turnOn(w, svc);
        fs.writeFileSync(livePath(), 'the person replaced it');
        const res = await svc.turnOff(ID);
        expect(res).toEqual({ ok: false, error: 'live-file-not-ours' });
        expect(fs.readFileSync(livePath(), 'utf8')).toBe('the person replaced it');
    });
});

describe('snapshots', () => {
    it('only the newest snapshot of a project reaches the watcher', async () => {
        const w = world();
        const svc = new LivePackService(w.env);
        const seen: number[] = [];
        svc.onSnapshot = (s) => seen.push(s.revision);
        const older = svc.collectCandidates(ID);
        const newer = svc.collectCandidates(ID);
        const [o, n] = await Promise.all([older, newer]);
        if (!o.ok || !n.ok) throw new Error('setup');
        await svc.recollect(ID);
        expect(seen.length).toBe(1);
        expect(seen[0]).toBeGreaterThan(n.value.snapshot.revision);
    });
});

describe('settings synced from another device', () => {
    const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
    async function onHere() {
        const w = world();
        const svc = new LivePackService(w.env);
        await turnOn(w, svc);
        const live = w.settings.aiWorkspaces[ID].live;
        if (!live) throw new Error('setup');
        return { w, svc, live };
    }

    it('an older copy without the record does not make the live pack forgotten', async () => {
        const { w, svc, live } = await onHere();
        const before = copy(w.settings.aiWorkspaces[ID]);
        expect(svc.applySynced({}, [])).toBe(true);
        expect(w.settings.aiWorkspaces[ID]).toEqual(before);
        expect(svc.ownedProjects()).toEqual([ID]);
        expect(live.deviceId).toBe(ME);
        await svc.reconcile();
        expect(fs.readFileSync(livePath(), 'utf8')).toContain('project words');
    });

    it('a record from before it was turned on keeps the approval and takes the rest', async () => {
        const { w, svc, live } = await onHere();
        const chats = [{ id: 'c', app: 'claude' as const, name: 'Pkm', url: 'https://claude.ai/project/abc' }];
        expect(svc.applySynced({ [ID]: { ...emptyWorkspace(ID), chats } }, [])).toBe(true);
        expect(w.settings.aiWorkspaces[ID]).toMatchObject({ chats, live });
        expect(svc.applySynced({ [ID]: { ...emptyWorkspace(ID), live: { ...live, generation: live.generation - 1 } } }, [])).toBe(true);
        expect(w.settings.aiWorkspaces[ID].live).toEqual(live);
    });

    it('a turn-off asked for on another device still ends it, with or without the record', async () => {
        for (const withRecord of [true, false]) {
            const { w, svc, live } = await onHere();
            const request = { aioId: ID, deviceId: ME, folder: live.folder, fileName: live.fileName, projectName: 'Pkm', requestedAt: '2026-12-29T10:00:00.000Z' };
            svc.applySynced(withRecord ? { [ID]: emptyWorkspace(ID) } : {}, [request]);
            expect(w.settings.aiWorkspaces[ID].live).toBeUndefined();
            await svc.reconcile();
            expect(fs.readFileSync(livePath(), 'utf8')).not.toContain('project words');
        }
    });

    it('a turn-off still waiting here is not lost to an older copy', async () => {
        const { w, svc, live } = await onHere();
        const before = copy(w.settings.aiWorkspaces);
        w.settings.aiWorkspaceLiveRevocations = [{ aioId: ID, deviceId: ME, folder: live.folder, fileName: live.fileName, projectName: 'Pkm', requestedAt: '' }];
        delete w.settings.aiWorkspaces[ID].live;
        svc.applySynced({ [ID]: { ...before[ID], live: undefined } }, []);
        expect(w.settings.aiWorkspaceLiveRevocations).toHaveLength(1);
    });

    it('the same settings, and packs written by another computer, are taken as they come', async () => {
        const { w, svc, live } = await onHere();
        expect(svc.applySynced(copy(w.settings.aiWorkspaces), [])).toBe(false);
        w.settings.aiWorkspaces[ID].live = { ...live, deviceId: THEM };
        const synced = { [ID]: emptyWorkspace(ID) };
        expect(svc.applySynced(synced, [])).toBe(false);
        expect(w.settings.aiWorkspaces[ID].live).toBeUndefined();
    });
});

describe('an older settings file put in place while Obsidian was closed', () => {
    const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
    async function onThenSaved() {
        const w = world();
        const svc = new LivePackService(w.env);
        await turnOn(w, svc);
        svc.remember(); // as after every settings save
        return { w, svc, saved: copy(w.settings.aiWorkspaces) };
    }

    it('the live pack stays on, with or without the record in the older file', async () => {
        for (const older of [{}, { [ID]: emptyWorkspace(ID) }] as Record<string, WorkspaceRecord>[]) {
            const { w, saved } = await onThenSaved();
            w.settings.aiWorkspaces = copy(older);
            const next = new LivePackService(w.env);
            expect(next.recall()).toBe(true);
            expect(w.settings.aiWorkspaces[ID].live).toEqual(saved[ID].live);
            w.notes.set('P/Pkm.md', '# Pkm\n\nnewer words\n');
            await next.refresh(ID, { force: true });
            expect(fs.readFileSync(livePath(), 'utf8')).toContain('newer words');
        }
    });

    it('one turned off here is not turned on again, at start-up or while running', async () => {
        const { w, svc, saved } = await onThenSaved();
        w.env.saveConsent = async () => { throw new Error('disk'); }; // even when the turn-off could not be saved
        await svc.turnOff(ID);
        expect(w.settings.aiWorkspaceLiveRevocations).toHaveLength(0);
        w.settings.aiWorkspaces = copy(saved);
        const next = new LivePackService(w.env);
        expect(next.recall()).toBe(true);
        expect(w.settings.aiWorkspaces[ID].live).toBeUndefined();
        expect(next.applySynced(copy(saved), [])).toBe(true);
        expect(w.settings.aiWorkspaces[ID].live).toBeUndefined();
    });

    it('a turn-off asked for on another device while closed is carried out, and stays', async () => {
        const { w, saved } = await onThenSaved();
        const live = saved[ID].live;
        if (!live) throw new Error('setup');
        w.settings.aiWorkspaces = { [ID]: emptyWorkspace(ID) };
        w.settings.aiWorkspaceLiveRevocations = [{ aioId: ID, deviceId: ME, folder: live.folder, fileName: live.fileName, projectName: 'Pkm', requestedAt: '' }];
        const next = new LivePackService(w.env);
        next.recall();
        await next.reconcile();
        expect(fs.readFileSync(livePath(), 'utf8')).not.toContain('project words');
        expect(new LivePackService(w.env).recall()).toBe(false);
        expect(w.settings.aiWorkspaces[ID].live).toBeUndefined();
    });

    it('turning it on again after a turn-off holds against the first approval', async () => {
        const { w, svc, saved } = await onThenSaved();
        await svc.turnOff(ID);
        w.env.now = () => new Date('2026-11-08T10:00:00.000Z');
        await turnOn(w, svc);
        svc.remember();
        const second = copy(w.settings.aiWorkspaces[ID].live);
        w.settings.aiWorkspaces = copy(saved);
        new LivePackService(w.env).recall();
        expect(w.settings.aiWorkspaces[ID].live).toEqual(second);
    });

    it('changes nothing when the file is up to date, on another computer, or without any live pack', async () => {
        const { w, saved } = await onThenSaved();
        expect(new LivePackService(w.env).recall()).toBe(false);
        expect(w.settings.aiWorkspaces).toEqual(saved);
        const other = world();
        other.device.value = THEM;
        other.settings.aiWorkspaces = copy(saved);
        expect(new LivePackService(other.env).recall()).toBe(false);
        expect(other.settings.aiWorkspaces).toEqual(saved);
        const none = world();
        let writes = 0;
        none.env.memory = { load: () => ({ on: {}, ended: {} }), save: () => { writes++; } };
        expect(new LivePackService(none.env).recall()).toBe(false);
        expect(writes).toBe(0);
    });
});
