/**
 * The AI processing mark lives in `aio-status`; `status` is the person's. Old marks still in `status` are read as marks,
 * moved only through the reviewed move, and dashboards find both.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as yaml from 'js-yaml';

vi.mock('obsidian', async () => await import('./mocks/obsidian'));

import { App, TFile, createTFile, createTFolder } from './mocks/obsidian';
import { aiMarkOf, retargetStatusFilter } from '../src/core/aiStatus';
import { migrateOldSettings } from '../src/core/settings';
import { setActiveProtection } from '../src/core/protectedPaths';
import { readFrontmatterRecord } from '../src/utils/frontmatterKeys';
import { applyAiStatusMoves, planDashboardMove, planNoteMove, scanAiStatusMoves } from '../src/services/aiStatusMove';
import { markNoteProcessed } from '../src/services/metadataPostOp';
import { MigrationService } from '../src/services/migrationService';
import { DashboardService } from '../src/services/dashboardService';
import { DEFAULT_BASES_TEMPLATES, LEGACY_NOTES_DASHBOARD } from '../src/services/configurationService';

const BOTH = '(status == "processed" || note["aio-status"] == "processed")';

afterEach(() => setActiveProtection(null));

describe('the mark and the retired setting', () => {
    it('reads aio-status first, else a mark still in status, and never the person\'s own word', () => {
        expect(aiMarkOf({ 'aio-status': 'error', status: 'processed' })).toBe('error');
        expect(aiMarkOf({ status: 'pending' })).toBe('pending');
        expect(aiMarkOf({ status: 'active' })).toBeUndefined();
        expect(aiMarkOf(undefined)).toBeUndefined();
    });

    it('migrateOldSettings drops the old choice, whatever it was, and is idempotent', () => {
        for (const aiStatusProperty of ['status', 'aio-status', 'nope']) {
            const once = migrateOldSettings({ aiStatusProperty });
            expect(once).not.toHaveProperty('aiStatusProperty');
            expect(migrateOldSettings(once)).not.toHaveProperty('aiStatusProperty');
        }
    });
});

describe('retargetStatusFilter', () => {
    it('reads both properties, with or without note., and nothing else', () => {
        expect(retargetStatusFilter(`filters: 'status == "processed"'\nviews: []\n`)).toBe(`filters: '${BOTH}'\nviews: []\n`);
        expect(retargetStatusFilter('a: note.status != "error" and status=="pending"'))
            .toBe('a: (status != "error" && note["aio-status"] != "error") and (status=="pending" || note["aio-status"]=="pending")');
        for (const keep of ['status == "active"', 'my-status == "processed"', 'file.status == "processed"', 'property.status == "processed"', 'xstatus == "processed"', 'note["aio-status"] == "processed"']) {
            expect(retargetStatusFilter(keep)).toBe(keep);
        }
    });

    it('reads a double-quoted YAML filter too, keeping its escapes', () => {
        const text = 'filters: "status == \\"processed\\""\n';
        const out = retargetStatusFilter(text);
        expect((yaml.load(out) as { filters: string }).filters).toBe(BOTH);
        expect(retargetStatusFilter(out)).toBe(out);
    });

    it('run twice changes nothing more', () => {
        const once = retargetStatusFilter('status == "processed" or status != "error"');
        expect(retargetStatusFilter(once)).toBe(once);
    });
});

describe('planNoteMove', () => {
    it('renames the status line in place for an ordinary note, keeping every other byte', () => {
        const plan = planNoteMove('---\ntitle: X\nstatus: processed\nsummary: S\n---\nBody\n');
        expect(plan).toEqual({ ok: true, value: { next: '---\ntitle: X\naio-status: processed\nsummary: S\n---\nBody\n', mark: 'processed', becomesActive: false, drops: false } });
        const crlf = planNoteMove('---\r\nstatus: "pending" # ai\r\n---\r\nx');
        expect(crlf.ok && crlf.value.next).toBe('---\r\naio-status: pending # ai\r\n---\r\nx');
    });

    it('an adopted project keeps a status of its own: active, plus the moved mark', () => {
        const plan = planNoteMove('---\naio-role: project\nstatus: processed\n---\nx');
        expect(plan.ok && plan.value.next).toBe('---\naio-role: project\nstatus: active\naio-status: processed\n---\nx');
        expect(plan.ok && plan.value.becomesActive).toBe(true);
        const area = planNoteMove('---\naio-role: area\nstatus: error\n---\nx');
        expect(area.ok && area.value.next).toBe('---\naio-role: area\naio-status: error\n---\nx');
    });

    it('a note that already has aio-status only loses the old line', () => {
        const plan = planNoteMove('---\ntitle: X\nstatus: pending\naio-status: processed\n---\nx');
        expect(plan.ok && plan.value.next).toBe('---\ntitle: X\naio-status: processed\n---\nx');
        expect(plan.ok && plan.value.drops).toBe(true);
        const project = planNoteMove('---\naio-role: project\nstatus: processed\naio-status: processed\n---\nx');
        expect(project.ok && project.value.next).toBe('---\naio-role: project\nstatus: active\naio-status: processed\n---\nx');
    });

    it('keeps the old mark when aio-status holds no mark', () => {
        expect(planNoteMove('---\nstatus: processed\naio-status:\n---\n')).toEqual({ ok: false, error: 'aio-status-exists' });
    });

    it('refuses a note without a mark, and a mark written as a list', () => {
        expect(planNoteMove('---\nstatus: active\n---\n')).toEqual({ ok: false, error: 'no-ai-status-mark' });
        expect(planNoteMove('---\nstatus: [processed]\n---\n')).toEqual({ ok: false, error: 'no-ai-status-mark' });
        expect(planNoteMove('no frontmatter')).toEqual({ ok: false, error: 'no-ai-status-mark' });
    });
});

describe('planDashboardMove', () => {
    it('makes the old default dashboard read both properties and stay valid YAML', () => {
        const plan = planDashboardMove(LEGACY_NOTES_DASHBOARD);
        expect(plan.ok).toBe(true);
        const doc = yaml.load(plan.ok ? plan.value : '') as { filters: unknown };
        expect(doc.filters).toBe(BOTH);
    });

    it('refuses a dashboard with no mark filter, and one the change would break', () => {
        expect(planDashboardMove('filters: \'file.inFolder("A")\'\nviews: []\n')).toEqual({ ok: false, error: 'no-status-filter' });
        // In a YAML flow list the brackets of note["aio-status"] would end the list: refused, not written.
        expect(planDashboardMove('filters:\n  and: [status == "processed"]\n')).toEqual({ ok: false, error: 'dashboard-unreadable' });
    });
});

describe('scan and apply', () => {
    function world(files: Record<string, string>) {
        const store = new Map(Object.entries(files));
        const all = () => [...store.keys()].map((p) => createTFile(p));
        const process = vi.fn(async (f: TFile, fn: (s: string) => string) => { store.set(f.path, fn(store.get(f.path) ?? '')); });
        const app = {
            vault: {
                getMarkdownFiles: () => all().filter((f) => f.extension === 'md'),
                getFiles: all,
                cachedRead: async (f: TFile) => store.get(f.path) ?? '',
                getAbstractFileByPath: (p: string) => (store.has(p) ? createTFile(p) : null),
                process,
            },
            metadataCache: { getFileCache: (f: TFile) => ({ frontmatter: readFrontmatterRecord(store.get(f.path) ?? '') ?? undefined }) },
        };
        return { app: app as never, store, process };
    }

    it('lists marked notes and mark-filtered dashboards, never protected ones, and writes nothing', async () => {
        setActiveProtection(() => ['Locked']);
        const w = world({
            'A/One.md': '---\nstatus: processed\n---\n',
            'A/Two.md': '---\nstatus: active\n---\n',
            'Locked/Three.md': '---\nstatus: processed\n---\n',
            'Dash.base': LEGACY_NOTES_DASHBOARD,
            'New.base': DEFAULT_BASES_TEMPLATES[0].content,
            'Other.base': 'filters: \'file.inFolder("A")\'\n',
        });
        const res = await scanAiStatusMoves(w.app);
        expect(res.ok && res.value.map((i) => `${i.kind}:${i.path}`)).toEqual(['note:A/One.md', 'dashboard:Dash.base']);
        expect(w.process).not.toHaveBeenCalled();
    });

    it('applies ticked items, and skips one that changed since the scan', async () => {
        const w = world({ 'A/One.md': '---\nstatus: processed\n---\n', 'A/Two.md': '---\nstatus: pending\n---\n' });
        const scan = await scanAiStatusMoves(w.app);
        const items = scan.ok ? scan.value : [];
        w.store.set('A/Two.md', '---\nstatus: pending\n---\nEdited meanwhile\n');
        const res = await applyAiStatusMoves(w.app, items);
        expect(res).toEqual({ ok: true, value: { moved: ['A/One.md'], skipped: ['A/Two.md'], failed: [] } });
        expect(w.store.get('A/One.md')).toBe('---\naio-status: processed\n---\n');
        expect(w.store.get('A/Two.md')).toBe('---\nstatus: pending\n---\nEdited meanwhile\n');
    });

    it('does not write a note that becomes protected while the write is on its way', async () => {
        const w = world({ 'A/One.md': '---\nstatus: processed\n---\n' });
        const scan = await scanAiStatusMoves(w.app);
        w.process.mockImplementationOnce(async (f: TFile, fn: (s: string) => string) => {
            setActiveProtection(() => ['A']);
            w.store.set(f.path, fn(w.store.get(f.path) ?? ''));
        });
        const res = await applyAiStatusMoves(w.app, scan.ok ? scan.value : []);
        expect(res.ok && res.value.skipped).toEqual(['A/One.md']);
        expect(w.store.get('A/One.md')).toBe('---\nstatus: processed\n---\n');
    });

    it('skips a note that became protected after the scan', async () => {
        const w = world({ 'A/One.md': '---\nstatus: processed\n---\n' });
        const scan = await scanAiStatusMoves(w.app);
        setActiveProtection(() => ['A']);
        const res = await applyAiStatusMoves(w.app, scan.ok ? scan.value : []);
        expect(res.ok && res.value.skipped).toEqual(['A/One.md']);
        expect(w.process).not.toHaveBeenCalled();
    });
});

describe('writers', () => {
    function plugin(fmInitial: Record<string, unknown>) {
        const fm: Record<string, unknown> = { ...fmInitial };
        return {
            fm,
            plugin: {
                settings: { enableStructuredMetadata: true, autoDetectContentType: false },
                app: {
                    fileManager: { processFrontMatter: vi.fn(async (_f: TFile, m: (x: Record<string, unknown>) => void) => { m(fm); }) },
                    vault: { read: vi.fn(async () => 'one two three, a long enough line of plain English words here') },
                    metadataCache: { getFileCache: vi.fn(() => ({ frontmatter: { ...fm } })) },
                },
            } as never,
        };
    }
    const file = (): TFile => Object.assign(createTFile('P/N.md'), { stat: { mtime: 0 } });

    it('Upgrade metadata writes aio-status only: no status, processed, word_count or language', async () => {
        const w = plugin({ status: 'active', tags: ['a'] });
        const svc = new MigrationService((w.plugin as { app: never }).app, w.plugin);
        await svc.migrateNote(file(), { overwriteExisting: false, extractSummary: false } as never);
        expect(w.fm).toEqual({ status: 'active', tags: ['a'], 'aio-status': 'processed' });
        const marked = plugin({ status: 'processed' });
        const svc2 = new MigrationService((marked.plugin as { app: never }).app, marked.plugin);
        expect(await svc2.migrateNote(file(), { overwriteExisting: false, extractSummary: false } as never)).toBe('skipped');
        expect(marked.fm).toEqual({ status: 'processed' });
    });
});

describe('dashboard creation', () => {
    async function create(content: string): Promise<string> {
        const app = new App();
        let created = '';
        app.vault.getAbstractFileByPath = () => null;
        app.vault.create = async (path: string, body: string) => { created = body; return createTFile(path); };
        const p = {
            settings: {},
            configService: { getBasesTemplateByName: vi.fn().mockResolvedValue({ ...DEFAULT_BASES_TEMPLATES[0], content }) },
            basesService: { isBasesEnabled: vi.fn().mockReturnValue(false) },
        };
        const service = new DashboardService(app as never, p as never);
        await service.createDashboard({ template: 'Notes Dashboard', folder: createTFolder('Projects') });
        return created;
    }

    it('finds old and new marks and has no processed column, from the new or the old standard template', async () => {
        for (const content of [DEFAULT_BASES_TEMPLATES[0].content, LEGACY_NOTES_DASHBOARD.replace(/\n/g, '\r\n')]) {
            const doc = yaml.load(await create(content)) as { filters: unknown; views: { order: string[] }[] };
            expect(doc.filters).toEqual({ and: ['file.inFolder("Projects")', BOTH] });
            expect(doc.views[0].order).toEqual(['file.name', 'summary', 'persona', 'type', 'tags']);
        }
    });

    it('leaves the columns of a template the person changed', async () => {
        const doc = yaml.load(await create(`${LEGACY_NOTES_DASHBOARD}\n      - source`)) as { views: { order: string[] }[] };
        expect(doc.views[0].order).toContain('processed');
    });
});
