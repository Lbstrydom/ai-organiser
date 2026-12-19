/** Bring back on…: the date a note carries now, and how a day is said to a person. Reads the live text of one note; writes nothing. */
import { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { readFrontmatterRecord } from '../../utils/frontmatterKeys';
import { LATER_KEY, parseLaterDay, writtenDay } from '../filing/laterDate';
import { readLive } from '../filing/liveText';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "1 March 2027" for "2027-03-01" (the day as written; the input is returned unchanged when it is not a day). */
export function describeDay(day: string): string {
    const d = parseLaterDay(day);
    return d ? `${d.day} ${MONTHS[d.month - 1]} ${d.year}` : day;
}

/** "1 March" for the page's "since" line (the year only when it is not this one). */
export function describeShortDay(day: string, now: number): string {
    const d = parseLaterDay(day);
    if (!d) return day;
    return d.year === new Date(now).getFullYear() ? `${d.day} ${MONTHS[d.month - 1]}` : describeDay(day);
}

/** The day the note comes back on, from the live text (an open editor can be ahead of the file); null when it has none or the date is unreadable. */
export async function readLaterDay(plugin: AIOrganiserPlugin, path: string): Promise<string | null> {
    const file = plugin.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return null;
    return writtenDay(readFrontmatterRecord(await readLive(plugin, file))?.[LATER_KEY]);
}
