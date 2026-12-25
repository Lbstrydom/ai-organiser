/** The full window as data, without drawing it. */
import { en } from '../../src/i18n/en';
import { buildWindow, type PickerCommand, type PickerContextItem, type WindowContext, type WindowInput, type WindowModel } from '../../src/ui/fullWindow/windowModel';
import { pageRows, type PageId, type WindowRow } from '../../src/ui/fullWindow/pages';
import { noop } from './testUtils';

/** Every setting that shows an action of its own. */
export const ALL_OWN = { meetingDocuments: true, meetingAddTranscript: true, meetingNoteChanges: true, meetingReadWhole: true } as const;

export const windowOf = (over: Partial<WindowInput> = {}): WindowModel => buildWindow({ t: en, execute: noop, settings: {}, ...over });
export const about = (items: readonly PickerContextItem[], over: Partial<WindowContext> = {}): WindowContext => ({ kind: 'note', label: 'Note', items, ...over });
/** The actions that these settings show. */
export const listedActions = (m: WindowModel): PickerCommand[] => [...m.actions.values()].filter((c) => m.listed(c.id));
export const rowsOf = (page: PageId, m: WindowModel): WindowRow[] => pageRows(page, m).flatMap((p) => p.rows);
export const idsOf = (page: PageId, m: WindowModel): string[] => rowsOf(page, m).map((r) => r.command.id);
export const namesOf = (page: PageId, m: WindowModel): string[] => rowsOf(page, m).map((r) => r.command.name);
