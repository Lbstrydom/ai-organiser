/** Made-up tasks, talk and answers for the comparison. */
import type { TaskRow } from '../../src/services/meetingPipeline/meetingDocs/taskList';
import { spokenPassages, type NoteAction, type Spoken } from '../../src/services/meetingPipeline/meetingDocs/taskCompare';

const STATES = { open: 'Not started', 'in-progress': 'In progress', done: 'Completed' } as const;
export interface Made { owners?: string[] | null; due?: string | null; state?: keyof typeof STATES | null; bucket?: string; labels?: string; notes?: string }
/** `null`: the list does not show the field; left out: the cell is empty. */
export function task(n: number, name: string, x: Made = {}): TaskRow {
    const [y, m, d] = (x.due ?? '').split('-').map(Number);
    return {
        key: `K${n}`, name, from: 'excel', bucket: x.bucket ?? '', labels: x.labels ?? '', notes: x.notes ?? '',
        owners: x.owners === null ? { form: 'not-shown' } : x.owners ? { form: 'value', value: x.owners, text: x.owners.join('; ') } : { form: 'empty' },
        due: x.due === null ? { form: 'not-shown' } : x.due ? { form: 'value', value: { y, m, d }, text: x.due } : { form: 'empty' },
        state: x.state === null ? { form: 'not-shown' } : { form: 'value', value: x.state ?? 'open', text: STATES[x.state ?? 'open'] },
    };
}
export const action = (n: number, text: string, owner = 'Louis'): NoteAction => ({ id: `A${n}`, blockId: `aio-aaaaa${n}`, text, owner });
/** `['Anna', 'words']` per line, ten seconds apart. */
export const talk = (...lines: Array<[string, string]>): Spoken[] => spokenPassages(lines.map(([speaker, text], i) => ({ at: i * 10, speaker, text })));
