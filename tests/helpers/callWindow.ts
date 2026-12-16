/** The names window with an added call transcript, driven as a person does, over the simulated computers of `meetingNamesWorld`. */
import { vi } from 'vitest';
import type { PlaudRuntime } from '../../src/services/plaudImport/plaudRuntime';
import type { TranscriptLine } from '../../src/services/meetingPipeline/transcriptFile';
import { registerPlaudImportCommands } from '../../src/commands/plaudImportCommands';
import { en } from '../../src/i18n/en';
import { computer, launch, owner, rest, type Computer } from './meetingNamesWorld';

const t = en.callTranscript;
const running: PlaudRuntime[] = [];
const clock = (s: number): string => `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(Math.floor(s) % 60).padStart(2, '0')}.000`;
export const vtt = (lines: readonly TranscriptLine[]): string => `WEBVTT\n\n${lines.map((l) => `${clock(l.at)} --> ${clock(l.at + 4)}\n<v ${l.speaker}>${l.text}</v>\n`).join('\n')}`;
export function closeAll(): void { for (const el of windows()) el.remove(); for (const r of running.splice(0)) r.stop(); vi.restoreAllMocks(); }

type Command = { id: string; callback?: () => void; checkCallback?: (checking: boolean) => boolean };
export interface World { c: Computer; r: PlaudRuntime; commands: Map<string, Command>; opened: string[]; active: { path: string | null } }
export async function start(c: Computer): Promise<World> {
    const commands = new Map<string, Command>();
    const opened: string[] = [];
    const active = { path: null as string | null };
    const r = await launch(c);
    running.push(r);
    Object.assign(c.plugin, { plaudImport: r, addCommand: (x: Command) => { commands.set(x.id, x); } });
    const { app } = c.plugin;
    Object.assign(app.workspace, { openLinkText: async (p: string) => { opened.push(p); }, getActiveFile: () => (active.path === null ? null : app.vault.getFileByPath(active.path)) });
    registerPlaudImportCommands(c.plugin);
    return { c, r, commands, opened, active };
}
export const importer = (over: object = {}): Computer => owner(computer('alpha', { meetingNameSpeakers: false, meetingAddTranscript: true, ...over }));
/** Until nothing changes any more: no work is announced, and the windows, files and journal stay the same for some turns. */
export const settle = async (w: World): Promise<void> => {
    let last = '';
    let same = 0;
    for (let i = 0; i < 400 && same < 4; i++) {
        await new Promise((res) => setTimeout(res, 10));
        await rest(w.r);
        const shown = document.body.textContent ?? '';
        const now = JSON.stringify([shown, w.c.writes.length, w.c.files.size, w.c.journal(), w.opened.length]);
        const busy = [t.comparing, w.c.plugin.t.meetingNames.opening].some((x) => shown.includes(x));
        same = now === last && !busy ? same + 1 : 0;
        last = now;
    }
    if (same < 4) throw new Error('the window never came to rest');
};
export const entry = (w: World): { notePath: string; transcriptPath?: string; stage: string } => w.c.journal().rec1;
export const note = (w: World): string => w.c.files.get(entry(w).notePath)!;
export const addedFile = (w: World): string | undefined => [...w.c.files.keys()].find((p) => p.endsWith('(added).md'));
export const meetings = (w: World): string[] => [...w.c.files].filter(([p, text]) => p.startsWith('0 Inbox/') && text.includes('aio-meeting-id')).map(([p]) => p);

export const windows = (): HTMLElement[] => Array.from(document.body.children) as HTMLElement[];
export const top = (): HTMLElement => { const all = windows(); if (all.length === 0) throw new Error('no window is open'); return all[all.length - 1]; };
export const all = (): HTMLButtonElement[] => Array.from(top().querySelectorAll('button'));
export const press = async (w: World, what: string | RegExp): Promise<void> => {
    const b = all().find((x) => (typeof what === 'string' ? x.textContent === what || x.dataset.control === what : what.test(x.textContent ?? '')));
    if (!b) throw new Error(`no button ${String(what)} in: ${all().map((x) => x.textContent).join(' | ')}`);
    b.click();
    await settle(w);
};
export const tick = async (w: World, control: string): Promise<void> => { const b = top().querySelector<HTMLInputElement>(`input[data-control="${control}"]`)!; b.checked = !b.checked; b.dispatchEvent(new Event('change')); await settle(w); };
export const ticks = (): HTMLInputElement[] => Array.from(top().querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-control^="call-"]'));
export const text = (): string => top().textContent ?? '';
export const run = async (w: World, id: string, path?: string): Promise<boolean> => {
    if (path !== undefined) w.active.path = path;
    const cmd = w.commands.get(id)!;
    if (cmd.checkCallback?.(true) === false) return false;
    if (cmd.checkCallback) cmd.checkCallback(false); else cmd.callback?.();
    await settle(w);
    return true;
};
export const paste = async (w: World, what: string): Promise<void> => { const box = top().querySelector('textarea')!; box.value = what; box.dispatchEvent(new Event('input')); await press(w, t.usePaste); };
export const confirm = (w: World): Promise<void> => press(w, /^(?:Confirm|Save)/);
