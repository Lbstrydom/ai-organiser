// @vitest-environment happy-dom
/**
 * With the setting for shared task lists off, and with it on and no list ticked, everything is as it was before the feature: what is sent,
 * the windows, the note. The fixture was written by the code of 4654a90b (`GOLDEN=write`); the documents window's `chosen` view was
 * written again when its send line was put in plain words, and `chosen` and `note` when the file choice got its three
 * answers and a block with no agenda checked became "Documents" (the requests did not change).
 * The title and the drop area say "Add to this meeting" and "files" since one window takes every file (nothing else in it changed).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async (orig) => {
    const real = await orig<typeof import('./mocks/obsidian')>();
    class DomModal {
        contentEl = document.createElement('div');
        modalEl = document.createElement('div');
        constructor(public app: unknown) {}
        setTitle(t: string): void { this.modalEl.setAttribute('data-title', t); }
        onOpen(): void { /* the window's own */ }
        onClose(): void { /* the window's own */ }
        open(): void { document.body.append(this.modalEl); this.modalEl.append(this.contentEl); this.onOpen(); }
        close(): void { if (!this.modalEl.isConnected) return; this.modalEl.remove(); this.onClose(); }
    }
    return { ...real, Modal: DomModal };
});
const picker = vi.hoisted(() => ({ paths: [] as string[] }));
vi.mock('../src/ui/utils/filePickers', () => ({ tryNativeFilePicker: vi.fn(async () => picker.paths), openVaultFilePicker: vi.fn() }));

import { en } from '../src/i18n/en';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { emptyLedger } from '../src/services/meetingPipeline/meetingActionsLedger';
import { MeetingActionsReviewModal } from '../src/ui/modals/MeetingActionsReviewModal';
import { MeetingDocumentsModal } from '../src/ui/modals/MeetingDocumentsModal';
import { parseMeetingActions } from '../src/services/meetingPipeline/meetingActions';
import { planWrite } from '../src/services/meetingPipeline/meetingNoteWriter';
import { buildReviewModel } from '../src/services/meetingPipeline/reviewModel';
import { content, ID, options } from './helpers/meetingDocOffCases';
import { NOTE, noteText, world } from './helpers/meetingDocWorld';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { ACTIONS, plannerBook, TASK_BLOCK } from './helpers/taskListOffCases';
import { flush } from './helpers/testUtils';

const FIXTURE = resolve(__dirname, 'fixtures/meetingTaskOffPath.golden.json');
const recorded = (existsSync(FIXTURE) ? JSON.parse(readFileSync(FIXTURE, 'utf8')) : {}) as Record<string, unknown>;
function golden(name: string, value: unknown): void {
    const now = JSON.parse(JSON.stringify(value)) as unknown;
    if (process.env.GOLDEN === 'write') { recorded[name] = now; writeFileSync(FIXTURE, `${JSON.stringify(recorded, null, 1)}\n`); }
    expect(now).toEqual(recorded[name]);
}

const press = async (name: RegExp): Promise<void> => {
    const b = Array.from(document.body.querySelectorAll('button')).find((x) => name.test(x.textContent ?? ''));
    if (!b) throw new Error(`no button ${String(name)}`);
    b.click();
    await flush(40);
};
const html = (): string => document.body.innerHTML;

beforeEach(() => { installObsidianDomShims(); });
afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

describe('shared task lists: off', () => {
    it('is off by default', () => {
        expect((DEFAULT_SETTINGS as unknown as Record<string, unknown>).meetingTaskList ?? false).toBe(false);
    });

    it.each(['off', 'on, and no list ticked'])('asks and writes the same for a Planner export and a screenshot: %s', async (setting) => {
        const on = setting !== 'off';
        const w = await world(on ? { taskLists: () => true, meetingDay: () => '2027-01-12' } : {});
        const before = `${noteText}\n${TASK_BLOCK}\n\n${ACTIONS}`;
        w.state.files.set(NOTE, before);
        picker.paths = ['C:\\invented\\Team plan.xlsx', 'C:\\invented\\board.png'];
        w.state.disk.set(picker.paths[0], plannerBook([['t1', 'Training plan', 'Team', 'In progress', 'Anna Example', '2027-01-20', '', ''], ['t2', 'phased rollout', 'Team', 'Completed', '', '', '', '']]));
        const png = new Uint8Array(40);
        png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        new DataView(png.buffer).setUint32(16, 800);
        new DataView(png.buffer).setUint32(20, 600);
        w.state.disk.set(picker.paths[1], png);
        w.state.pictureReply = '{"pictures":[{"p":"P1","text":"Labels | Ben","complete":true}]}';
        w.state.reply = '{"links":[{"t":"T1","d":["D1.1"]}]}';
        new MeetingDocumentsModal({} as never, { t: en } as never, w.service, NOTE).open();
        await flush(40);
        await press(/^Choose a file$/);
        // On, the window asks of each file what it is; a Planner export comes as the team's list, so the person chooses "document".
        if (on) { document.querySelector<HTMLInputElement>('input[data-ctl^="what-document-"]')?.click(); await flush(40); }
        const chosen = html();
        await press(/^Send to /);
        const found = html();
        await press(/^Add to note$/);
        if (on) {
            const was = recorded.documents as { prompts: string[]; pictures: number; note: string };
            expect([w.state.texts, w.state.pictures, w.state.files.get(NOTE)]).toEqual([was.prompts, was.pictures, was.note]);
            expect(chosen).toContain('what-list-');
            return;
        }
        golden('documents', { chosen, found, prompts: w.state.texts, pictures: w.state.pictures, note: w.state.files.get(NOTE), done: html() });
    });

    it('writes the summary into a note that holds a block as before', () => {
        const current = `---\naio-meeting-id: ${ID}\n---\n# 2026-01-01 09.00\n\n![[a.mp3]]\n\n${TASK_BLOCK}\n`;
        golden('writer', [false, true].map((documents) => planWrite(current, { meetingId: ID, kind: 'meeting' }, content(), { ...options('w1'), ...(documents ? { documents } : {}) })));
    });

    it('reviews and selects the actions as before', async () => {
        const note = `${noteText}\n${TASK_BLOCK}\n\n${ACTIONS}`;
        const scanned = { notePath: NOTE, title: 'Plan', recorded: '2027-01-12', meetingId: ID, voice: false, parsed: parseMeetingActions(note, ['Louis'], false) };
        const model = await buildReviewModel([scanned], emptyLedger(), []);
        const service = { open: async () => ({ ok: true, value: model }), reviewer: () => 'this', canSend: () => true, hasSecret: async () => true, files: { unreadable: 0, unshared: null } };
        new MeetingActionsReviewModal({} as never, { t: en, settings: DEFAULT_SETTINGS } as never, service as never, NOTE).open();
        await flush(40);
        const opened = html();
        (document.querySelector('.ai-organiser-meeting-all input') as HTMLInputElement).click();
        await flush(40);
        golden('review', { model, opened, selected: html(), ticked: Array.from(document.querySelectorAll<HTMLInputElement>('li input[type=checkbox]')).map((b) => b.checked) });
    });
});
