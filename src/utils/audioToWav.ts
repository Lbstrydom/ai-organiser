/**
 * Re-encode audio as 16 kHz mono 16-bit WAV, for a transcription service that cannot decode the original (Plaud's Ogg Opus, for one).
 * Obsidian's desktop shell is Chromium, so it already decodes Opus, AAC and MP3 itself: no FFmpeg and no dependency.
 */
import { Result, ok, err } from '../core/result';

export const WAV_SAMPLE_RATE = 16_000;

/** The size of the WAV `convertToWav` makes of this many seconds. Pure. */
export const wavBytes = (seconds: number): number => 44 + Math.ceil(seconds * WAV_SAMPLE_RATE) * 2;

/** 16-bit little-endian PCM in a 44-byte RIFF header. Samples are clamped to [-1, 1]. Pure. */
export function encodeWav16(samples: Float32Array, sampleRate: number): Uint8Array {
    const dataBytes = samples.length * 2;
    const out = new Uint8Array(44 + dataBytes);
    const view = new DataView(out.buffer);
    const text = (at: number, s: string): void => { for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i)); };
    text(0, 'RIFF');
    view.setUint32(4, 36 + dataBytes, true);
    text(8, 'WAVE');
    text(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // mono
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    text(36, 'data');
    view.setUint32(40, dataBytes, true);
    for (let i = 0; i < samples.length; i++) {
        const v = Math.max(-1, Math.min(1, samples[i]));
        view.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
    }
    return out;
}

/** Average every channel into one. Pure. */
export function mixToMono(channels: Float32Array[]): Float32Array {
    if (channels.length === 1) return channels[0];
    const out = new Float32Array(channels[0]?.length ?? 0);
    for (const c of channels) for (let i = 0; i < out.length; i++) out[i] += c[i] / channels.length;
    return out;
}

/** Decode with the shell's own codecs and return a mono 16 kHz WAV. `audio-decode-failed` when the shell cannot decode it either. */
export async function convertToWav(bytes: Uint8Array): Promise<Result<Uint8Array>> {
    const Ctx = (window as unknown as { AudioContext?: typeof AudioContext }).AudioContext;
    if (!Ctx) return err('audio-decode-failed');
    let ctx: AudioContext | null = null;
    try {
        ctx = new Ctx({ sampleRate: WAV_SAMPLE_RATE });
        const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        const decoded = await ctx.decodeAudioData(copy);
        const channels: Float32Array[] = [];
        for (let c = 0; c < decoded.numberOfChannels; c++) channels.push(decoded.getChannelData(c));
        if (channels.length === 0 || channels[0].length === 0) return err('audio-decode-failed');
        return ok(encodeWav16(mixToMono(channels), decoded.sampleRate));
    } catch {
        return err('audio-decode-failed');
    } finally {
        void ctx?.close().catch(() => undefined);
    }
}
