/**
 * Findings of the live front-end test of the Plaud meeting pipeline: each one pinned so it cannot return.
 */
import { describe, it, expect, vi } from 'vitest';
import type { Plugin } from 'obsidian';
import { DEFAULT_SETTINGS, type AIOrganiserSettings } from '../src/core/settings';
import { meetingActionsDestination, meetingWaitingDestination } from '../src/services/meetingPipeline/meetingDestination';
import { plaudAudioFolder, plaudSidecarFolder } from '../src/services/plaudImport/plaudGate';
import { encodeWav16, mixToMono } from '../src/utils/audioToWav';
import { ProcessingJournalStore } from '../src/services/meetingPipeline/processingJournalStore';
import { emptyJournal, type JournalEntry } from '../src/services/meetingPipeline/processingJournal';
import { renderNoteBody } from '../src/services/meetingPipeline/meetingNoteFormat';

vi.stubGlobal('window', globalThis);

const lists = (over: Partial<AIOrganiserSettings>): Pick<AIOrganiserSettings, 'meetingActionsListId' | 'meetingWaitingListId' | 'tasksListId' | 'tasksLists'> => ({
    meetingActionsListId: '', meetingWaitingListId: '', tasksListId: 'MAIN', tasksLists: [{ id: 'INB', title: 'Inbox', needsDate: false }, { id: 'WAIT', title: 'Waiting Set Time', needsDate: true }], ...over,
});

describe('where meeting actions are sent', () => {
    it('an empty choice uses the list named Inbox, not the main list', () => {
        expect(meetingActionsDestination(lists({}))).toEqual({ id: 'INB', title: 'Inbox' });
    });
    it('an explicit choice wins over Inbox', () => {
        expect(meetingActionsDestination(lists({ meetingActionsListId: 'WAIT' }))).toEqual({ id: 'WAIT', title: 'Waiting Set Time' });
    });
    it('with no Inbox list the main list is used', () => {
        expect(meetingActionsDestination(lists({ tasksLists: [] }))).toEqual({ id: 'MAIN', title: '' });
    });
    it('waiting for follows next actions unless it is chosen', () => {
        expect(meetingWaitingDestination(lists({})).id).toBe('INB');
        expect(meetingWaitingDestination(lists({ meetingWaitingListId: 'WAIT' })).id).toBe('WAIT');
    });
    it('nothing known at all is empty, so sending stays off', () => {
        expect(meetingActionsDestination(lists({ tasksListId: '', tasksLists: [] })).id).toBe('');
    });
});

describe('generated audio and transcript folders never land in an inbox', () => {
    const base = (over: Partial<AIOrganiserSettings>): AIOrganiserSettings => ({ ...DEFAULT_SETTINGS, pluginFolder: 'AI-Organiser', sweepInboxFolders: ['0 Inbox'], ...over });
    it('an output root that IS the inbox falls back to the plugin folder', () => {
        const s = base({ outputRootFolder: '0 Inbox' });
        expect(plaudAudioFolder(s)).toBe('AI-Organiser/Plaud recordings');
        expect(plaudSidecarFolder(s)).toBe('AI-Organiser/Plaud transcripts');
    });
    it('a normal vault keeps the usual folders', () => {
        const s = base({ outputRootFolder: '' });
        expect(plaudAudioFolder(s)).toBe('AI-Organiser/Recordings/Plaud');
        expect(plaudSidecarFolder(s)).toMatch(/Plaud$/);
        expect(plaudSidecarFolder(s).startsWith('AI-Organiser/')).toBe(true);
    });
});

