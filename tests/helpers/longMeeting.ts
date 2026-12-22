/** An invented long meeting and two invented screenshots, for the documents window and what it sends. */
import { renderTranscriptFile } from '../../src/services/meetingPipeline/transcriptFile';
import { ID } from './meetingDocWorld';

export const SHOTS = ['C:\\invented\\day plan.png', 'C:\\invented\\targets.png'];

/** The header of a PNG of 800 by 600: enough for it to be taken as a picture. */
export function screenshot(): Uint8Array {
    const png = new Uint8Array(40);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    new DataView(png.buffer).setUint32(16, 800);
    new DataView(png.buffer).setUint32(20, 600);
    return png;
}

/** A transcript of `lines` lines of about 500 characters each. */
export const longTalk = (lines: number): string => renderTranscriptFile(ID, 'op1', Array.from({ length: lines }, (_, i) => ({
    at: 10 + i * 40, text: `item ${i} of the invented review ${'we went through the plan again and agreed to look later '.repeat(9)}`,
})));
