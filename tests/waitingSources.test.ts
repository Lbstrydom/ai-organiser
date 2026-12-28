import { describe, it, expect, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { getTranslations } from '../src/i18n';
import { readWaiting } from '../src/services/process/waitingSources';
import { processViewActive } from '../src/services/process/processGate';
import { uuidEndingIn as ID } from './helpers/testUtils';

const fm = (n: number, extra: Record<string, unknown> = {}) => ({ 'aio-meeting-id': ID(n), 'aio-note-type': 'meeting', ...extra });

/** A plugin whose Plaud runtime refuses every call except the read-only ones the page may make. */
function plugin(over: { settings?: Record<string, unknown>; frontmatters?: Array<Record<string, unknown> | undefined>; newCount?: number; code?: string | null; underWay?: number; namesRows?: unknown[] } = {}) {
    const files = (over.frontmatters ?? []).map((_, i) => ({ path: `Inbox/n${i}.md`, basename: `n${i}`, stat: { ctime: 1 } }));
    const forbidden = (name: string) => () => { throw new Error(`the page must not call ${name}`); };
    const readOnly = {
        checkStatus: () => ({ at: 1, newCount: over.newCount ?? 0, code: over.code ?? null, state: 'idle' }),
        subscribe: () => () => undefined,
        names: { isStarted: () => true, missing: () => [], stale: () => [], list: () => over.namesRows ?? [] },
        processing: { entries: () => Array.from({ length: over.underWay ?? 0 }, (_, i) => ({ plaudId: `p${i}`, stage: 'transcribing', attempts: 0, notePath: `Inbox/p${i}.md` })) },
        checkNow: forbidden('checkNow'), prepare: forbidden('prepare'), claim: forbidden('claim'), import: forbidden('import'),
    };
    return {
        t: getTranslations('en'),
        settings: { ...DEFAULT_SETTINGS, featureFlags: { 'plaud-import': true }, plaudAutoCheck: true, meetingNamesFirst: true, ...over.settings },
        plaudImport: readOnly,
        app: {
            vault: { getMarkdownFiles: () => files, read: forbidden('vault.read'), cachedRead: forbidden('vault.cachedRead'), getAbstractFileByPath: () => null },
            metadataCache: { getFileCache: (f: { path: string }) => ({ frontmatter: (over.frontmatters ?? [])[files.findIndex((x) => x.path === f.path)] }) },
        },
    };
}

describe('readWaiting', () => {
    it('lists meetings from the cache, counts recordings, and calls no provider, no Google and no claim', async () => {
        const p = plugin({ frontmatters: [fm(1, { 'aio-actions': 'pending' }), fm(2, { 'aio-actions': 'pending' }), { title: 'plain' }], newCount: 3 });
        const r = await readWaiting(p as never);
        expect(r.groups.find((g) => g.group === 'meetings')?.error).toBeUndefined();
        expect(r.groups.find((g) => g.group === 'meetings')?.items).toHaveLength(2);
        expect(r.groups.find((g) => g.group === 'recordings')?.items[0].title).toBe('Choose which to bring in');
        expect(r.newRecordings).toBe(3);
        expect(r.groups.every((g) => !g.error)).toBe(true);
    });

    it('with the scheduled check off, no recordings are listed', async () => {
        const r = await readWaiting(plugin({ newCount: 4, settings: { plaudAutoCheck: false } }) as never);
        expect(r.newRecordings).toBe(0);
        expect(r.groups.find((g) => g.group === 'recordings')?.items ?? []).toEqual([]);
    });

    it('signed out says so once and processing recordings are counted apart', async () => {
        const r = await readWaiting(plugin({ code: 'plaud-signed-out', underWay: 2 }) as never);
        expect(r.signedOut).toBe(true);
        expect(r.processing).toBe(2);
        expect(r.groups.find((g) => g.group === 'recordings')?.items[0].actions).toEqual(['setup']);
    });

    it('a note in a protected folder is not listed', async () => {
        const p = plugin({ frontmatters: [fm(1, { 'aio-actions': 'pending' })], settings: { protectedFolders: ['Inbox'] } });
        const r = await readWaiting(p as never);
        expect(r.groups.find((g) => g.group === 'meetings')?.items ?? []).toEqual([]);
    });

    it('a group that throws is that group\'s error; the others are still read', async () => {
        const p = plugin({ frontmatters: [fm(1, { 'aio-actions': 'pending' })] });
        (p.plaudImport.names as unknown as { list: () => never }).list = () => { throw new Error('boom'); };
        const r = await readWaiting(p as never);
        expect(r.groups.find((g) => g.group === 'meetings')?.error).toBeDefined();
        expect(r.groups.some((g) => g.group === 'recordings')).toBe(true);
    });

    it('with plaud-import off no meeting or recording group exists', async () => {
        const r = await readWaiting(plugin({ settings: { featureFlags: { 'inbox-sweep': true } } }) as never);
        expect(r.groups.map((g) => g.group)).not.toContain('meetings');
        expect(r.groups.map((g) => g.group)).not.toContain('recordings');
    });
});

describe('availability', () => {
    const on = (id: string) => ({ ...DEFAULT_SETTINGS, featureFlags: { [id]: true, provider: true, 'agent-index': true } });
    it('each feeding feature alone makes the page exist; none does not', () => {
        for (const id of ['plaud-import', 'capture-inbox', 'inbox-sweep', 'ai-workspaces']) expect(processViewActive(on(id) as never), id).toBe(true);
        expect(processViewActive(DEFAULT_SETTINGS)).toBe(false);
        expect(processViewActive(on('chat') as never)).toBe(false);
    });
});

void vi;