describe('WAV re-encoding for a service that cannot decode Opus', () => {
    it('writes a 16 kHz mono 16-bit header and clamps samples', () => {
        const wav = encodeWav16(Float32Array.from([0, 1, -1, 2, -2]), 16000);
        const v = new DataView(wav.buffer);
        expect(String.fromCharCode(...wav.slice(0, 4))).toBe('RIFF');
        expect(String.fromCharCode(...wav.slice(8, 12))).toBe('WAVE');
        expect(v.getUint16(22, true)).toBe(1);
        expect(v.getUint32(24, true)).toBe(16000);
        expect(v.getUint16(34, true)).toBe(16);
        expect(v.getUint32(40, true)).toBe(10);
        expect(v.getInt16(44 + 2, true)).toBe(0x7fff);
        expect(v.getInt16(44 + 4, true)).toBe(-0x8000);
        expect(v.getInt16(44 + 6, true)).toBe(0x7fff);
    });
    it('mixes channels by averaging', () => {
        expect(Array.from(mixToMono([Float32Array.from([1, 0]), Float32Array.from([0, 1])]))).toEqual([0.5, 0.5]);
    });
});

describe('two writers of the processing record in one process', () => {
    const entry = (id: string): JournalEntry => ({ plaudId: id, meetingId: '123e4567-e89b-42d3-a456-426614174000', kind: 'meeting', kindSource: 'guessed', notePath: 'a.md', audioPath: 'a.ogg', audioSha256: 'x', stage: 'queued', attempts: 0, at: '2026-01-01T00:00:00.000Z' });
    function fakePlugin(): Plugin {
        let data: Record<string, unknown> = {};
        const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 1));
        return {
            loadData: async () => { await tick(); return JSON.parse(JSON.stringify(data)); },
            saveData: async (d: Record<string, unknown>) => { await tick(); data = JSON.parse(JSON.stringify(d)); },
        } as unknown as Plugin;
    }
    it('overlapping saves both land, with no spurious conflict and no lost entry', async () => {
        const store = new ProcessingJournalStore(fakePlugin());
        expect((await store.load()).ok).toBe(true);
        const a = store.get(); a.entries.p1 = entry('p1');
        const first = store.save(a);
        const b = store.get(); b.entries.p2 = entry('p2'); // built while the first save is still in flight
        const second = store.save(b);
        expect((await first).ok).toBe(true);
        expect((await second).ok).toBe(true);
        expect(Object.keys(store.get().entries).sort()).toEqual(['p1', 'p2']);
        const reload = new ProcessingJournalStore((store as unknown as { plugin: Plugin }).plugin);
        expect(Object.keys((await reload.load()).ok ? reload.get().entries : {}).sort()).toEqual(['p1', 'p2']);
        expect(emptyJournal().v).toBe(1);
    });
});

describe('note format details', () => {
    it('a key fact carries its time in plain parentheses', () => {
        const body = renderNoteBody({ kind: 'meeting', glance: { purpose: 'P', keyFacts: [{ text: 'Revenue up', at: '00:21' }], options: [], nextSteps: [] }, actions: [], minutes: '## Minutes' }, { writeId: 'w', myNames: ['Louis'], newId: () => 'abcdef' });
        expect(body).toContain('Revenue up (00:21)');
        expect(body).not.toContain('([');
    });
});

describe('a diarization label is not an owner', () => {
    it('Speaker 2 files under Unassigned, a real name stays', async () => {
        const { ownerHeading } = await import('../src/services/meetingPipeline/meetingNoteFormat');
        expect(ownerHeading('Speaker 2', ['Louis'])).toBe('Unassigned');
        expect(ownerHeading('speaker1', ['Louis'])).toBe('Unassigned');
        expect(ownerHeading('Priya', ['Louis'])).toBe('Priya');
        expect(ownerHeading('Louis Strydom', ['Louis'])).toBe('Louis');
    });
});

