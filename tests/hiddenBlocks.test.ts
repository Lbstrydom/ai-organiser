/** The data block of a transcript and the narration block are the plugin's own: no model, index, summary property or preview gets them. */
import { describe, it, expect } from 'vitest';
import { toModelText } from '../src/utils/excalidrawContent';
import { previewText } from '../src/utils/previewText';
import { setAsideDataBlocks } from '../src/utils/hiddenBlocks';
import { MigrationService } from '../src/services/migrationService';

const NARRATION = '<!-- AIO-NARRATION:START -->\n🎧 ![[AI-Organiser/Narrations/a.mp3]]\n<!-- AIO-NARRATION:END -->';
const DATA = '<!-- ai-organiser-transcript-json v=1 enc=base64\neyJzZWdtZW50cyI6W119\n-->';
const note = `---\ntags: [a]\n---\n${NARRATION}\n\nThe medlar harvest was late this year and the fruit was small.\n\n${DATA}\n`;

describe('the plugin\'s own blocks in a note', () => {
    it('are not part of the text a model or an index reads', () => {
        const read = toModelText(note);
        expect(read).toContain('medlar harvest');
        expect(read).not.toMatch(/AIO-NARRATION|\.mp3|transcript-json|eyJzZWdt/);
    });
    it('are not shown in a preview', () => {
        expect(previewText(note)).toBe('The medlar harvest was late this year and the fruit was small.');
    });
    it('are not the summary of a note', () => {
        const take = (MigrationService.prototype as unknown as { extractSummaryFromContent(c: string): string | null }).extractSummaryFromContent;
        expect(take.call({}, note)).toContain('medlar harvest');
    });
    it('stay where they were when a rewrite of the text is put back', () => {
        const aside = setAsideDataBlocks(note.slice(note.indexOf(NARRATION)));
        expect(aside.text).not.toMatch(/AIO-NARRATION|transcript-json/);
        expect(aside.back('La récolte.')).toBe(`${NARRATION}\n\nLa récolte.\n\n${DATA}`);
    });
    it('leave a note without them as the same string', () => {
        const plain = 'Just words.\n';
        expect(toModelText(plain)).toBe(plain);
        expect(setAsideDataBlocks(plain).back('x')).toBe('x');
    });
});
