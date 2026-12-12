/**
 * Which diarization provider a plugin would use right now, by the central audio policy (azure-audio D8). Lifted out of the audio attach
 * coordinator so a background service can ask the same question without importing a UI class; the coordinator calls this and behaves
 * identically.
 *
 * Azure mode: in-region azure-speech once configured (strict mode NEVER falls back to a Global-Standard or BYO diarizer). Private mode
 * with `deepgram`: Deepgram. No Deepgram-shaped key is ever handed to a non-Deepgram provider.
 */
import type AIOrganiserPlugin from '../../main';
import { isAzureMode } from '../azure/endpointResolver';
import { assertAllowed } from '../azure/audioProviderPolicy';
import { isAzureSpeechFastTranscriptionConfigured } from '../azure/azureSpeechCredential';
import { getDeepgramApiKey } from '../apiKeyHelpers';
import type { DiarizationProvider, DiarizationProviderName } from './types';
import { createDeepgramProvider } from './deepgramAdapter';
import { createAzureSpeechDiarizationProvider } from './azureSpeechDiarizationAdapter';

/** Outcome of diarization provider selection (drives modal gating + routing). */
export type DiarizationSelection =
    | { kind: 'available'; providerName: DiarizationProviderName }
    | { kind: 'unavailable'; reason: string };

/** Never-throws Deepgram key probe (availability only: the value is not retained). */
async function safeDeepgramKey(plugin: AIOrganiserPlugin): Promise<boolean> {
    try {
        return !!(await getDeepgramApiKey(plugin));
    } catch {
        return false;
    }
}

export async function resolveDiarizationFor(plugin: AIOrganiserPlugin): Promise<DiarizationSelection> {
    const setting = plugin.settings.audioDiarisationProvider;
    if (setting !== 'deepgram' && setting !== 'azure-speech') return { kind: 'unavailable', reason: 'provider-off' };

    if (isAzureMode(plugin.settings)) {
        const speechAllowed = assertAllowed(plugin, { op: 'diarization', providerId: 'azure-speech' });
        if (speechAllowed.ok && await isAzureSpeechFastTranscriptionConfigured(plugin)) return { kind: 'available', providerName: 'azure-speech' };
        // Speech not ready: deepgram ONLY when the policy allows it (strict mode refuses; never a silent BYO fallback).
        const dgAllowed = assertAllowed(plugin, { op: 'diarization', providerId: 'deepgram' });
        if (!dgAllowed.ok) return { kind: 'unavailable', reason: 'speech-not-configured' };
        if (setting === 'deepgram' && await safeDeepgramKey(plugin)) return { kind: 'available', providerName: 'deepgram' };
        return { kind: 'unavailable', reason: 'speech-not-configured' };
    }

    const allowed = assertAllowed(plugin, { op: 'diarization', providerId: setting });
    if (!allowed.ok) return { kind: 'unavailable', reason: allowed.error };
    if (setting === 'deepgram') {
        return await safeDeepgramKey(plugin) ? { kind: 'available', providerName: 'deepgram' } : { kind: 'unavailable', reason: 'no-api-key' };
    }
    return { kind: 'unavailable', reason: 'not-azure-mode' };
}

export function createDiarizationProviderFor(plugin: AIOrganiserPlugin, name: DiarizationProviderName): DiarizationProvider {
    return name === 'azure-speech' ? createAzureSpeechDiarizationProvider(plugin) : createDeepgramProvider(plugin);
}
