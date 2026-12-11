/**
 * Import-audio mode, the pure parts: what `plaud audio` prints, the check on its signed link, and the CLI's not-found mapping.
 */
import { describe, it, expect } from 'vitest';
import { cliErrorOf, parseAudioUrl, renderAudioNote, fileNameFor } from '../src/services/plaudImport/plaudParse';
import { checkAudioUrl } from '../src/services/plaudImport/plaudAudioUrl';
import { parseContentRangeTotal, downloadTimeoutMs, validateAudioBuffer } from '../src/services/plaudImport/plaudAudioDownload';
import { blockTargetPath, readPlaudBlock, renderPlaudAudioBlock } from '../src/services/plaudImport/plaudBlock';
import { planLink } from '../src/services/plaudImport/plaudLinkPlan';
import { FAKE_AUDIO_URL, OGG, REC_A } from './helpers/plaudFakes';

const OBSERVED = `\nAudio Download URL:\n\n${FAKE_AUDIO_URL}\n\nNote: This URL expires in 24 hours.\n`;
const NOW = Date.parse('2026-12-06T10:00:00Z');

describe('parseAudioUrl', () => {
    it('reads the output as the CLI prints it, with CRLF too', () => {
        expect(parseAudioUrl(OBSERVED)).toEqual({ ok: true, value: FAKE_AUDIO_URL });
        expect(parseAudioUrl(OBSERVED.replace(/\n/g, '\r\n'))).toEqual({ ok: true, value: FAKE_AUDIO_URL });
        expect(parseAudioUrl(`Audio Download URL:\n${FAKE_AUDIO_URL}`).ok).toBe(true);
    });

    it('rejects anything that is not exactly that shape, and never echoes the link in the error', () => {
        const bad = [
            '',
            `${FAKE_AUDIO_URL}\n`,
            'Audio Download URL:\n',
            `Audio Download URL:\n${FAKE_AUDIO_URL}\nhttps://other.example/x.ogg\n`,
            `Audio Download URL:\n${FAKE_AUDIO_URL}\nUnexpected line\n`,
            'Audio Download URL:\nhttp://euc1-prod-plaud-content-storage.s3-accelerate.amazonaws.com/a.ogg\n',
            'Audio Download URL:\nhttps://host/a b.ogg\n',
        ];
        for (const out of bad) {
            const r = parseAudioUrl(out);
            expect(r).toEqual({ ok: false, error: 'plaud-output-unreadable' });
            expect(JSON.stringify(r)).not.toContain('X-Amz');
        }
    });
});

describe('checkAudioUrl', () => {
    const withHost = (host: string): string => FAKE_AUDIO_URL.replace('euc1-prod-plaud-content-storage.s3-accelerate.amazonaws.com', host);
    it('accepts the observed link and reports only the extension', () => {
        expect(checkAudioUrl(FAKE_AUDIO_URL, NOW)).toEqual({ ok: true, value: { ext: 'ogg' } });
        expect(checkAudioUrl(withHost('use2-prod-plaud-content-storage.s3-accelerate.amazonaws.com'), NOW).ok).toBe(true);
    });

    it('refuses everything else with one code', () => {
        const bad = [
            'not a url',
            FAKE_AUDIO_URL.replace('https:', 'http:'),
            withHost('user:pw@euc1-prod-plaud-content-storage.s3-accelerate.amazonaws.com'),
            withHost('euc1-prod-plaud-content-storage.s3-accelerate.amazonaws.com:8443'),
            withHost('evil.example.com'),
            withHost('euc1-prod-plaud-content-storage.s3-accelerate.amazonaws.com.evil.com'),
            withHost('other-bucket.s3.amazonaws.com'),
            FAKE_AUDIO_URL.replace('o_s_b.ogg', 'o_s_b.opus'),
            FAKE_AUDIO_URL.replace('o_s_b.ogg', 'o_s_b'),
            FAKE_AUDIO_URL.replace('X-Amz-Date=20261206T090000Z&', ''),
            FAKE_AUDIO_URL.replace('X-Amz-Expires=86400', 'X-Amz-Expires=soon'),
            FAKE_AUDIO_URL.replace('X-Amz-Expires=86400', 'X-Amz-Expires=60'),
        ];
        for (const u of bad) expect(checkAudioUrl(u, NOW)).toEqual({ ok: false, error: 'plaud-audio-url-invalid' });
    });

    it('refuses an expired link and one about to expire', () => {
        expect(checkAudioUrl(FAKE_AUDIO_URL, Date.parse('2026-12-07T09:00:01Z')).ok).toBe(false);
        expect(checkAudioUrl(FAKE_AUDIO_URL, Date.parse('2026-12-07T08:59:30Z')).ok).toBe(false);
        expect(checkAudioUrl(FAKE_AUDIO_URL, Date.parse('2026-12-07T08:50:00Z')).ok).toBe(true);
    });
});

