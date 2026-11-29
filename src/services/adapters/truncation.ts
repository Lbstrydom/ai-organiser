/** Whether a provider reply stopped because it ran out of room, in any of the wire formats the adapters read. */

const TRUNCATION_REASONS: ReadonlySet<string> = new Set(['max_tokens', 'length', 'model_context_window_exceeded']);

interface StopReasonShape {
    stop_reason?: unknown;
    stopReason?: unknown;
    finish_reason?: unknown;
    choices?: Array<{ finish_reason?: unknown } | undefined>;
    candidates?: Array<{ finishReason?: unknown } | undefined>;
}

/** A reply that ran out of room before producing any visible text. */
export class TruncatedOutputError extends Error {}

export function isTruncatedResponse(data: unknown): boolean {
    if (!data || typeof data !== 'object') return false;
    const d = data as StopReasonShape;
    return [d.stop_reason, d.stopReason, d.finish_reason, d.choices?.[0]?.finish_reason, d.candidates?.[0]?.finishReason]
        .some(r => typeof r === 'string' && TRUNCATION_REASONS.has(r.toLowerCase()));
}
