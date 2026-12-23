/**
 * Whether a project note already holds the result of an action: a bullet under "Wanted results" that links the action's block in its own
 * meeting note. A block id is only unique within a note, so the link is resolved, as Obsidian would from the project note, and compared. Pure.
 */
import { readSection, type SectionSpec } from '../../utils/noteSection';

export const RESULT_SECTION: SectionSpec = { heading: 'Wanted results', item: /^- (.*)$/ };

/** The action a result belongs to: its block id and the meeting note it is in. */
export interface ResultOrigin { blockId: string; meetingPath: string }

/** The note a link's target names, as seen from the note at `from`; null when it names none. */
export type LinkResolver = (target: string, from: string) => string | null;

function decoded(target: string): string {
    try { return decodeURIComponent(target); } catch { return target; }
}

export function hasResultFor(text: string, origin: ResultOrigin, from: string, resolve: LinkResolver): boolean {
    const read = readSection(text, RESULT_SECTION);
    if (!read.found) return false;
    const id = `${origin.blockId}(?![0-9a-z-])`;
    const links = [new RegExp(`\\[\\[([^\\]|#]*)#\\^${id}`, 'gi'), new RegExp(`\\]\\(<?((?:(?!\\]\\()[^#>])*)>?#(?:\\^|%5E)${id}`, 'gi')];
    return read.items.some((item) => links.some((link) => [...item.raw.matchAll(link)].some((m) => (m[1] === '' ? from : resolve(decoded(m[1]), from)) === origin.meetingPath)));
}
