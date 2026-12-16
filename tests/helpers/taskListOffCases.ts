/** What the proof "nothing of the shared task list is there while its setting is off" looks at. Everything is made up. */
import * as XLSX from 'xlsx';

export const TASK_BLOCK = `<!-- aio:meeting-tasks -->
## Shared task list compared with the meeting

The list is the state before the meeting.

<!-- aio:meeting-task-list v=1 id=0123456789ab talk=0123456789ab sum=0123456789ab -->
### Team plan.xlsx

Compared on 2027-01-12 with 1 task.
<!-- aio:in-list v=1 tool=planner aio-aaaaaa:0123456789ab:Training%20plan -->
<!-- /aio:meeting-task-list -->
<!-- /aio:meeting-tasks -->`;

/** A workbook with the headings a Planner export is expected to have. */
export function plannerBook(rows: unknown[][], headings = ['Task ID', 'Task Name', 'Bucket Name', 'Progress', 'Assigned To', 'Due date', 'Labels', 'Description']): Uint8Array {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Plan name', 'Example plan'], ['Plan ID', 'x1'], [], headings, ...rows], { cellDates: true }), 'Tasks');
    return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx', cellStyles: true }) as ArrayBuffer);
}

export const ACTIONS = `## Actions

### Louis
- [ ] Draft the training plan [due:: 2027-01-20] ^aio-aaaaaa
- [ ] Ask the printer for a quote ^aio-bbbbbb

### Anna
- [ ] Send the price list ^aio-cccccc
`;
