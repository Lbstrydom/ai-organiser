/**
 * The pure edit that links an inbox note to its Plaud transcript file: one owned block appended to the body and one `plaud-id` property
 * inserted into the properties. Insertion only: nothing the person wrote is changed, so removing the block and the property gives back
 * the original text. Refuses, writing nothing, when the note cannot take it safely.
 */
import { Result, ok, err } from '../../core/result';
import { frontmatterText, insertFrontmatterKeys, readFrontmatterRecord } from '../../utils/frontmatterKeys';
import { ANY_PLAUD_MARKER, appendPlaudBlock, renderPlaudAudioBlock, renderPlaudBlock } from './plaudBlock';
import type { PlaudRecording } from './plaudTypes';

/** `capture-id` as a property key in any spelling: judged on the properties only, so a body line that merely says it is not a trace */
const CAPTURE_KEY = /^[ \t]*["']?capture[-_]id["']?[ \t]*:/im;
/** The capture block markers: they are block syntax, so they are read over the whole note */
const CAPTURE_BLOCK = /<!--\s*\/?\s*aio:capture/i;
/** `plaud-id` as a property key in any spelling: properties only */
const PLAUD_KEY = /^[ \t]*["']?plaud[-_]id["']?[ \t]*:/im;

export interface LinkPlan {
    text: string;
}

export function planLink(noteText: string, rec: PlaudRecording, sidecarPath: string, alias: string, kind: 'transcript' | 'audio' = 'transcript'): Result<LinkPlan> {
    const properties = frontmatterText(noteText);
    // A key written in flow style (`{capture-id: x}`) is not at the start of a line: read the parsed properties as well.
    const parsed = readFrontmatterRecord(noteText);
    if (CAPTURE_KEY.test(properties) || CAPTURE_BLOCK.test(noteText) || (parsed !== null && Object.keys(parsed).some((k) => /^capture[-_]id$/i.test(k)))) return err('plaud-note-already-clarified');
    if (ANY_PLAUD_MARKER.test(noteText) || PLAUD_KEY.test(properties) || parsed?.['plaud-id'] !== undefined) return err('plaud-note-already-linked');
    // A bracket, bar, hash or caret in the path cannot be written as a link target and read back.
    if (/[[\]|#^\r\n]/.test(sidecarPath)) return err('plaud-folder-invalid');
    const withBlock = appendPlaudBlock(noteText, kind === 'audio' ? renderPlaudAudioBlock(rec, sidecarPath, alias) : renderPlaudBlock(rec, sidecarPath, alias));
    if (!withBlock.ok) return err('plaud-note-unreadable');
    const withKey = insertFrontmatterKeys(withBlock.value, [['plaud-id', rec.id]]);
    if (!withKey.ok) return err('plaud-note-unreadable');
    return ok({ text: withKey.value.text });
}
