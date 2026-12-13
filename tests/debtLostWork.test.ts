/** Work that used to be lost: tasks said late in a long recording, and a cancel that still wrote the note. */
import { describe, it, expect, vi } from 'vitest';

vi.mock('obsidian', async () => await import('./mocks/obsidian'));

import AIOrganiserPlugin from '../src/main';
import { LATER_TASKS_HEADING, TASKS_LEFT_OUT, holdMachineText, spokenTasks } from '../src/services/captureInbox/spokenTasks';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { TagUtils } from '../src/utils/tagUtils';
import { App, TFile } from 'obsidian';

const filler = 'We talked about the plan for a while. '.repeat(60);
const tasksIn = (text: string): string[] => spokenTasks(text).map((t) => t.text);

describe('holding a long transcript', () => {
    it('keeps a task said after the cut, within the limit', () => {
        const full = `Remind me to open the file.\n\n${filler}\n\n\`\`\`\n${filler}\n\`\`\`\n\nRemind me to send the deck.`;
        const held = holdMachineText(full, 2000);
        expect(held.length).toBeLessThanOrEqual(2000);
        expect(held).toContain(LATER_TASKS_HEADING);
        expect(tasksIn(held).sort()).toEqual(['Remind me to open the file.', 'Remind me to send the deck.']);
    });

    it('keeps a task that only the room made for later tasks pushes out of the head', () => {
        const full = `${'x '.repeat(940)}\nTask: keep first\n${'y '.repeat(200)}\nTask: keep later\n`;
        const held = holdMachineText(full, 2000);
        expect(held.length).toBeLessThanOrEqual(2000);
        expect(tasksIn(held).sort()).toEqual(['Task: keep first', 'Task: keep later']);
    });

    it('lets a long later task take most of the room rather than losing it', () => {
        const task = 'Task: Send the signed contract and supporting documents to accounting.';
        const held = holdMachineText(`Intro\n${'ordinary words '.repeat(12)}\n${task}\n`, 200);
        expect(held.length).toBeLessThanOrEqual(200);
        expect(tasksIn(held)).toEqual([task]);
    });

    it('says so when the later tasks cannot all be carried', () => {
        const many = Array.from({ length: 40 }, (_, i) => `Task: item number ${i}.`).join('\n');
        const held = holdMachineText(`${filler}\n${many}\n`, 600);
        expect(held.length).toBeLessThanOrEqual(600);
        expect(held).toContain(TASKS_LEFT_OUT);
        expect(tasksIn(held).length).toBeGreaterThan(5);
        expect(tasksIn(held)).not.toContain(TASKS_LEFT_OUT);
    });

    it('cuts a one-line transcription between sentences, never leaving half a task', () => {
        const full = `${'We talked. '.repeat(18)}Task: send the contract to accounting. ${'More talk. '.repeat(10)}`;
        const held = holdMachineText(full, 220);
        expect(tasksIn(held)).toEqual(['Task: send the contract to accounting.']);
    });

    it('control: short text is untouched and a long one with no later task is only cut', () => {
        expect(holdMachineText('short', 2000)).toBe('short');
        expect(holdMachineText(filler, 100)).toBe('We talked about the plan for a while. We talked about the plan for a while.');
        expect(holdMachineText(`one\ntwo ${filler}`, 100)).toBe('one');
    });
});

describe('cancelling while a note is with the provider', () => {
    it.each([[true, 0], [false, 1]])('aborted=%s writes %i time(s)', async (abort, writes) => {
        const plugin = new AIOrganiserPlugin(new App() as any, { id: 'test', version: '1.0.0', name: 'Test', author: 'Test', minAppVersion: '0.0.0', description: 'Test' });
        plugin.settings = { ...DEFAULT_SETTINGS, enableTaxonomyGuardrail: false };
        const controller = new AbortController();
        Object.assign(plugin as any, {
            t: { messages: {} },
            configService: { getTaxonomyForPrompt: async () => '', getExcludedTags: async () => [] },
            taxonomyGuardrailService: { enforceTagConstraints: (tags: string[]) => ({ data: tags, issues: [] }) },
            getTaggingService: async () => ({ generateTags: async () => { if (abort) controller.abort(); return { success: true, tags: ['one'] }; } }),
            busyStatusBarEl: null,
        });
        const write = vi.spyOn(TagUtils, 'updateNoteTags').mockResolvedValue({ success: true, message: 'ok' });
        await plugin.analyzeAndTagNote(Object.assign(new TFile(), { path: 'a.md' }) as never, 'words', { signal: controller.signal });
        expect(write).toHaveBeenCalledTimes(writes);
        write.mockRestore();
    });
});
