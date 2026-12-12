import { consultantStoryboardSchema } from '../../src/services/presentationIr/consultantStoryboard';
import type { ConsultantStoryboard } from '../../src/services/presentationIr/consultantStoryboard';

/** Parse a storyboard fixture through the real schema; an invalid fixture fails the test loudly. */
export function sb(obj: unknown): ConsultantStoryboard {
    const r = consultantStoryboardSchema.safeParse(obj);
    if (!r.success) throw new Error('fixture invalid: ' + JSON.stringify(r.error.issues));
    return r.data as ConsultantStoryboard;
}
