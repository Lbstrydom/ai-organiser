/**
 * Puts settings back after a save that failed: only what the caller itself had set, and only where nothing changed it since. A newer choice,
 * a rename that rewrote the value, or another window's change always stays.
 */
import type { AIOrganiserSettings } from './settings';

export function putBack<K extends keyof AIOrganiserSettings>(settings: AIOrganiserSettings, set: Pick<AIOrganiserSettings, K>, before: Pick<AIOrganiserSettings, K>): void {
    for (const key of Object.keys(set) as K[]) if (settings[key] === set[key]) settings[key] = before[key];
}
