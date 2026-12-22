/** The filing window's rule suggestions never name one of the plugin's own folders, nor count meetings filed there. */
import { describe, it, expect, vi } from 'vitest';

vi.mock('obsidian', async () => await import('./mocks/obsidian'));
vi.mock('../src/services/inboxSweep/sweepFiling', () => ({ filingFoldersFor: () => ['3 Reference/Markets', 'AI-Organiser/Plaud transcripts', 'AI-Organiser'], pluginArchiveFolder: () => null }));
vi.mock('../src/services/projects/projectService', () => ({ getProjectService: () => null }));
vi.mock('../src/services/filing/otherFolders', async (orig) => ({ ...(await orig<object>()), pluginOwnedFolders: () => ['AI-Organiser'] }));

import { createTFile } from './mocks/obsidian';
import { planInputFor } from '../src/services/filing/filingContext';

describe('planInputFor', () => {
    it('leaves the plugin\'s own folders out of the folders the rules may suggest and of earlier meetings', () => {
        const note = createTFile('0 Inbox/Markets weekly.md') as ReturnType<typeof createTFile> & { stat: unknown };
        note.stat = { ctime: 0, mtime: 0, size: 1 };
        const earlier = createTFile('AI-Organiser/Plaud transcripts/Markets weekly review.md') as ReturnType<typeof createTFile> & { stat: unknown };
        earlier.stat = { ctime: 0, mtime: 5, size: 1 };
        const plugin = {
            settings: { paraRoots: [], sweepInboxFolders: ['0 Inbox'] },
            app: { vault: { getMarkdownFiles: () => [earlier] }, metadataCache: { getFileCache: (f: { path: string }) => (f.path === earlier.path ? { frontmatter: { 'aio-meeting-id': 'x' } } : null) } },
        };
        const input = planInputFor(plugin as never, note as never, 0);
        expect(input.folders).toEqual(['3 Reference/Markets']);
        expect(input.earlier).toEqual([]);
    });
});
