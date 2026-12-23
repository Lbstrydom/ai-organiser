/** Whether a project note already holds the result of an action: a body line that links the action's block. Pure. */
import { nonBodyLines } from '../../utils/markdownRegions';

export function hasResultFor(text: string, blockId: string): boolean {
    const link = new RegExp(`(#\\^|#%5E)${blockId}(?![0-9a-z-])`, 'i');
    const lines = text.split('\n');
    const hidden = nonBodyLines(lines.map((l) => l.replace(/\r$/, '')));
    return lines.some((l, i) => !hidden[i] && link.test(l));
}
