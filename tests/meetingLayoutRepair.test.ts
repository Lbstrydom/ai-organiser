// @vitest-environment happy-dom
/**
 * Repair (plan meeting-note-exec-layout, phase 5): the service never rejects and tells an unreadable note from an ineligible one, and the
 * window shows the button only for the message that asked, keeping it hidden when the check fails.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const edits = vi.hoisted(() => ({ calls: 0, fail: false }));
vi.mock('../src/services/noteEdit/applyNoteEdit', () => ({ applyNoteEdit: async () => { edits.calls++; if (edits.fail) throw new Error('disk'); return { ok: true, value: undefined }; } }));
vi.mock('obsidian', async (orig) => {
    const real = await orig<typeof import('./mocks/obsidian')>();
    class DomModal {
        contentEl = document.createElement('div');
        modalEl = document.createElement('div');
        constructor(public app: unknown) { this.modalEl.setAttribute('role', 'dialog'); }
        setTitle(t: string): void { this.modalEl.setAttribute('aria-label', t); }
        onOpen(): void { /* the window's own */ }
        onClose(): void { /* the window's own */ }
        open(): void { document.body.append(this.modalEl); this.modalEl.append(this.contentEl); this.onOpen(); }
        close(): void { if (!this.modalEl.isConnected) return; this.modalEl.remove(); this.onClose(); }
    }
    return { ...real, Modal: DomModal };
});

import { TFile } from 'obsidian';
import { en } from '../src/i18n/en';
import { err, ok, type Result } from '../src/core/result';
import { REPAIR_FAILED, repairAvailability, repairLayoutKey } from '../src/services/meetingPipeline/layoutRepair';
import * as repairModule from '../src/services/meetingPipeline/layoutRepair';
import { MeetingNoteChangesModal } from '../src/ui/modals/MeetingNoteChangesModal';
import { installObsidianDomShims } from './helpers/obsidianDom';

const BRIEF_LOST = [
    '---', 'aio-meeting-id: m1', '---', '<!-- aio:meeting-glance layout=brief write=w1 -->', '## Bottom line', '', '- x', '<!-- /aio:meeting-glance -->', '',
    '## Next steps', '', '- [ ] Do it ^aio-aaaaaa', '',
].join('\n');
const pluginWith = (read: () => Promise<string>, present = true) => {
    const file = Object.assign(new TFile(), { path: 'M/n.md' });
    return { t: en, app: { vault: { getAbstractFileByPath: () => (present ? file : null), read } } } as never;
};

beforeEach(() => { edits.calls = 0; edits.fail = false; installObsidianDomShims(); });
afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

describe('the Repair service', () => {
    it('returns an error, and edits nothing, when the read fails or the note is gone', async () => {
        const failing = pluginWith(async () => { throw new Error('disk'); });
        expect(await repairLayoutKey(failing, 'M/n.md')).toEqual({ ok: false, error: REPAIR_FAILED });
        expect(await repairLayoutKey(pluginWith(async () => BRIEF_LOST, false), 'M/n.md')).toEqual({ ok: false, error: 'plaud-process-note-changed' });
        expect(edits.calls).toBe(0);
    });
    it('tells an unreadable note from one Repair may not change', async () => {
        expect(await repairAvailability(pluginWith(async () => { throw new Error('disk'); }), 'M/n.md')).toEqual({ ok: false, error: REPAIR_FAILED });
        expect(await repairAvailability(pluginWith(async () => '# plain'), 'M/n.md')).toEqual({ ok: true, value: false });
        expect(await repairAvailability(pluginWith(async () => BRIEF_LOST), 'M/n.md')).toEqual({ ok: true, value: true });
    });
    it('a write that throws is an I/O failure, not the layout problem', async () => {
        edits.fail = true;
        expect(await repairLayoutKey(pluginWith(async () => BRIEF_LOST), 'M/n.md')).toEqual({ ok: false, error: REPAIR_FAILED });
    });
    it('edits once for an eligible note', async () => {
        expect(await repairLayoutKey(pluginWith(async () => BRIEF_LOST), 'M/n.md')).toEqual({ ok: true, value: undefined });
        expect(edits.calls).toBe(1);
    });
});

