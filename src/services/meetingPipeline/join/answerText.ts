/** The person's answer about an inbox note as its one property, `aio-for-meeting` (pure). */
import { err, ok, type Result } from '../../../core/result';
import { bodyOf, removePropertyChecked } from '../../../utils/frontmatterBlock';
import { insertFrontmatterKeys, readFrontmatterRecord } from '../../../utils/frontmatterKeys';
import { FOR_MEETING_KEY, forMeeting } from './placeholders';

export const ANSWER_FAILED = 'meeting-join-answer-failed';

/** The note with the answer; `null` takes the answer off again. Refused when it does not read back, or when the body would differ. */
export function answerText(text: string, belongs: boolean | null): Result<string> {
    if (belongs !== null && forMeeting(readFrontmatterRecord(text) ?? undefined) === belongs) return ok(text);
    const off = readFrontmatterRecord(text)?.[FOR_MEETING_KEY] === undefined ? ok(text) : removePropertyChecked(text, FOR_MEETING_KEY);
    if (!off.ok) return err(ANSWER_FAILED);
    if (belongs === null) return off;
    const put = insertFrontmatterKeys(off.value, [[FOR_MEETING_KEY, String(belongs)]]);
    if (!put.ok) return err(ANSWER_FAILED);
    // A checkbox in Obsidian, not a word: the one line just written, which stands before any text of the note
    const next = put.value.text.replace(`${FOR_MEETING_KEY}: "${belongs}"`, () => `${FOR_MEETING_KEY}: ${belongs}`);
    if (forMeeting(readFrontmatterRecord(next) ?? undefined) !== belongs || bodyOf(next) !== bodyOf(text)) return err(ANSWER_FAILED);
    return ok(next);
}
