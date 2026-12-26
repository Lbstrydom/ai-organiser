/** The summary window shows the note and what was found; boxes for sources that are not there wait behind one button. */
// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { en } from '../src/i18n/en';

const read = (f: string) => readFileSync(f, 'utf8');

describe('the meeting note window', () => {
    const source = read('src/ui/modals/MinutesCreationModal.ts');
    it('has one way to record, the one with the audio', () => {
        expect(source.match(/openRecorder\(\)/g)).toHaveLength(2); // the handler and the one button that calls it
        expect(source).not.toContain('renderRecordBanner');
    });
    it('names its main button after its title, and keeps it in view', () => {
        expect(en.minutes.submitButton).toBe('Make the meeting note');
        expect(read('styles.css')).toMatch(/\.ai-organiser-minutes-footer \{[^}]*position: sticky/);
    });
});

describe('the summary window', () => {
    it('keeps empty source boxes behind "Add another source", also for a plain note', () => {
        expect(read('src/ui/modals/MultiSourceModal.ts')).toContain('if (emptyCount > 0) {');
        expect(en.modals.multiSource.addOtherSources).toBe('Add another source');
    });
});
