/**
 * Where filing exists: the switch "Help me file notes" and an inbox that feeds it (capture inbox, inbox sweep or Plaud import). AI
 * workspaces alone do not need filing, so they do not offer it. Page, window, menu item, note button and setting all ask this one function.
 */
import { isFeatureEnabled } from '../featureService';
import type { AIOrganiserSettings } from '../../core/settings';

export type GateSettings = Parameters<typeof isFeatureEnabled>[0] & Pick<AIOrganiserSettings, 'noteFiling'>;

/** True when one of the features that fill an inbox is on (the second column of the availability table, before the switch). */
export const filingFeedActive = (settings: Parameters<typeof isFeatureEnabled>[0]): boolean =>
    isFeatureEnabled(settings, 'capture-inbox') || isFeatureEnabled(settings, 'inbox-sweep') || isFeatureEnabled(settings, 'plaud-import');

export const noteFilingOn = (settings: GateSettings): boolean => settings.noteFiling === true && filingFeedActive(settings);