describe('the audio download helpers', () => {
    it('reads the total from a Content-Range header', () => {
        expect(parseContentRangeTotal('bytes 0-15/3339776')).toBe(3339776);
        for (const h of [undefined, '', 'bytes 0-15/*', 'bytes 0-15/0', 'items 0-1/2', 'bytes 5-1/10']) expect(parseContentRangeTotal(h)).toBeNull();
    });

    it('derives the timeout from the size', () => {
        expect(downloadTimeoutMs(0)).toBe(60_000);
        expect(downloadTimeoutMs(15 * 1024 * 1024)).toBeGreaterThan(280_000);
        expect(downloadTimeoutMs(200 * 1024 * 1024)).toBeLessThan(3_600_000);
    });

    it('validates one final buffer: not empty, within the cap, the right magic bytes', () => {
        expect(validateAudioBuffer('ogg', OGG(), 1000).ok).toBe(true);
        expect(validateAudioBuffer('ogg', new Uint8Array(0), 1000).ok).toBe(false);
        expect(validateAudioBuffer('ogg', OGG(2000), 1000).ok).toBe(false);
        expect(validateAudioBuffer('ogg', new Uint8Array([1, 2, 3, 4, 5]), 1000).ok).toBe(false);
        expect(validateAudioBuffer('mp3', OGG(), 1000).ok).toBe(false);
    });
});

describe('the CLI not-found mapping', () => {
    it('applies only when asked, and only to the CLI structured code', () => {
        expect(cliErrorOf('✗ [NOT_FOUND] File not found')?.code).toBe('plaud-cli-failed');
        expect(cliErrorOf('✗ [NOT_FOUND] File not found', { notFoundCode: 'plaud-audio-missing' })?.code).toBe('plaud-audio-missing');
        expect(cliErrorOf('✗ [NO_AUDIO] x', { notFoundCode: 'plaud-audio-missing' })?.code).toBe('plaud-audio-missing');
        for (const text of ['✗ [FETCH_FAILED] Cannot find module', '✗ [FETCH_FAILED] ENOENT not found', '✗ [FETCH_FAILED] HTTP 404']) {
            expect(cliErrorOf(text, { notFoundCode: 'plaud-audio-missing' })?.code).toBe('plaud-cli-failed');
        }
        expect(cliErrorOf('✗ [AUTH_REQUIRED] sign in', { notFoundCode: 'plaud-audio-missing' })?.code).toBe('plaud-signed-out');
    });
});

describe('the audio note and block', () => {
    const AUDIO = 'AI Organiser/Recordings/Plaud/2026-12-04 Work.ogg';
    it('writes the properties, a heading and one embed', () => {
        expect(renderAudioNote(REC_A, AUDIO)).toBe(`---\nsource: plaud\nplaud-id: ${REC_A.id}\nrecorded: 2026-12-04\n---\n\n# Work Coordination: 2027 Presentation and Project Setbacks\n\n![[${AUDIO}]]\n`);
    });

    it('names audio files like notes, with the real extension', () => {
        expect(fileNameFor(REC_A, () => false, 'ogg')).toBe('2026-12-04 Work Coordination - 2027 Presentation and Project Setbacks.ogg');
        expect(fileNameFor(REC_A, (n) => !n.includes('(3)'), 'ogg')).toContain('(3).ogg');
        expect(fileNameFor(REC_A, () => false)).toMatch(/\.md$/);
    });

    it('holds exactly one link and names the audio file itself', () => {
        const block = renderPlaudAudioBlock(REC_A, AUDIO, 'Work');
        const read = readPlaudBlock(`# Note\n\n${block}\n`);
        expect(read).toMatchObject({ ok: true, value: { link: AUDIO } });
        expect(blockTargetPath(AUDIO)).toBe(AUDIO);
        expect(blockTargetPath('AI Organiser/Transcripts/Plaud/x')).toBe('AI Organiser/Transcripts/Plaud/x.md');
    });

    it('is inserted by the same insertion-only plan', () => {
        const note = '# Weekly\n\nBody.\n';
        const plan = planLink(note, REC_A, AUDIO, 'Work', 'audio');
        expect(plan.ok && plan.value.text.startsWith('---\nplaud-id: ')).toBe(true);
        expect(plan.ok && plan.value.text).toContain(`![[${AUDIO}]]`);
        expect(plan.ok && plan.value.text).toContain('Body.\n');
    });
});
