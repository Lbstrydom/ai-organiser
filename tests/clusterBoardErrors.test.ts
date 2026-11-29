// @vitest-environment happy-dom
import type { App, TFile } from 'obsidian';
import { buildClusterBoard } from '../src/services/canvas/clusterBoard';
import type { LLMFacadeContext } from '../src/services/llmFacade';

const files = ['A/One.md', 'B/Two.md'].map(path => ({
    path,
    basename: path.split('/')[1].replace('.md', ''),
    parent: { name: path.split('/')[0] }
}) as unknown as TFile);

interface Failures {
    read?: string;
    metadata?: boolean;
    open?: boolean;
}

function setup(fail: Failures = {}) {
    const created: string[] = [];
    const prompts: string[] = [];
    const app = {
        vault: {
            read: async (file: TFile) => {
                if (file.path === fail.read) throw new Error('ENOENT: no such file');
                return `body of ${file.basename}`;
            },
            getAbstractFileByPath: () => null,
            createFolder: async () => undefined,
            create: async (_path: string, data: string) => { created.push(data); }
        },
        metadataCache: {
            getFileCache: () => {
                if (fail.metadata) throw new Error('cache gone');
                return null;
            }
        },
        workspace: {
            openLinkText: async () => { if (fail.open) throw new Error('cannot open'); }
        }
    } as unknown as App;
    const llm = {
        llmService: {
            summarizeText: async (prompt: string) => {
                prompts.push(prompt);
                return { success: true, content: '{"clusters":[{"label":"All","noteIndexes":[0,1]}]}' };
            }
        }
    } as unknown as LLMFacadeContext;
    return { app, llm, created, prompts };
}

const options = {
    tag: 'topic',
    files,
    canvasFolder: 'Canvas',
    openAfterCreate: false,
    useLLMClustering: true,
    language: 'English'
};

describe('buildClusterBoard failures', () => {
    it('keeps a note it cannot read on the board, by title', async () => {
        const { app, llm, created, prompts } = setup({ read: 'B/Two.md' });

        const result = await buildClusterBoard(app, llm, options);

        expect(result.success).toBe(true);
        expect(prompts[0]).toContain('body of One');
        expect(prompts[0]).toContain('Two');
        expect(created[0]).toContain('B/Two.md');
    });

    it('returns creation-failed, without exception text, when the build throws', async () => {
        const { app, llm, created } = setup({ metadata: true });
        const sameFolder = files.map(file => ({ ...file, parent: { name: 'A' } }) as unknown as TFile);

        const result = await buildClusterBoard(app, llm, { ...options, files: sameFolder, useLLMClustering: false });

        expect(result).toEqual({ success: false, errorCode: 'creation-failed' });
        expect(created).toHaveLength(0);
    });

    it('stays successful when only opening the written board fails', async () => {
        const { app, llm, created } = setup({ open: true });

        const result = await buildClusterBoard(app, llm, { ...options, openAfterCreate: true });

        expect(result.success).toBe(true);
        expect(result.filePath).toBeDefined();
        expect(created).toHaveLength(1);
    });
});
