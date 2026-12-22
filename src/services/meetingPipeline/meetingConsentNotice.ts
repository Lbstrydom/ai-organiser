/**
 * Automatic meeting processing pauses when the language model is not the one the person approved (`meetingConsent.ts`, unchanged).
 * This says so at the moment a saved setting brings that about, instead of leaving it to be found when a recording waits.
 */
import type { AIOrganiserSettings } from '../../core/settings';
import { plaudImportActive } from '../plaudImport/plaudGate';
import { describeLlm, egressMismatch } from './meetingEgress';

const llmNotApproved = (s: AIOrganiserSettings): boolean =>
    plaudImportActive(s) && s.plaudAutoProcess && s.plaudAutoProcessConsent !== null
    && egressMismatch(s.plaudAutoProcessConsent, 'llm', describeLlm(s)) !== null;

/** Call the result after each save: `tell` runs when the save is what made the model unapproved. */
export function createConsentStaleWatch(settings: () => AIOrganiserSettings, tell: () => void): () => void {
    let was = llmNotApproved(settings());
    return () => {
        const now = llmNotApproved(settings());
        if (now && !was) tell();
        was = now;
    };
}
