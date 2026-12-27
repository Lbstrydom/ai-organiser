/**
 * Whether the AI service declined a request: its safety filter refused it, or stopped the answer part way. In any of the wire
 * formats the adapters read. Half an answer of a declined request is never an answer.
 *
 * Claude (also Azure, Bedrock): `stop_reason: "refusal"`, in a stream on `message_delta`. OpenAI and Azure OpenAI:
 * `finish_reason: "content_filter"`, a `refusal` text on the message or delta, or HTTP 400 `error.code: "content_filter"` for a
 * refused prompt. Gemini: `finishReason`, or `promptFeedback.blockReason` for a refused prompt.
 */

const DECLINE_REASONS: ReadonlySet<string> = new Set([
    'refusal', 'content_filter', 'content_filtered', 'guardrail_intervened',
    'safety', 'recitation', 'blocklist', 'prohibited_content', 'spii', 'image_safety', 'image_prohibited_content', 'image_recitation',
]);

interface Choice { finish_reason?: unknown; message?: { refusal?: unknown }; delta?: { refusal?: unknown } }

interface DeclineShape {
    stop_reason?: unknown;
    stopReason?: unknown;
    finish_reason?: unknown;
    delta?: { stop_reason?: unknown };
    choices?: Array<Choice | undefined>;
    candidates?: Array<{ finishReason?: unknown } | undefined>;
    promptFeedback?: { blockReason?: unknown };
}

/** The request was declined. Carries no text of the provider: what a person reads is the `ai-declined` guidance. */
export class DeclinedError extends Error {
    constructor(message = 'The AI service declined to answer') {
        super(message);
        this.name = 'DeclinedError';
    }
}

const said = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '';

export function isDeclinedResponse(data: unknown): boolean {
    if (!data || typeof data !== 'object') return false;
    const d = data as DeclineShape;
    const choice = d.choices?.[0];
    return said(d.promptFeedback?.blockReason) || said(choice?.message?.refusal) || said(choice?.delta?.refusal)
        || [d.stop_reason, d.stopReason, d.finish_reason, d.delta?.stop_reason, choice?.finish_reason, d.candidates?.[0]?.finishReason]
            .some(r => typeof r === 'string' && DECLINE_REASONS.has(r.toLowerCase()));
}

/** A prompt the service's filter refused before answering. */
export function isDeclinedHttp(status: number, body: string): boolean {
    if (status !== 400) return false;
    try {
        const error = (JSON.parse(body) as { error?: { code?: unknown } } | null)?.error;
        return error?.code === 'content_filter';
    } catch {
        return false;
    }
}

/** One `data:` line of a stream. */
export function isDeclinedSseLine(line: string): boolean {
    if (!line.startsWith('data:')) return false;
    try {
        return isDeclinedResponse(JSON.parse(line.slice(5).trim()));
    } catch {
        return false;
    }
}
