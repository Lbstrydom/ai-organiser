/**
 * The owned `<!-- aio:plaud -->` block in an inbox note: one line that links the note to its Plaud transcript file. Pure. Found by the
 * shared owned-block grammar, so a marker in a sentence or a code fence is not a block and a damaged one is a conflict.
 */
import { Result, ok, err } from '../../core/result';
import { findMarkedBlock, replaceMarkedBlock, type BlockMarkers } from '../../utils/ownedBlock';
import { PLAUD_AUDIO_EXTENSIONS, PLAUD_BLOCK_END, PLAUD_BLOCK_START, type PlaudRecording } from './plaudTypes';

export const PLAUD_MARKERS: BlockMarkers = { start: PLAUD_BLOCK_START, end: PLAUD_BLOCK_END, nestedPrefixes: ['<!-- aio:'] };

/** The marker in any spelling (extra spaces, any case): a note that has one is never linked again. */
export const ANY_PLAUD_MARKER = /<!--\s*\/?\s*aio:plaud/i;

const WIKILINK = /\[\[([^\]|\n]+)(?:\|[^\]\n]*)?\]\]/g;

export interface PlaudBlockInfo {
    /** The block, markers included */
    text: string;
    /** The single link target inside the block, as written (a vault path without `.md`) */
    link: string;
}

/** `ok(null)` = no block. `err` = a damaged block, or one that does not hold exactly one link. */
export function readPlaudBlock(text: string): Result<PlaudBlockInfo | null> {
    const found = findMarkedBlock(text, PLAUD_MARKERS);
    if (!found.ok) return err('plaud-block-damaged');
    if (found.value === null) return ok(null);
    const inner = found.value.text.slice(PLAUD_BLOCK_START.length, found.value.text.length - PLAUD_BLOCK_END.length);
    const links = [...inner.matchAll(WIKILINK)].map((m) => m[1].trim());
    if (links.length !== 1 || links[0] === '') return err('plaud-block-damaged');
    return ok({ text: found.value.text, link: links[0] });
}

/** The vault path of the transcript file a link target names (a link is written without the `.md`). */
export const linkTargetPath = (link: string): string => (/\.md$/i.test(link) ? link : `${link}.md`);

/** The vault path a block's link names: an audio file as written, a transcript file with `.md` added. */
export const blockTargetPath = (link: string): string => (isAudioTarget(link) ? link : linkTargetPath(link));
export const isAudioTarget = (link: string): boolean => PLAUD_AUDIO_EXTENSIONS.some((e) => link.toLowerCase().endsWith(`.${e}`));

const oneLine = (s: string): string => s.replace(/[\r\n|[\]]/g, ' ').replace(/\s+/g, ' ').trim();

/** The block text for a recording whose transcript file is at `sidecarPath` (a vault path ending in `.md`). */
export function renderPlaudBlock(rec: PlaudRecording, sidecarPath: string, alias: string): string {
    const target = sidecarPath.replace(/\.md$/i, '');
    return `${PLAUD_BLOCK_START}\nPlaud recording: [[${target}|${oneLine(alias)}]] (${rec.recorded}, ${oneLine(rec.duration)})\n${PLAUD_BLOCK_END}`;
}

/** The block for an audio link: the same line, then one embed of the audio file (still exactly one link in the block). */
export function renderPlaudAudioBlock(rec: PlaudRecording, audioPath: string, alias: string): string {
    return `${PLAUD_BLOCK_START}\nPlaud recording: ${oneLine(alias)} (${rec.recorded}, ${oneLine(rec.duration)})\n![[${audioPath}]]\n${PLAUD_BLOCK_END}`;
}

/** Append the block to the note, or err('plaud-note-unreadable') when the grammar cannot place it safely (a conflict, an open code fence). */
export function appendPlaudBlock(text: string, block: string): Result<string> {
    const next = replaceMarkedBlock(text, block, PLAUD_MARKERS);
    return next.ok ? next : err('plaud-note-unreadable');
}
