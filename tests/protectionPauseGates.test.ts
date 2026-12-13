/** While the protected list is unreadable, every automatic or bulk path and every exclusion consumer refuses. */
import { describe, it, expect, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { buildAgentIndex } from '../src/services/agentIndex/agentIndexService';
import { collectPackNotes } from '../src/services/aiWorkspaces/workspaceService';
import { writePack } from '../src/services/aiWorkspaces/packStore';
import { previewUpkeep } from '../src/services/upkeep/upkeepRuntime';
import { evaluateHolds } from '../src/services/protection/holdReleaseService';
import { en } from '../src/i18n/en';

const CODE = 'protection-list-unreadable';
const paused = () => ({ settings: { ...structuredClone(DEFAULT_SETTINGS), protectedListUnreadable: true }, t: en, app: {} }) as never;

describe('paused while the protected list is unreadable', () => {
    it.each([
        ['the agent index build', () => buildAgentIndex(paused())],
        ['collecting an AI pack', () => collectPackNotes(paused(), 'id')],
        ['writing an AI pack', () => writePack(paused(), 'id', {} as never)],
        ['an upkeep preview', () => previewUpkeep(paused(), {} as never)],
    ])('%s', async (_n, run) => {
        const res = await run();
        expect(res.ok ? null : res.error).toBe(CODE);
    });

    it('the hold evaluator writes nothing when storage holds a newer hold', async () => {
        const hold = { revision: 'r1', createdAt: '2026-01-01T00:00:00.000Z', until: '2026-02-01' };
        const plugin = {
            settings: { ...structuredClone(DEFAULT_SETTINGS), featureFlags: { 'folder-holds': true }, protectedFolders: ['Old', 'Plain'], folderHolds: { old: hold } },
            t: en,
            saveSettings: vi.fn(),
            loadData: vi.fn(async () => ({ folderHolds: { old: { ...hold, revision: 'r2', until: '2099-01-01' } } })),
        };
        expect(await evaluateHolds(plugin as never, new Date(2026, 11, 13))).toEqual([]);
        expect(plugin.saveSettings).not.toHaveBeenCalled();
        expect(plugin.settings.protectedFolders).toEqual(['Old', 'Plain']);
    });

    it.each([
        ['added a folder', { protectedFolders: ['Old', 'New'], folderHolds: {} }],
        ['removed a folder', { protectedFolders: [], folderHolds: {} }],
    ])('the hold evaluator writes nothing when another device has %s', async (_n, stored) => {
        const hold = { revision: 'r1', createdAt: '2026-01-01T00:00:00.000Z', until: '2026-02-01' };
        const plugin = {
            settings: { ...structuredClone(DEFAULT_SETTINGS), featureFlags: { 'folder-holds': true }, protectedFolders: ['Old'], folderHolds: { old: hold } },
            t: en,
            saveSettings: vi.fn(),
            loadData: vi.fn(async () => ({ ...stored, folderHolds: { old: hold } })),
        };
        expect(await evaluateHolds(plugin as never, new Date(2026, 11, 13))).toEqual([]);
        expect(plugin.saveSettings).not.toHaveBeenCalled();
    });
});