describe('the Repair button', () => {
    const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };
    const repairButton = (): HTMLButtonElement => Array.from(document.querySelectorAll('button')).find((b) => b.textContent === en.noteChanges.repairLayout)!;
    const box = (): HTMLTextAreaElement => document.querySelector('textarea')!;
    async function readWith(codes: string[]): Promise<void> {
        const service = { read: async (): Promise<Result<never>> => err(codes.shift()!), prepare: async () => ok(null), save: async () => ok(null), refresh: async () => ok(null) };
        new MeetingNoteChangesModal({} as never, { t: en, app: {} } as never, service as never, 'M/n.md').open();
        box().value = 'something';
        box().dispatchEvent(new Event('input'));
    }
    const read = async (): Promise<void> => { box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true })); await flush(); };
    function deferred(): { promise: Promise<Result<boolean>>; resolve(v: Result<boolean>): void; reject(e: unknown): void } {
        let resolve!: (v: Result<boolean>) => void;
        let reject!: (e: unknown) => void;
        const promise = new Promise<Result<boolean>>((a, b) => { resolve = a; reject = b; });
        return { promise, resolve, reject };
    }

    it('is shown when the note can be repaired', async () => {
        vi.spyOn(repairModule, 'repairAvailability').mockResolvedValue(ok(true));
        await readWith(['meeting-note-layout-unclear']);
        await read();
        expect(repairButton().classList.contains('ai-organiser-hidden')).toBe(false);
    });
    it('stays hidden when the answer comes after the message was replaced', async () => {
        const late = deferred();
        vi.spyOn(repairModule, 'repairAvailability').mockReturnValue(late.promise);
        await readWith(['meeting-note-layout-unclear', 'plaud-process-note-changed']);
        await read();
        await read();
        late.resolve(ok(true));
        await flush();
        expect(repairButton().classList.contains('ai-organiser-hidden')).toBe(true);
    });
    it('stays hidden when the check fails or rejects', async () => {
        const failing = deferred();
        vi.spyOn(repairModule, 'repairAvailability').mockReturnValueOnce(failing.promise).mockResolvedValueOnce(err(REPAIR_FAILED));
        await readWith(['meeting-note-layout-unclear', 'meeting-note-layout-unclear']);
        await read();
        failing.reject(new Error('boom'));
        await flush();
        expect(repairButton().classList.contains('ai-organiser-hidden')).toBe(true);
        await read();
        expect(repairButton().classList.contains('ai-organiser-hidden')).toBe(true);
    });
    it('a failed or thrown Repair shows its own guidance and is not offered again (gate C8)', async () => {
        for (const outcome of [() => Promise.reject(new Error('disk')), () => Promise.resolve(err(REPAIR_FAILED))]) {
            document.body.replaceChildren();
            const asked = vi.spyOn(repairModule, 'repairAvailability').mockResolvedValue(ok(true));
            const repaired = vi.spyOn(repairModule, 'repairLayoutKey').mockImplementation(outcome as never);
            await readWith(['meeting-note-layout-unclear']);
            await read();
            expect(asked).toHaveBeenCalledTimes(1);
            repairButton().click();
            await flush();
            expect(repaired).toHaveBeenCalledTimes(1);
            expect(document.body.textContent).toContain(en.guidance['meeting-layout-repair-failed'].message);
            expect(document.body.textContent).not.toContain(en.guidance['meeting-note-layout-unclear'].message);
            expect(repairButton().classList.contains('ai-organiser-hidden')).toBe(true);
            expect(asked).toHaveBeenCalledTimes(1);
            vi.restoreAllMocks();
        }
    });
});

