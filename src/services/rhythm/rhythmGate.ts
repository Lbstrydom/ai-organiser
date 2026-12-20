/**
 * Where the weekly rhythm exists: the switch "Weekly review, return dates and agendas" and an inbox that feeds it, the same second condition
 * as filing (shared, not copied). A return date (`aio-later`) counts while filing is on or the rhythm is on; with neither, the property means
 * nothing and the page, the count and the timer are exactly what they were.
 */
import type { AIOrganiserSettings } from '../../core/settings';
import { filingFeedActive, noteFilingOn, type GateSettings } from '../filing/filingGate';
import { isPeopleFile } from '../../core/peopleFiles';
import { isInsideOrEqual, normalisePath } from '../../core/protectedPaths';
import { LATER_KEY } from '../filing/laterDate';

type RhythmSettings = GateSettings & Pick<AIOrganiserSettings, 'weeklyRhythm'>;

export const weeklyRhythmOn = (settings: Parameters<typeof filingFeedActive>[0] & Pick<AIOrganiserSettings, 'weeklyRhythm'>): boolean =>
    settings.weeklyRhythm === true && filingFeedActive(settings);

/** Does a return date mean anything: filing on, or the rhythm on. */
export const laterOn = (settings: RhythmSettings): boolean => noteFilingOn(settings) || weeklyRhythmOn(settings);

/**
 * How many notes hold a return date that stops working when the switch goes off: with filing still on, notes outside the inbox folders (a
 * date inside them still counts); with filing off too, every dated note. People files are not counted. A date that cannot be read is counted: with the
 * switch on it counts as due, so it stops doing so too. `listed`: whether the page would list a note at all; a note in a left-out folder never came back
 * with the switch on either, so it is not counted (a protected folder's note is listed, to open, and is counted).
 */
export function countDatedNotes(files: ReadonlyArray<{ path: string; frontmatter: Record<string, unknown> | undefined }>, inboxFolders: readonly string[], filingStillOn: boolean, listed: (path: string) => boolean = () => true): number {
    const folders = inboxFolders.map(normalisePath).filter(Boolean);
    let n = 0;
    for (const f of files) {
        const held = f.frontmatter?.[LATER_KEY];
        if (isPeopleFile(f.path) || held === undefined || held === null || !listed(f.path)) continue;
        if (filingStillOn && folders.some((x) => isInsideOrEqual(normalisePath(f.path), x))) continue;
        n++;
    }
    return n;
}
