/**
 * Which voice reads a note aloud: the one answer for the narration itself, the voice test and the check in the settings.
 *
 * In Azure mode the `tts` capability decides, and the stored company of the private mode is only looked at when that
 * capability says "bring your own". What is really used must pass the guard for sound; an unknown stored name fails closed.
 */
import type AIOrganiserPlugin from '../../main';
import { err, ok, type Result } from '../../core/result';
import { assertAllowed } from '../azure/audioProviderPolicy';
import { isAzureMode } from '../azure/endpointResolver';
import { resolveAzureCapability } from '../azure/resolveAzureCapability';
import { NARRATION_PROVIDERS, type NarrationProviderConfig, type NarrationProviderId } from './ttsProviderRegistry';

export interface NarrationVoice {
    provider: NarrationProviderConfig;
    voice: string;
}

/** An error is a sentence for the person, with what to do. */
export async function resolveNarrationVoice(plugin: AIOrganiserPlugin): Promise<Result<NarrationVoice>> {
    const { settings } = plugin;
    let id: string = settings.audioNarrationProvider || 'gemini';
    if (isAzureMode(settings)) {
        const speech = await resolveAzureCapability(plugin, 'tts');
        if (speech.kind === 'unavailable') return err(plugin.t.settings.audioNarration.notices.azureUnavailable);
        // The surface picks the engine (plan D1): in-region Speech and the Azure OpenAI route are never interchanged.
        if (speech.kind === 'azure') id = speech.surface === 'azure-speech' ? 'azure-speech' : 'azure-openai';
    }
    const allowed = assertAllowed(plugin, { op: 'tts', providerId: id });
    if (!allowed.ok) {
        const { azureUnavailable, noKey } = plugin.t.settings.audioNarration.notices;
        return err(isAzureMode(settings) ? azureUnavailable : noKey);
    }

    const provider = NARRATION_PROVIDERS[id as NarrationProviderId];
    // Azure Speech has a voice setting of its own; the other one holds names that mean nothing there.
    const voice = (id === 'azure-speech' ? settings.azureSpeechVoice : settings.audioNarrationVoice) || provider.defaultVoice;
    return ok({ provider, voice });
}
