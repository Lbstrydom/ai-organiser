/**
 * Triaged correctness findings: guarded deck export, honest batch results,
 * valid cluster indexes, a rename during a sweep, and fenced dashboard files.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('obsidian', async () => await import('./mocks/obsidian'));

import { PresentationExporter } from '../src/ui/chat/presentation/presentationExporter';
import { BatchProcessor } from '../src/utils/batchProcessor';
import { TagOperations } from '../src/utils/tagOperations';
import { TagUtils } from '../src/utils/tagUtils';
import { parseClusterResponse } from '../src/services/canvas/clusterBoard';
import { runSweep, type SweepDeps } from '../src/services/inboxSweep/sweepService';
import { DashboardService, toNativeBase, validateBaseContent } from '../src/services/dashboardService';
import { describeError, formatGuidance } from '../src/core/friendlyErrors';
import { en } from '../src/i18n/en';
import { ok } from '../src/core/result';
import * as yaml from 'js-yaml';

const files = (n: number) => Array.from({ length: n }, (_, i) => ({ path: `n${i}.md` })) as never[];

describe('deck HTML export and protected folders', () => {
    function makeCtx(settings: Record<string, unknown>) {
        const writes: string[] = [];
        const vault = {
            getAbstractFileByPath: () => null,
            createFolder: vi.fn(async (p: string) => { writes.push(`folder ${p}`); }),
            create: vi.fn(async (p: string) => { writes.push(`create ${p}`); }),
        };
        const plugin = { t: en, settings: { pluginFolder: 'AI-Organiser', presentationOutputFolder: 'Presentations', protectedFolders: ['Private'], ...settings } };
        return { ctx: { app: { vault }, plugin, fullPlugin: plugin } as never, writes };
    }
    const html = '<html><body><h1>Deck</h1></body></html>';

    it('writes in an unprotected output folder', async () => {
        const { ctx, writes } = makeCtx({});
        await new PresentationExporter().writeHtml(ctx, html);
        expect(writes).toContain('create AI-Organiser/Presentations/Deck.html');
    });

    it('refuses a folder setting that leads into a protected folder, creating nothing', async () => {
        const { ctx, writes } = makeCtx({ presentationOutputFolder: '../Private' });
        await expect(new PresentationExporter().writeHtml(ctx, html))
            .rejects.toThrow(formatGuidance(describeError(en, 'protected-path')));
        expect(writes).toEqual([]);
    });
});

describe('batch results', () => {
    it('counts a returned failure as a failure and names the note', async () => {
        const result = await new BatchProcessor({ silent: true }).processBatch(files(3),
            async (f: { path: string }) => (f.path === 'n1.md' ? { success: false, message: 'locked' } : undefined));
        expect(result).toMatchObject({ success: false, processed: 3, successCount: 2 });
        expect(result.errors).toEqual([{ file: 'n1.md', error: 'locked' }]);
    });

    it('a cancel does not stick to the next batch', async () => {
        const processor = new BatchProcessor({ silent: true, batchSize: 1 });
        const first = await processor.processBatch(files(3), async () => { processor.cancel(); });
        expect(first.processed).toBe(1);
        expect((await processor.processBatch(files(3), async () => undefined)).processed).toBe(3);
    });

    it('clearing tags reports a failed note, and still counts a skipped one as done', async () => {
        const app = { vault: { trigger: vi.fn() }, workspace: { trigger: vi.fn() }, metadataCache: { trigger: vi.fn() } };
        const outcomes: Record<string, { success: boolean; message: string }> = {
            'n0.md': { success: true, message: 'ok' },
            'n1.md': { success: false, message: 'write failed' },
            'n2.md': { success: false, message: 'Skipped: Note has no frontmatter' },
        };
        const spy = vi.spyOn(TagUtils, 'clearTags').mockImplementation(async (_a, f) => outcomes[f.path] as never);
        const result = await new TagOperations(app as never).clearDirectoryTags(files(3));
        expect(result).toMatchObject({ success: false, successCount: 2 });
        expect(result.errors.map(e => e.file)).toEqual(['n1.md']);
        spy.mockRestore();
    });
});

describe('cluster indexes from a model', () => {
    const parse = (clusters: unknown[], count = 3) => parseClusterResponse(JSON.stringify({ clusters }), count);

    it('ignores fractional and non-numeric entries', () => {
        const clusters = parse([{ label: 'A', noteIndexes: [0.5, 1, null, true, '', '2'] }]);
        expect(clusters).toEqual([{ label: 'A', nodeIds: ['1', '2'] }]);
    });

    it('puts a note in one cluster only, and drops a cluster left empty', () => {
        const clusters = parse([
            { label: 'A', noteIndexes: [0, 1] },
            { label: 'B', noteIndexes: [1, 2] },
            { label: 'C', noteIndexes: [0, 2] },
        ]);
        expect(clusters).toEqual([{ label: 'A', nodeIds: ['0', '1'] }, { label: 'B', nodeIds: ['2'] }]);
    });
});

describe('a note renamed while its model call runs', () => {
    const answer = ok(JSON.stringify({ gtd_processing: { next_actions: [{ text: 'Do it', context: '', evidence: 'ship the report' }] } }));

    function deps(after: string | null) {
        let called = false;
        const d: SweepDeps = {
            candidates: () => ['Inbox/a.md'],
            readText: async () => 'I need to ship the report.',
            complete: async () => { called = true; return answer; },
            policy: () => ({ excludedFolders: [], excludedTags: [], excludedProperties: [], excludedTerms: [], protectedFolders: [], maxNoteChars: 20_000 }),
            ledger: () => ({}),
            currentPath: (path) => (called ? after : path),
        };
        return d;
    }
    const run = (d: SweepDeps) => runSweep(d, { maxNotes: 20, maxChars: 12_000 });

    for (const [how, after] of [['renamed', 'Private/a.md'], ['deleted', null]] as const) {
        it(`is not proposed under its old path when ${how}`, async () => {
            const res = await run(deps(after));
            expect(res.ok && res.value).toMatchObject({ notes: [], failed: 1 });
        });
    }

    it('is proposed when it stayed where it was', async () => {
        const res = await run(deps('Inbox/a.md'));
        expect(res.ok && res.value.notes.map(n => n.path)).toEqual(['Inbox/a.md']);
    });
});

describe('a fenced dashboard file', () => {
    const native = '---\nviews:\n  - type: table\n    name: T\n---\n';
    const dialect = '---\nname: Mine\ncolumns:\n  - name\n---\n';

    it('validates', () => {
        expect(validateBaseContent(native)).toBeNull();
        expect(validateBaseContent(dialect)).toBeNull();
    });

    it('can be scoped to a folder, giving one YAML document', () => {
        const service = Object.create(DashboardService.prototype) as { injectFolderFilter(c: string, f: string): string };
        for (const content of [native, dialect]) {
            const out = service.injectFolderFilter(toNativeBase(content), 'Projects');
            const doc = yaml.load(out) as { views: unknown[]; filters: unknown };
            expect(doc.views).toHaveLength(1);
            expect(doc.filters).toBe('file.inFolder("Projects")');
        }
    });

    it('with text after the closing fence is refused, not silently cut', () => {
        expect(validateBaseContent(`${native}filters: 'x'\n`)).not.toBeNull();
    });

    it('with an opening fence only is left as it is', () => {
        const open = '---\nviews:\n  - type: table\n    name: T\n';
        expect(toNativeBase(open)).toBe(open);
    });
});
