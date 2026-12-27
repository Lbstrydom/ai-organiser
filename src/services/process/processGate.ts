/** Which features make the waiting page worth having. Any one is enough; with none, the page, its command and its status item do not exist. */
import { isFeatureEnabled } from '../featureService';
import { meetingNamesActive } from '../plaudImport/plaudGate';
import { scribeActive } from '../scribe/scribeGate';

export const processViewActive = (settings: Parameters<typeof meetingNamesActive>[0] & Parameters<typeof scribeActive>[0]): boolean =>
    isFeatureEnabled(settings, 'plaud-import') || isFeatureEnabled(settings, 'capture-inbox') || isFeatureEnabled(settings, 'inbox-sweep') || isFeatureEnabled(settings, 'ai-workspaces')
    || scribeActive(settings);
