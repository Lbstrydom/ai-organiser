import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { isAzureMode } from '../azure/endpointResolver';
import { classifyEmbeddingAvailability, requiresApiKey } from './embeddingServiceFactory';

/** Why search has no embedding service: what to do when its company's key is missing, else the caller's own text. */
export function embeddingUnavailableText(plugin: Pick<AIOrganiserPlugin, 'settings' | 't'>, otherwise: string): string {
    const s = plugin.settings;
    const keyMissing = requiresApiKey(s.embeddingProvider)
        && classifyEmbeddingAvailability(s.embeddingProvider, false, s.enableLocalOnnxEmbeddings, isAzureMode(s)) === 'local-onnx-not-consented';
    return keyMissing ? formatGuidance(describeError(plugin.t, 'search-key-missing')) : otherwise;
}
