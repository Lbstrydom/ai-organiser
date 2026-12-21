/**
 * The classic meeting summary is frozen: its prompt and its rendering are pinned byte for byte to the output of the code before the
 * sections layout existed (golden file generated from origin/main 27648d9f). Classic is the default, and stored content without a
 * `schemaVersion` keeps rendering this way.
 */
import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { renderGlance, renderNoteBody, type Glance, type NoteContent } from '../src/services/meetingPipeline/meetingNoteFormat';
import { buildMeetingGlancePrompt } from '../src/services/prompts/meetingGlancePrompts';
import { DEFAULT_SETTINGS, migrateOldSettings } from '../src/core/settings';

const golden = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'meeting-glance-classic.golden.json'), 'utf8')) as Record<string, string>;
const glance: Glance = {
    purpose: 'Agree the delivery plan', coreIssue: 'Engines slip to 2030 — "premium" slot',
    keyFacts: [{ text: 'Total need is 140 MW', at: '05:40' }, { text: 'Best indication 2030', at: '1:03:12' }],
    options: ['Interim 9L32 engines', 'Phased deployment'], nextSteps: ['Ask lenders'],
};
const content: NoteContent = {
    kind: 'meeting', glance,
    actions: [{ text: 'Check 9L32 capacity', owner: 'Louis', due: '2026-12-20', at: '07:00' }, { text: 'Update the group', owner: 'Trevor' }],
    minutes: '## Discussion\n\n- [ ] item\n- point', title: 'Bolivia power review',
};
const ids = (): (() => string) => { let i = 0; return () => `id${String(i++).padStart(4, '0')}`; };

describe('classic meeting summary (frozen)', () => {
    it('the classic prompt is unchanged', () => {
        expect(buildMeetingGlancePrompt('[00:01] Speaker 1: hello', 'British English')).toBe(golden.prompt);
    });
    it('a classic glance renders exactly as before, including an empty one', () => {
        expect(renderGlance(glance, 'w1')).toBe(golden.glance);
        expect(renderGlance({ keyFacts: [], options: [], nextSteps: [] }, 'w2')).toBe(golden.empty);
    });
    it('a whole classic note body renders exactly as before', () => {
        expect(renderNoteBody(content, { writeId: 'w3', myNames: ['Louis'], newId: ids(), transcriptPath: 'Inbox/x transcript.md' })).toBe(golden.body);
    });
    it('classic is the default, and anything but an explicit sections choice migrates to classic', () => {
        expect(DEFAULT_SETTINGS.meetingSummaryStyle).toBe('classic');
        for (const [stored, want] of [[undefined, 'classic'], ['cards', 'classic'], [true, 'classic'], ['sections', 'sections'], ['classic', 'classic']] as const) {
            const o = (stored === undefined ? {} : { meetingSummaryStyle: stored }) as unknown as Parameters<typeof migrateOldSettings>[0];
            migrateOldSettings(o);
            expect((o as unknown as { meetingSummaryStyle: string }).meetingSummaryStyle).toBe(want);
        }
    });
});
