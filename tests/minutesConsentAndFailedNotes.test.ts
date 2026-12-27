/** Every send of the minutes asks first, and a note that failed is not counted as skipped. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile } from 'obsidian';

const h = vi.hoisted(() => ({ summarize: vi.fn(), audit: vi.fn(), update: vi.fn(), writable: vi.fn() }));
vi.mock('../src/services/llmFacade', async (real) => ({ ...(await real<object>()), summarizeText: h.summarize, pluginContext: () => ({}) }));
vi.mock('../src/utils/busyIndicator', () => ({ withBusyIndicator: (_p: unknown, run: () => unknown) => run() }));
vi.mock('../src/services/validators/minutesAuditor', () => ({ auditMinutesWithLLM: h.audit }));
vi.mock('../src/utils/frontmatterUtils', async (real) => ({ ...(await real<object>()), updateAIOMetadata: h.update }));
vi.mock('../src/core/protectedPaths', async (real) => ({ ...(await real<object>()), assertWritableActive: h.writable }));

vi.mock('../src/services/apiKeyHelpers', async (real) => ({ ...(await real<object>()), getAuditProviderConfig: () => Promise.resolve(null) }));

import { en } from '../src/i18n/en';
import { MinutesService } from '../src/services/minutesService';
import { MigrationService } from '../src/services/migrationService';
import { DEFAULT_SETTINGS } from '../src/core/settings';

beforeEach(() => {
    h.summarize.mockReset().mockResolvedValue({ success: true, content: 'guide' });
    h.writable.mockReturnValue({ ok: true });
});

type Extract = (this: unknown, text: string) => Promise<string>;
const service = (allowed?: () => Promise<unknown>) => Object.assign(Object.create(MinutesService.prototype) as object, {
    plugin: { t: { minutes: {} }, settings: {} }, notify: () => {}, bounds: allowed ? { allowed } : null,
});
const extracts = ['extractStyleGuide', 'extractContextSummary'] as const;
const extract = (name: string): Extract => (MinutesService.prototype as unknown as Record<string, Extract>)[name];

describe('the extractions ask before they send', () => {
    it.each(extracts)('%s: a refusal stops the run and nothing is sent', async (name) => {
        const no = () => Promise.resolve({ ok: false, error: 'consent-gone' });
        await expect(extract(name).call(service(no), 'reference words')).rejects.toThrow('consent-gone');
        expect(h.summarize).not.toHaveBeenCalled();
    });

    it.each(extracts)('%s: with nothing to ask, it sends as before', async (name) => {
        await expect(extract(name).call(service(), 'reference words')).resolves.toBe('guide');
        expect(h.summarize).toHaveBeenCalledTimes(1);
    });
});

describe('the optional audit asks before it sends', () => {
    const answer = JSON.stringify({ metadata: { title: 'T', date: '2026-01-02' }, actions: [], decisions: [], risks: [] });
    const make = (refuseAfterFirst: boolean) => {
        let asked = 0;
        const plugin = { t: en, app: {}, llmService: {}, settings: { ...DEFAULT_SETTINGS, enableLLMAudit: true } };
        h.summarize.mockResolvedValue({ success: true, content: answer });
        h.audit.mockReset().mockImplementation((json: unknown) => Promise.resolve({ data: json, issues: [] }));
        return new MinutesService(plugin as never).generateMinutesContent(
            { metadata: { title: 'T', date: '2026-01-02' }, participantsRaw: '', transcript: 'We talked.', outputFolder: 'M' } as never,
            { notify: () => {}, allowed: () => Promise.resolve(refuseAfterFirst && asked++ > 0 ? { ok: false, error: 'consent-gone' } : { ok: true, value: undefined }) } as never,
        );
    };

    it('a refusal stops the run and the words are not sent to the check', async () => {
        await expect(make(true)).rejects.toThrow('consent-gone');
        expect(h.audit).not.toHaveBeenCalled();
    });

    it('while allowed, it runs', async () => {
        await make(false);
        expect(h.audit).toHaveBeenCalledTimes(1);
    });
});

describe('add properties: what happened to each note', () => {
    const note = () => Object.assign(new TFile(), { path: 'N/a.md', name: 'a.md', basename: 'a', extension: 'md', stat: { mtime: 1 } });
    const totals = () => {
        const app = { vault: { read: () => Promise.resolve('words'), getMarkdownFiles: () => [note()] }, metadataCache: { getFileCache: () => null } };
        const migration = new MigrationService(app as never, { settings: { ...DEFAULT_SETTINGS }, app } as never);
        return migration.migrateVault({ overwriteExisting: false, extractSummary: false, excludedFolders: [] } as never);
    };

    it('a note that could not be written is an error', async () => {
        h.update.mockResolvedValue(false);
        expect(await totals()).toMatchObject({ processed: 1, updated: 0, skipped: 0, errors: 1, errorMessages: ['a'], success: false });
    });

    it('a protected note is skipped', async () => {
        h.update.mockResolvedValue(false);
        h.writable.mockReturnValue({ ok: false });
        expect(await totals()).toMatchObject({ skipped: 1, errors: 0, success: true });
    });
});
