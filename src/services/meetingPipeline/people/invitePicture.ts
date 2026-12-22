/**
 * The names in a screenshot of an invite, read by the person's own AI model through the picture reader of meeting documents. The picture is
 * held in memory only: it is not saved and not logged. Nothing is sent unless the model can read pictures and the person agreed to it.
 */
import { err, ok, type Result } from '../../../core/result';
import { logger } from '../../../utils/logger';
import type { ContentPart } from '../../adapters/types';
import { buildInvitePicturePrompt } from '../../prompts/invitePrompts';
import { answerJson, preparePicture, type PictureImage, type PicturePreparePort } from '../meetingDocs/documentPictures';
import { MAX_INVITED, readInvite, type InviteText } from './inviteList';

export const INVITE_PICTURE_TYPES: Readonly<Record<string, string>> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/bmp': 'bmp' };
const ANSWER_TOKENS = 4_000;

export interface InvitePicturePort {
    canReadImages(): boolean;
    /** The consent and egress check for text and pictures to the person's AI model */
    allowed(): Promise<Result<void>>;
    ask(parts: ContentPart[], maxTokens: number): Promise<{ success: boolean; content?: string; error?: string }>;
    pictures: PicturePreparePort;
}

export async function readInvitePicture(port: InvitePicturePort, picture: { ext: string; bytes: Uint8Array }): Promise<Result<InviteText>> {
    if (!port.canReadImages()) return err('meeting-invite-no-pictures');
    try {
        const made = await preparePicture({ id: 'p1', place: 1, ext: picture.ext, bytes: picture.bytes, screenshot: true }, 'p1', port.pictures);
        if (!made) return err('meeting-invite-picture-failed');
        const images: PictureImage[] = [made, ...(made.more ?? [])];
        // Asked right before the send: making the picture smaller takes time, and the model may have been changed.
        const allowed = await port.allowed();
        if (!allowed.ok) return err(allowed.error);
        const answer = await port.ask([
            { type: 'text', text: buildInvitePicturePrompt(images.length) },
            ...images.map((p): ContentPart => ({ type: 'image', data: p.base64, mediaType: p.mediaType })),
        ], ANSWER_TOKENS);
        const read = answer.success ? (answerJson(answer.content ?? '') as { lines?: unknown } | null)?.lines : undefined;
        if (!Array.isArray(read)) return err('meeting-invite-picture-failed');
        // Read like pasted text, one entry a line: the same rules for headers, rooms, additions and addresses.
        const lines = read.filter((n): n is string => typeof n === 'string').slice(0, MAX_INVITED * 2).map((n) => n.replace(/[\r\n\t;]+/g, ' '));
        return ok(readInvite(lines.join('\n')));
    } catch (e) {
        logger.warn('MeetingPipeline', `The picture of the invite could not be read (${e instanceof Error ? e.name : 'unknown'})`);
        return err('meeting-invite-picture-failed');
    }
}
