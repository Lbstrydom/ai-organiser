/** The person's answer about an inbox note as its one property, `aio-for-meeting` (pure). */
import { err, ok, type Result } from '../../../core/result';
import { bodyOf, removePropertyChecked } from '../../../utils/frontmatterBlock';
import { insertFrontmatterKeys, readFrontmatterRecord } from '../../../utils/frontmatterKeys';
import { FOR_MEETING_KEY, forMeeting } from './placeholders';

export const ANSWER_FAILED = 'meeting-join-answer-failed';

/** The note with the answer; `null` takes the answer off again. Refused when it does not read back, or when the body would differ. */
export function answerText(text: string, belongs: boolean | null): Result<string> {
    const off = readFrontmatterRecord(text)?.[FOR_MEETING_KEY] === undefined ? ok(text) : removePropertyChecked(text, FOR_MEETING_KEY);
    if (!off.ok) return err(ANSWER_FAILED);
    if (belongs === null) return off;
    const put = insertFrontmatterKeys(off.value, [[FOR_MEETING_KEY, String(belongs)]]);
    if (!put.ok || forMeeting(readFrontmatterRecord(put.value.text) ?? undefined) !== belongs || bodyOf(put.value.text) !== bodyOf(text)) return err(ANSWER_FAILED);
    return ok(put.value.text);
}
