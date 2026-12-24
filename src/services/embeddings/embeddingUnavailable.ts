import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';

/** What a window says when search has no embedding service: how to fix a missing key, else the caller's own text. */
export function embeddingUnavailableText(plugin: Pick<AIOrganiserPlugin, 't' | 'embeddingKeyMissing'>, otherwise: string): string {
    return plugin.embeddingKeyMissing ? formatGuidance(describeError(plugin.t, 'search-key-missing')) : otherwise;
}
