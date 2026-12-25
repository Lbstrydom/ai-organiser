/** Stand-ins for the AI companies. Each reads what was really sent: the word of a picture is only answered when the picture is in the request. */
import { TEST_PDF, TEST_PICTURE, TEST_VIDEO } from '../../src/services/aiTestContent';

export interface Sent { url: string; method?: string; headers?: Record<string, string>; body?: string | ArrayBuffer }
export interface Reply { status: number; json?: unknown; text?: string; arrayBuffer?: ArrayBuffer }

export const bodyText = (req: Sent): string => (typeof req.body === 'string' ? req.body : new TextDecoder().decode(req.body));
export const host = (req: Sent): string => new URL(req.url).host;
/** As `requestUrl` gives it back; without `throw: false` a refusal is thrown, as Obsidian does. */
export const reply = (r: Reply, req?: { throw?: boolean }) => {
    if (r.status >= 400 && req && req.throw !== false) throw Object.assign(new Error(`Request failed, status ${r.status}`), { status: r.status });
    return { headers: {}, arrayBuffer: new ArrayBuffer(0), ...r, json: r.json ?? (r.text?.startsWith('{') ? JSON.parse(r.text) as unknown : {}), text: r.text ?? JSON.stringify(r.json ?? {}) };
};

const said = (text: string): unknown => ({ choices: [{ message: { content: text } }], content: [{ type: 'text', text }], text });
export const searched = (content: unknown): Reply => ({ status: 200, json: { content: [{ type: 'server_tool_use', name: 'web_search' }, { type: 'web_search_tool_result', content }, { type: 'text', text: 'done' }] } });
const vector = (n: number): number[] => Array.from({ length: n }, (_v, i) => (i + 1) / n);

/** Every company answers in its own form; `word` replaces what the test content says. */
export function good(req: Sent, word?: string): Reply {
    const { url } = req;
    const body = bodyText(req);
    const seen = body.includes(TEST_PICTURE.base64) ? 'LEMON' : body.includes(TEST_PDF.base64) ? 'Violin.' : body.includes(TEST_VIDEO.url) ? 'Elephants' : null;
    const text = (seen && word) ?? seen ?? 'ok';
    if (url.includes('images/embeddings')) return { status: 200, json: { data: [{ index: 0, embedding: vector(1536) }] } };
    if (url.includes('cohere.com')) return { status: 200, json: { embeddings: { float: [vector(1536)] } } };
    if (url.includes('enerateContent')) {
        const parts = body.includes('"AUDIO"') || body.includes('speechConfig') ? [{ inlineData: { data: 'AAAA', mimeType: 'audio/L16;rate=24000' } }] : [{ text }];
        const usageMetadata = { promptTokensDetails: [{ modality: 'TEXT' }, ...(body.includes('fileUri') ? [{ modality: 'VIDEO' }] : [])] };
        return { status: 200, json: { ...said(text) as object, candidates: [{ finishReason: 'STOP', content: { parts } }], usageMetadata } };
    }
    if (url.includes('embed')) return { status: 200, json: { data: [{ embedding: [0.1, 0.2], index: 0 }], embedding: { values: [0.1, 0.2] }, embeddings: [{ values: [0.1, 0.2] }] } };
    if (url.includes('tts.speech')) return { status: 200, arrayBuffer: new Uint8Array([1, 0, 1, 0]).buffer };
    if (url.includes('transcriptions:transcribe')) return { status: 200, json: { combinedPhrases: [], phrases: [] } };
    if (url.includes('deepgram')) return { status: 200, json: { results: { utterances: [] } } };
    if (url.includes('tavily') || url.includes('brightdata')) {
        const found = [{ title: 'Example domain', url: 'https://example.com', link: 'https://example.com' }];
        return { status: 200, json: { results: found, organic: found } };
    }
    if (body.includes('web_search_2')) return searched([{ type: 'web_search_result', url: 'https://example.com', title: 'Example domain' }]);
    return { status: 200, json: said(text) };
}
