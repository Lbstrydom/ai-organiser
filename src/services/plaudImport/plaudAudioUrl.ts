/**
 * The check on the download link `plaud audio` prints, before anything is requested. Pure. FAIL CLOSED: a link that is not exactly the
 * known shape is refused. The link is a signed secret (24 hours): this module never echoes it, and the error carries no part of it.
 */
import { Result, ok, err } from '../../core/result';
import { PLAUD_AUDIO_EXTENSIONS } from './plaudTypes';

/** The storage host as observed (`euc1-prod-plaud-content-storage.s3-accelerate.amazonaws.com`); the region prefix is the only part that varies. */
const HOST = /^[a-z]{2,4}\d-prod-plaud-content-storage\.s3-accelerate\.amazonaws\.com$/;
const AMZ_DATE = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/;
/** A link about to expire is not worth starting a download for. */
const MIN_REMAINING_MS = 60_000;

export interface CheckedAudioUrl {
    /** Lower-case extension from the path: ogg, mp3, m4a or wav */
    ext: string;
}

export function checkAudioUrl(raw: string, nowMs: number): Result<CheckedAudioUrl> {
    const bad = (): Result<CheckedAudioUrl> => err('plaud-audio-url-invalid');
    let u: URL;
    try {
        u = new URL(raw);
    } catch {
        return bad();
    }
    if (u.protocol !== 'https:' || u.username !== '' || u.password !== '' || u.port !== '' || !HOST.test(u.hostname)) return bad();
    const last = u.pathname.slice(u.pathname.lastIndexOf('/') + 1);
    const dot = last.lastIndexOf('.');
    const ext = dot > 0 ? last.slice(dot + 1).toLowerCase() : '';
    if (!PLAUD_AUDIO_EXTENSIONS.includes(ext)) return bad();
    const date = AMZ_DATE.exec(u.searchParams.get('X-Amz-Date') ?? '');
    const expires = u.searchParams.get('X-Amz-Expires') ?? '';
    if (!date || !/^\d{1,9}$/.test(expires)) return bad();
    const signedAt = Date.UTC(Number(date[1]), Number(date[2]) - 1, Number(date[3]), Number(date[4]), Number(date[5]), Number(date[6]));
    if (!Number.isFinite(signedAt) || signedAt + Number(expires) * 1000 <= nowMs + MIN_REMAINING_MS) return bad();
    return ok({ ext });
}
