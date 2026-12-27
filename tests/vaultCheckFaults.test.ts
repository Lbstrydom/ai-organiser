// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';
import { TFile } from 'obsidian';
import { FolderScopePickerModal } from '../src/ui/modals/FolderScopePickerModal';
import { detectSourcesFromContent } from '../src/utils/sourceDetection';
import { detectEmbeddedContent } from '../src/utils/embeddedContentDetector';

const NOTE = '<!-- AIO-NARRATION:START -->\n![[Audio/said.mp3]]\n<!-- AIO-NARRATION:END -->\nMy own words, and ![[talk.mp3]]\n';

describe('found in the test vault', () => {
    it('a file with the name of the folder is not taken for the folder', async () => {
        const vault = { getAbstractFileByPath: () => Object.assign(new TFile(), { path: 'Boards' }), createFolder: vi.fn() };
        const make = (FolderScopePickerModal.prototype as unknown as { makeFolder(this: unknown, path: string): Promise<void> }).makeFolder;
        await expect(make.call({ app: { vault } }, 'Boards')).rejects.toThrow();
    });

    it('the narration player is not offered as a source, and line numbers stay', () => {
        expect(detectSourcesFromContent(NOTE).audio.map((a) => a.value)).toEqual(['talk.mp3']);
        const app = { metadataCache: { getFirstLinkpathDest: () => null }, vault: { getAbstractFileByPath: () => null, getFiles: () => [] } };
        const audio = detectEmbeddedContent(app as never, NOTE).items.filter((i) => i.type === 'audio');
        expect(audio.map((a) => a.lineNumber)).toEqual([4]);
    });
});
