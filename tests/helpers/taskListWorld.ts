/** The documents service with shared task lists on, an invented meeting, an invented plan and a scripted model. */
import { renderTranscriptFile } from '../../src/services/meetingPipeline/transcriptFile';
import type { DocumentsPorts } from '../../src/services/meetingPipeline/meetingDocs/meetingDocumentsService';
import { ID, NOTE, noteText, TALK, world } from './meetingDocWorld';
import { ACTIONS, plannerBook } from './taskListOffCases';

export const PLAN = 'C:\\invented\\Team plan.xlsx';
export const LINES: Array<[string, string]> = [
    ['Anna Example', 'the price list went out on Monday so that one is done'],
    ['Ben Example', 'for the training plan I need until the 3rd of February'],
    ['Clara Example', 'the website texts will be ready sometime end of the month'],
    ['Anna Example', 'the budget sheet is fine as it is thank you'],
];
export const ROWS: string[][] = [
    ['t1', 'Supplier price list', 'Buying', 'In progress', 'Anna Example', '2027-01-15', '', ''],
    ['t2', 'Training plan', 'People', 'In progress', 'Ben Example', '2027-01-20', '', ''],
    ['t3', 'Website texts', 'Buying', 'Not started', 'Anna Example', '2027-01-18', '', ''],
    ['t4', 'Budget sheet', 'Buying', 'In progress', 'Anna Example', '2027-01-30', '', ''],
    ['t5', 'Warehouse labels', 'People', 'Not started', 'Ben Example', '2027-01-22', '', ''],
    ['t6', 'Old printer contract', 'People', 'Completed', 'Ben Example', '2026-12-01', '', ''],
];
export const talkFile = (lines = LINES): string => renderTranscriptFile(ID, 'op1', lines.map(([speaker, text], i) => ({ at: 60 + i * 60, speaker, text })));
export const before = `${noteText}\n${ACTIONS}`;

type Kind = 'find' | 'pairs' | 'check' | 'check-actions' | 'document';
export const kindOf = (prompt: string): Kind => (/went through a shared task list/.test(prompt) ? 'find' : /Find, for each action/.test(prompt) ? 'pairs' : /a piece of a meeting's talk/.test(prompt) ? 'check'
    : /Say whether one of the tasks is the same/.test(prompt) ? 'check-actions' : 'document');

/** What the model says about a task of the check, by its key. */
export const EVENTS: Record<string, { kind: string; how: string; value: string; t: string; words: string }> = {
    K1: { kind: 'done', how: 'agreed', value: '', t: 'T1', words: 'the price list went out on Monday' },
    K2: { kind: 'date', how: 'agreed', value: '2027-02-03', t: 'T2', words: 'I need until the 3rd of February' },
    K3: { kind: 'date', how: 'agreed', value: '', t: 'T3', words: 'will be ready sometime end of the month' },
};
export interface Asked { kind: Kind; prompt: string }
export type Say = (kind: Kind, prompt: string, n: number) => { success: boolean; content?: string; truncated?: boolean } | undefined;

/** Answers as a good model would for the invented meeting. */
export function answer(kind: Kind, prompt: string): string {
    if (kind === 'find') return JSON.stringify({ tasks: ([['K1', 'T1', 'done'], ['K2', 'T2', 'date'], ['K3', 'T3', 'date'], ['K4', 'T4', null]] as const).map(([k, t, c]) => ({ k, t: [t], c: c ? [c] : [] })), more: false });
    if (kind === 'pairs') return '{"actions":[{"a":"A1","k":["K2"]}]}';
    const ids = [...prompt.matchAll(/<item id="(C\d+)">\n<(?:tasks|action)>\n([\s\S]*?)<\/item>/g)];
    if (kind === 'check') {
        return JSON.stringify({ items: ids.map(([, id, body]) => {
            const talk = body.slice(body.indexOf('<talk>'));
            const key = (['K1', 'K2', 'K3', 'K4'] as const).find((k, i) => id === `C${i + 1}` && talk !== '') ?? 'none';
            return { id, task: key, events: EVENTS[key] ? [EVENTS[key]] : [], more: false };
        }) });
    }
    if (kind === 'check-actions') return JSON.stringify({ items: ids.map(([, id]) => ({ id, task: 'K2', is: 'same work', inAction: 'training plan', inTask: 'Training plan' })) });
    return '{"links":[{"t":"T1","d":["D1.2"]}]}';
}

export async function listWorld(extra: Partial<DocumentsPorts> = {}, rows: string[][] = ROWS, headings?: string[]) {
    const asked: Asked[] = [];
    const control: { say?: Say; on: boolean; names: Array<[string, string]> | null } = { on: true, names: null };
    const w = await world({
        taskLists: () => control.on,
        meetingDay: () => '2027-01-12',
        namedLines: async () => control.names?.map(([speaker, text], i) => ({ at: 60 + i * 60, speaker, text })) ?? null,
        askText: async (prompt) => {
            const kind = kindOf(prompt);
            asked.push({ kind, prompt });
            return control.say?.(kind, prompt, asked.length) ?? { success: true, content: answer(kind, prompt) };
        },
        ...extra,
    });
    w.state.files.set(NOTE, before);
    w.state.files.set(TALK, talkFile());
    w.state.disk.set(PLAN, plannerBook(rows, headings));
    return { ...w, asked, control, note: () => w.state.files.get(NOTE) ?? '' };
}
export type ListWorld = Awaited<ReturnType<typeof listWorld>>;

/** The plan, read and ticked as a shared task list with the columns the plugin suggests. */
export async function picked(w: ListWorld, change: object = {}) {
    const opened = await w.service.open(NOTE);
    if (!opened.ok) throw new Error(opened.error);
    const file = await w.service.read({ diskPath: PLAN }, { notes: false, hidden: false });
    if (!file.ok) throw new Error(file.error);
    const suggested = w.service.suggestList(file.value);
    if (!suggested) throw new Error('no list');
    return { file: file.value, chosen: [{ picked: file.value, pictures: false, list: { ...suggested.options, ...change } }], planner: suggested.planner };
}
