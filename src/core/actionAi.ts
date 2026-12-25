/**
 * The AI job without which an action has nothing to give, for the actions whose row says so. The jobs, and who can do them, are in
 * `src/services/aiJobs.ts`; an action that needs only the main AI is not here, because it says itself what is missing.
 * Nor are the two for a recording: their windows also record, take a transcript, and say which AI writes a recording out when there is none.
 */
import type { AiJobId } from '../services/aiJobs';
import type { MenuFact } from './menuGroups';

const NEEDS: Readonly<Record<string, readonly (readonly [MenuFact, AiJobId])[]>> = {
    'smart-summarize': [['pdf', 'pdf']],
    'digitise-image': [['picture', 'pictures']],
};
/** The job an action needs whatever it runs on. Summarize is not one: only a PDF needs more than the main AI. */
export const aiJobAlways = (id: string): AiJobId | null => (id === 'digitise-image' ? 'pictures' : null);
/** For the row that says what is missing: the job of the file type the action is the main one of. */
export const aiJobOfMain = (id: string): AiJobId | null => NEEDS[id]?.[0]?.[1] ?? null;
export const aiJobFor = (id: string, facts: ReadonlySet<MenuFact>): AiJobId | null => NEEDS[id]?.find(([fact]) => facts.has(fact))?.[1] ?? null;
