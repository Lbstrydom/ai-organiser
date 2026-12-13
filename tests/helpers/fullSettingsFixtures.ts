import { DEFAULT_SETTINGS, type AIOrganiserSettings } from '../../src/core/settings';

export const makeFullSettings = (o: Partial<AIOrganiserSettings> = {}): AIOrganiserSettings => ({ ...structuredClone(DEFAULT_SETTINGS), ...o });
