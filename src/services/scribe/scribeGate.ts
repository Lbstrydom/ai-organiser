/** The Scribe route is its own switch inside the Kindle feature. Off: none of it exists. */
import type { AIOrganiserSettings } from '../../core/settings';
import { isFeatureEnabled } from '../featureService';

export const scribeActive = (settings: Pick<AIOrganiserSettings, 'featureFlags' | 'kindleScribeOn'>): boolean =>
    settings.kindleScribeOn === true && isFeatureEnabled(settings, 'kindle');
