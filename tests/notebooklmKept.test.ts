/** A NotebookLM pack takes along the documents of the note itself, not those that are only kept for later. */
import { expect, it, vi } from 'vitest';

vi.mock('obsidian', async () => await import('./mocks/obsidian'));
import { SourcePackService } from '../src/services/notebooklm/sourcePackService';
import { createTFile } from './mocks/obsidian';

it('leaves out a document that stands under "Kept for later"', async () => {
    const note = createTFile('Boats.md');
    const service = new SourcePackService({
        vault: { read: async () => '![[Hulls.pdf]]\n\n---\n\n## Kept for later\n\n### Source: Sails (2026-01-01)\n\n![[Sails.pdf]]\n', getAbstractFileByPath: () => null },
        metadataCache: { getFirstLinkpathDest: () => null },
    } as never, {} as never);
    const found = await (service as unknown as { collectLinkedDocuments(f: unknown[]): Promise<{ path: string }[]> }).collectLinkedDocuments([note]);
    expect(found.map((d) => d.path)).toEqual(['Hulls.pdf']);
});
