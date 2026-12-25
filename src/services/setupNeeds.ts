/** Steps that only the person can do before a feature that is on can work, read from the settings that the feature itself checks. Pure. */
import type { FeatureId } from '../core/features';
import type { AIOrganiserSettings } from '../core/settings';
import { isFeatureEnabled } from './featureService';

export type SetupStep = 'newsletter' | 'inbox-folders' | 'google-tasks' | 'drive' | 'share-folders' | 'claude-folder';
export interface SetupNeed { readonly step: SetupStep; readonly feature: FeatureId }

type Read = Pick<AIOrganiserSettings, 'featureFlags' | 'newsletterScriptUrl' | 'sweepInboxFolders' | 'tasksScriptUrl' | 'cloudInventoryScriptUrl' | 'aiShareFolders' | 'claudeImportSourceFolder'>;

const blank = (text: string | undefined): boolean => !text?.trim();
const none = (list: readonly string[] | undefined): boolean => !list?.length;

const STEPS: ReadonlyArray<readonly [step: SetupStep, features: readonly FeatureId[], open: (s: Read) => boolean, desktop?: true]> = [
    ['inbox-folders', ['inbox-sweep', 'capture-inbox'], (s) => none(s.sweepInboxFolders)],
    ['google-tasks', ['google-tasks-export'], (s) => blank(s.tasksScriptUrl)],
    ['drive', ['cloud-inventory'], (s) => blank(s.cloudInventoryScriptUrl)],
    ['claude-folder', ['claude-import'], (s) => blank(s.claudeImportSourceFolder), true],
    ['newsletter', ['newsletter'], (s) => blank(s.newsletterScriptUrl)],
    ['share-folders', ['ai-workspaces'], (s) => none(s.aiShareFolders)],
];

/** Each step once, at the first feature that needs it (of `among`, when only those are asked about). A step that only a computer can do is not asked for on a phone. */
export function setupNeeds(settings: Read, isMobile: boolean, among?: readonly FeatureId[]): SetupNeed[] {
    return STEPS.flatMap(([step, features, open, desktop]) => {
        const feature = features.find((id) => (!among || among.includes(id)) && isFeatureEnabled(settings, id));
        return feature && !(desktop && isMobile) && open(settings) ? [{ step, feature }] : [];
    });
}
