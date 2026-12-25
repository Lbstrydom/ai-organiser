/** Several devices with one vault each, a sync service between them, and one Google Tasks behind the person's own script. Invented names. */
import { vi } from 'vitest';
import { requestUrl } from 'obsidian';
import { sendApproved } from '../../src/services/inboxSweep/sweepCommit';
import { decisionFileId } from '../../src/core/peopleFiles';
import type { MeetingActionsService, Selection } from '../../src/services/meetingPipeline/meetingActionsService';
import type { ReviewMeeting, ReviewRow } from '../../src/services/meetingPipeline/reviewModel';
import type { TFile } from '../mocks/obsidian';
import { ChoiceWorld } from './choiceWorld';
import { buildTasksScriptV2 } from '../../src/services/googleScript/googleScriptBuilder';
import { newWorld, run, type World as FakeGoogle } from './fakeGoogleScript';

const V2 = buildTasksScriptV2({ secret: 'S', approvedListId: 'LA', approvedListIds: ['LA', 'LB'] });

export const google = { world: newWorld() as FakeGoogle, script: V2, offline: false };
export function freshGoogle(script = V2, props: Record<string, string> = {}): void {
    google.world = { ...newWorld(), props };
    google.script = script;
    google.offline = false;
    vi.mocked(requestUrl).mockImplementation((async (r: { body: string }) => {
        if (google.offline) throw new Error('offline');
        return { status: 200, text: run(google.script, google.world, r.body) };
    }) as never);
}
export const googleTasks = (): string[] => Object.values(google.world.lists).flat().map((t) => t.title);

let clock = 1;
export class Device extends ChoiceWorld {
    service!: MeetingActionsService;
    plugin2!: never;
    constructor(readonly id: string, over: Record<string, unknown> = {}) {
        super();
        this.local.set('ai-organiser-device', id);
        this.start({ tasksScriptUrl: 'https://script.google.com/macros/s/AKfycbINVENTED/exec', meetingActionsDeviceId: '', plaudImportDeviceId: '', ...over });
        const vault = (this.plugin2 as { app: { vault: Record<string, unknown> } }).app.vault;
        const process = vault.process as (f: TFile, fn: (d: string) => string) => Promise<string>;
        vault.process = async (f: TFile, fn: (d: string) => string) => { const out = await process(f, fn); f.stat = { ...f.stat, mtime: ++clock, size: out.length }; return out; };
    }
    private start(over: Record<string, unknown>): void { const b = this.build(over); this.plugin2 = b.plugin; this.service = b.service; }

    add(path: string, text: string) { const f = super.add(path, text); f.stat = { ctime: 1, mtime: ++clock, size: text.length }; return f; }

    async row(words: string): Promise<{ meeting: ReviewMeeting; row: ReviewRow } | null> {
        const open = await this.service.open();
        if (!open.ok) throw new Error(open.error);
        for (const meeting of open.value.meetings) for (const row of meeting.rows) if (row.line.text.startsWith(words)) return { meeting, row };
        return null;
    }
    async send(words: string, over: Partial<Selection> = {}): Promise<unknown> {
        const at = await this.row(words);
        return at ? this.press({ ...at, kind: 'next_action', ...over }) : 'gone';
    }
    async press(sel: Selection): Promise<unknown> {
        const out = await this.service.send([sel]);
        if (out.ok && out.value.sent > 0) { await sendApproved(this.plugin2); await this.service.afterSend(); }
        return out;
    }
    decisions(): Map<string, string> { return new Map([...this.disk].filter(([p]) => decisionFileId(p) !== null)); }
    /** A file as a sync service leaves it */
    put(path: string, text: string, mtime = ++clock): void {
        if (this.disk.get(path) === text) return;
        const f = this.files.get(path) as TFile | undefined;
        if (f) { this.disk.set(path, text); f.stat = { ...f.stat, mtime, size: text.length }; } else { this.folder(path.slice(0, path.lastIndexOf('/'))); const made = this.add(path, text); made.stat = { ...made.stat, mtime }; }
    }
}

/** Every decision file goes to every device; of two versions of one file the newer wins and the other is lost without a trace. */
export function sync(...devices: Device[]): void {
    const all = new Map<string, { text: string; mtime: number }>();
    for (const d of devices) for (const [p, text] of d.decisions()) {
        const { mtime } = (d.files.get(p) as TFile).stat;
        if (mtime > (all.get(p)?.mtime ?? 0)) all.set(p, { text, mtime });
    }
    for (const d of devices) for (const [p, f] of all) d.put(p, f.text, f.mtime);
}
