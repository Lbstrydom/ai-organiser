/**
 * Which things of the feature guide fit what is in this vault, to show those first. A look at the names of files and at the properties that
 * Obsidian already holds in memory: no file is opened, nothing is sent and nothing is written. It says "fits", never "found" or "missing".
 */
import { isYouTubeUrl } from '../../utils/sourceDetection';
import type { GuideItemId } from './featureGuide';

/** So many files are looked at: the whole of nearly every vault. Obsidian does not always give them in the same order, so a smaller number would find other things each time. */
export const LOOK_AT = 20_000;
/** Of a long list in one property, so many. */
const IN_A_LIST = 50;
/** Only for a computer that stands still: then there is no order of its own. 20,000 files on a computer slowed six times took about 45 ms. */
const TOO_LONG_MS = 100;
/** From here on, finding a note by its words alone gets hard. */
const MANY_NOTES = 500;

const BY_ENDING = new Map<string, GuideItemId>(Object.entries({
    pdf: 'pdf', mp3: 'minutes', m4a: 'minutes', wav: 'minutes', ogg: 'minutes', webm: 'minutes', flac: 'minutes',
    png: 'digitisation', jpg: 'digitisation', jpeg: 'digitisation', heic: 'digitisation', webp: 'digitisation',
}));
const ALL_FITS = new Set<GuideItemId>([...BY_ENDING.values(), 'youtube', 'web-reader', 'semantic-search']).size;

export interface LookedAt { readonly path: string; readonly extension: string }

export function fitsNotes<F extends LookedAt>(files: readonly F[], propertiesOf: (file: F) => Readonly<Record<string, unknown>> | undefined, now: () => number = () => performance.now()): ReadonlySet<GuideItemId> {
    const fits = new Set<GuideItemId>();
    const start = now();
    let notes = 0;
    for (let i = 0; i < files.length && i < LOOK_AT && fits.size < ALL_FITS; i++) {
        if (i % 250 === 249 && now() - start > TOO_LONG_MS) return new Set();
        const file = files[i];
        if (file.extension !== 'md') {
            const thing = BY_ENDING.get(file.extension.toLowerCase());
            if (thing) fits.add(thing);
            continue;
        }
        if (++notes === MANY_NOTES) fits.add('semantic-search');
        if (fits.has('youtube') && fits.has('web-reader')) continue;
        for (const value of Object.values(propertiesOf(file) ?? {})) {
            for (const text of Array.isArray(value) ? (value as unknown[]).slice(0, IN_A_LIST) : [value]) {
                if (typeof text === 'string' && /^https?:\/\//i.test(text)) fits.add(isYouTubeUrl(text) ? 'youtube' : 'web-reader');
            }
        }
    }
    return fits;
}
