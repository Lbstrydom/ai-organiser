/**
 * The four project statuses the button offers, and how a note's own `status` reads against them. Pure. A value outside
 * them is shown as it is written and is replaced only when the person picks. The spellings are the ones the weekly
 * review already accepts (`CLOSED_STATUSES`); cancelled and archived keep their own word, because they are not "Done".
 */
export type ProjectStatusChoice = 'active' | 'on hold' | 'someday' | 'done';

export const PROJECT_STATUS_CHOICES: readonly ProjectStatusChoice[] = ['active', 'on hold', 'someday', 'done'];

const SPELLINGS: Readonly<Record<string, ProjectStatusChoice>> = {
    'active': 'active',
    'on hold': 'on hold', 'on-hold': 'on hold', 'paused': 'on hold',
    'someday': 'someday',
    'done': 'done', 'complete': 'done', 'completed': 'done', 'closed': 'done',
};

export function projectStatusChoice(status: string): ProjectStatusChoice | null {
    const key = status.trim().toLowerCase();
    return Object.hasOwn(SPELLINGS, key) ? SPELLINGS[key] : null;
}
