/** Times after the first hour: a prompt that asks for `mm:ss` makes the model drop the hour. */
import { describe, expect, it } from 'vitest';
import { buildMeetingGlancePrompt, buildMeetingSectionsPrompt } from '../src/services/prompts/meetingGlancePrompts';
import { buildVoiceNotePrompt } from '../src/services/prompts/voiceNotePrompts';

const SHORT = '[00:10] Anna: We start at 1:05:09 on the list.\n[59:58] Ben: The hedge is green.';
const LONG = `${SHORT}\n[1:05:09] Anna: The fence costs 900 euros.`;

describe.each([['glance', buildMeetingGlancePrompt], ['sections', buildMeetingSectionsPrompt], ['voice note', buildVoiceNotePrompt]])('%s prompt', (_n, build) => {
    it('asks for the hour when the transcript runs past one', () => {
        const p = build(LONG, 'English');
        expect(p).toContain('[h:mm:ss]');
        expect(p).toContain('"at": "h:mm:ss"');
        expect(p).toMatch(/never leave the hour out/);
        expect(p.replaceAll('h:mm:ss', '')).not.toContain('mm:ss');
        // Every line in one form, and only the stamps at the start of a line
        expect(p).toContain('[0:00:10] Anna: We start at 1:05:09 on the list.\n[0:59:58] Ben: The hedge is green.\n[1:05:09] Anna');
    });

    it('stays as it was within the hour', () => {
        const p = build(SHORT, 'English');
        expect(p).toContain('"at": "mm:ss"');
        expect(p).toContain(SHORT);
        expect(p).not.toContain('h:mm:ss');
        expect(p).not.toMatch(/hour/);
        expect(p).not.toContain('undefined');
    });
});
