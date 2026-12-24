/** Bytes through a browser stream (compress, decompress), whole. `most`: more output than this is refused, so a small file cannot fill the memory. */
export async function streamThrough(input: Uint8Array, transform: GenericTransformStream, most = Infinity): Promise<Uint8Array> {
    // Response() accepts ArrayBuffer/Blob but not Uint8Array directly in strict TS lib defs; wrap via Blob (zero copy in practice).
    const stream = new Response(new Blob([input as BlobPart])).body;
    if (!stream) throw new Error('streamThrough: input has no ReadableStream body');
    const reader = stream.pipeThrough(transform as unknown as ReadableWritablePair<Uint8Array, Uint8Array>).getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > most) { await reader.cancel().catch(() => undefined); throw new Error('streamThrough: too large'); }
        parts.push(value);
    }
    const out = new Uint8Array(size);
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
}
