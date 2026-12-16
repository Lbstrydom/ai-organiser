// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { parsePictureAnswer, pictureBudget, pictureRequest, pictureSize, preparePicture, safeSvg } from '../src/services/meetingPipeline/meetingDocs/documentPictures';
import { choosePictures, type PictureCandidate } from '../src/services/meetingPipeline/meetingDocs/pictureChoice';
import { PNG_1PX } from './helpers/meetingDocFixtures';

const c = (source: string, place: number, over: Partial<PictureCandidate> = {}): PictureCandidate => ({ source, place, ext: 'png', share: 0.3, textChars: 100, ...over });

describe('choosing pictures', () => {
    it('leaves out logos, icons and moving pictures, counts undrawable ones, and ranks the places with least text', () => {
        const got = choosePictures([
            c('logo.png', 1), c('logo.png', 2), c('logo.png', 3), c('icon.png', 1, { share: 0.01 }), c('spin.gif', 1, { ext: 'gif' }),
            c('old.emf', 2, { ext: 'emf' }), c('wordy.png', 4, { textChars: 900 }), c('bare.png', 5, { textChars: 0 }),
        ], 1);
        expect(got.chosen.map((x) => x.source)).toEqual(['bare.png']);
        expect(got.unread).toBe(2);
    });
});

const png = (width: number, height: number): Uint8Array => {
    const b = new Uint8Array(Buffer.from(PNG_1PX, 'base64'));
    new DataView(b.buffer).setUint32(16, width);
    new DataView(b.buffer).setUint32(20, height);
    return b;
};

describe('preparing', () => {
    it('reads the size from the header and draws nothing that is too large or unknown', async () => {
        expect(pictureSize(png(640, 480))).toEqual({ width: 640, height: 480 });
        expect(pictureSize(new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0x01, 0xe0, 0x02, 0x80, 3]))).toEqual({ width: 640, height: 480 });
        const process = vi.fn(async () => ({ base64: 'x', mediaType: 'image/png' }));
        for (const bytes of [png(50_000, 50_000), new Uint8Array([1, 2, 3])]) {
            expect(await preparePicture({ id: 'P1', place: 1, ext: 'png', bytes }, 'P1', { process, pieces: async () => [] })).toBeNull();
        }
        expect(process).not.toHaveBeenCalled();
        expect(await preparePicture({ id: 'P1', place: 1, ext: 'png', bytes: png(10, 10) }, 'P7', { process, pieces: async () => [] })).toMatchObject({ id: 'P7' });
    });
    it('draws an SVG only when it is self-contained', () => {
        const svg = (inner: string, attrs = 'width="10" height="10"'): Uint8Array => new TextEncoder().encode(`<svg ${attrs}>${inner}</svg>`);
        expect(safeSvg(svg('<rect/><use href="#a"/>'))).toBe(true);
        for (const bad of [svg('<script>x</script>'), svg('<image href="https://example.invalid/a.png"/>'), svg('<rect onload="x"/>'), svg('<style>a{fill:url(http://x)}</style>'), svg('', 'width="100000" height="100000"'), svg('', 'width="1000in" height="1000in"'), svg('', 'width="1e9" height="1e9"'), svg('', 'width="100%" height="100%"')]) {
            expect(safeSvg(bad)).toBe(false);
        }
    });
});

describe('asking', () => {
    it('sizes requests to the provider', () => {
        expect(pictureBudget(16_000)).toEqual({ perRequest: 3, maxTokens: 6000 });
        expect(pictureBudget(4_096)).toEqual({ perRequest: 2, maxTokens: 4096 });
        expect(pictureBudget(1_000).perRequest).toBe(1);
        expect(pictureRequest([{ id: 'P1', base64: 'x', mediaType: 'image/png' }]).map((p) => p.type)).toEqual(['text', 'image']);
    });
    it('takes only what was asked for, shortens long texts and counts the missing', () => {
        const content = `\`\`\`json\n{"pictures":[{"p":"P1","text":"${'a'.repeat(2000)}"},{"p":"P9","text":"other"},{"p":"P2","text":""}]}\n\`\`\``;
        const r = parsePictureAnswer(content, ['P1', 'P2', 'P3'], false);
        if (!r.ok) throw new Error(r.error);
        expect([...r.value.texts.keys()]).toEqual(['P1']);
        expect(r.value.texts.get('P1')).toMatchObject({ shortened: true });
        expect(r.value.texts.get('P1')?.text).toHaveLength(1500);
        expect(r.value.missing).toEqual(['P2', 'P3']);
    });
    it('keeps the complete pictures of a cut-off answer, and fails prose', () => {
        const r = parsePictureAnswer('{"pictures":[{"p":"P1","text":"Total 4.2"},{"p":"P2","text":"cut o', ['P1', 'P2'], true);
        if (!r.ok) throw new Error(r.error);
        expect([...r.value.texts.keys()]).toEqual(['P1']);
        expect(r.value.cutOff).toBe(true);
        expect(parsePictureAnswer('I cannot do that.', ['P1'], false).ok).toBe(false);
    });
});