describe('the actions record does not report a conflict after its own save', () => {
    it('a second save succeeds when revisions were built with their fields in another order', async () => {
        const { MeetingActionsLedgerStore } = await import('../src/services/meetingPipeline/meetingActionsLedgerStore');
        let data: Record<string, unknown> = {};
        const plugin = { loadData: async () => JSON.parse(JSON.stringify(data)), saveData: async (d: Record<string, unknown>) => { data = JSON.parse(JSON.stringify(d)); } } as unknown as Plugin;
        const files = new Map<string, string>();
        const adapter = { exists: async (p: string) => files.has(p) || p.endsWith('/dir'), read: async (p: string) => files.get(p) ?? '', append: async (p: string, t: string) => { files.set(p, (files.get(p) ?? '') + t); }, write: async (p: string, t: string) => { files.set(p, t); }, mkdir: async () => undefined };
        const store = new MeetingActionsLedgerStore(plugin, adapter, () => 'dir', () => 'dev1');
        expect((await store.load()).ok).toBe(true);
        // `at` first and `kind` last: not the order the decoder produces.
        const rev = (n: number) => ({ at: '2026-12-12T10:00:00.000Z', state: 'dismissed', decision: 'dismiss', text: 'x', fingerprint: `f${n}`, rev: 1, kind: 'next_action' }) as never;
        const first = store.get(); first.entries['m#a'] = { revisions: [rev(1)] }; first.lastSeq = 1;
        expect((await store.save(first, null)).ok).toBe(true);
        const second = store.get(); second.entries['m#b'] = { revisions: [rev(2)] }; second.lastSeq = 2;
        const r = await store.save(second, null);
        expect(r.ok).toBe(true);
    });
});

describe('a failed save of the processing record', () => {
    it('does not leave its change visible to the next writer', async () => {
        let fail = false;
        let data: Record<string, unknown> = {};
        const plugin = {
            loadData: async () => JSON.parse(JSON.stringify(data)),
            saveData: async (d: Record<string, unknown>) => { if (fail) throw new Error('disk full'); data = JSON.parse(JSON.stringify(d)); },
        } as unknown as Plugin;
        const store = new ProcessingJournalStore(plugin);
        expect((await store.load()).ok).toBe(true);
        fail = true;
        const a = store.get();
        a.entries.p1 = { plaudId: 'p1', meetingId: '123e4567-e89b-42d3-a456-426614174000', kind: 'meeting', kindSource: 'guessed', notePath: 'a.md', audioPath: 'a.ogg', audioSha256: 'x', stage: 'queued', attempts: 0, at: '2026-01-01T00:00:00.000Z' } as JournalEntry;
        expect((await store.save(a)).ok).toBe(false);
        expect(Object.keys(store.get().entries)).toEqual([]);
    });
});

describe('a save queued behind a failed one', () => {
    it('is refused, not written with the failed change inside it', async () => {
        let fail = true;
        let data: Record<string, unknown> = {};
        const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 1));
        const plugin = {
            loadData: async () => { await tick(); return JSON.parse(JSON.stringify(data)); },
            saveData: async (d: Record<string, unknown>) => { await tick(); if (fail) throw new Error('disk full'); data = JSON.parse(JSON.stringify(d)); },
        } as unknown as Plugin;
        const store = new ProcessingJournalStore(plugin);
        expect((await store.load()).ok).toBe(true);
        const mk = (id: string) => ({ plaudId: id, meetingId: '123e4567-e89b-42d3-a456-426614174000', kind: 'meeting', kindSource: 'guessed', notePath: 'a.md', audioPath: 'a.ogg', audioSha256: 'x', stage: 'queued', attempts: 0, at: '2026-01-01T00:00:00.000Z' }) as JournalEntry;
        const a = store.get(); a.entries.p1 = mk('p1');
        const first = store.save(a);
        const b = store.get(); b.entries.p2 = mk('p2');
        const second = store.save(b);
        expect((await first).ok).toBe(false);
        fail = false;
        expect((await second).ok).toBe(false);
        const reload = new ProcessingJournalStore(plugin);
        await reload.load();
        expect(Object.keys(reload.get().entries)).toEqual([]);
    });
});

describe('a picked list that is no longer approved', () => {
    it('falls back to automatic', () => {
        const s = { ...DEFAULT_SETTINGS, meetingActionsListId: 'gone', tasksListId: 'main', tasksLists: [{ id: 'main', title: 'Main' }, { id: 'in', title: 'Inbox' }] } as AIOrganiserSettings;
        expect(meetingActionsDestination(s).id).toBe('in');
    });
});
