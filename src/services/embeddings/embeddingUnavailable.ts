import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';

/** Why search cannot be used now, or null when it can: no service, or an index that another model made. */
export function searchProblem(
    plugin: Pick<AIOrganiserPlugin, 't' | 'embeddingKeyMissing' | 'embeddingService'> & { vectorStoreService?: { madeByOtherModel?: boolean } | null },
    otherwise: string,
): string | null {
    if (!plugin.embeddingService) return embeddingUnavailableText(plugin, otherwise);
    return plugin.vectorStoreService?.madeByOtherModel ? formatGuidance(describeError(plugin.t, 'search-index-other-model')) : null;
}

/** What a window says when search has no embedding service: how to fix a missing key, else the caller's own text. */
export function embeddingUnavailableText(plugin: Pick<AIOrganiserPlugin, 't' | 'embeddingKeyMissing'>, otherwise: string): string {
    return plugin.embeddingKeyMissing ? formatGuidance(describeError(plugin.t, 'search-key-missing')) : otherwise;
}
