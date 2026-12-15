/** Which features make the Process view worth having. Any one is enough; with none, the view and its command do not exist. */
import { isFeatureEnabled } from '../featureService';
import { meetingNamesActive } from '../plaudImport/plaudGate';

export const processViewActive = (settings: Parameters<typeof meetingNamesActive>[0]): boolean =>
    meetingNamesActive(settings) || isFeatureEnabled(settings, 'capture-inbox') || isFeatureEnabled(settings, 'inbox-sweep') || isFeatureEnabled(settings, 'ai-workspaces');
