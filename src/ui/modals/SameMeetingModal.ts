import { FuzzySuggestModal, Notice, type App } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { titleWithoutDay } from '../../utils/dateInTitle';
import { describeShortDay } from '../../services/rhythm/bringBackOn';
import { joinSeries, leaveSeries, membersOf, sameTime, seriesIndex, seriesNoteAt, suggestSeries, type SeriesNote } from '../../services/rhythm/meetingSeries';
import { weeklyRhythmOn } from '../../services/rhythm/rhythmGate';

type Choice = { kind: 'meeting'; note: SeriesNote } | { kind: 'none' };

/** "Same meeting as…": the likely meeting first, then those at the same weekday and time, then every other meeting note, newest first. A choice is the person's answer; nothing else groups notes. */
export class SameMeetingModal extends FuzzySuggestModal<Choice> {
    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly note: SeriesNote) {
        super(app);
        this.setPlaceholder(plugin.t.rhythm.sameMeetingPlaceholder);
    }

    getItems(): Choice[] {
        const notes = seriesIndex(this.plugin);
        const own = membersOf(notes, this.note);
        const likely = suggestSeries(this.note, notes)?.note;
        const others = notes.filter((n) => n.path !== this.note.path && !n.shared && !own.includes(n) && n.path !== likely?.path)
            .sort((a, b) => Number(sameTime(b, this.note)) - Number(sameTime(a, this.note)) || (b.day ?? '').localeCompare(a.day ?? '') || a.path.localeCompare(b.path));
        return [
            ...[...(likely ? [likely] : []), ...others].map((note): Choice => ({ kind: 'meeting', note })),
            ...(own.length > 0 ? [{ kind: 'none' } as const] : []),
        ];
    }

    getItemText(item: Choice): string {
        if (item.kind === 'none') return this.plugin.t.rhythm.sameMeetingNone;
        const title = titleWithoutDay(item.note.title, item.note.day);
        return item.note.day ? `${title}, ${describeShortDay(item.note.day, Date.now())}` : title;
    }

    onChooseItem(item: Choice): void {
        const { plugin, note } = this;
        // The later of the two is the one written, whichever of them the person started from
        const work = item.kind === 'none' ? leaveSeries(plugin, note.path)
            : (item.note.day ?? '9999') > (note.day ?? '9999') ? joinSeries(plugin, note.path, item.note.path) : joinSeries(plugin, item.note.path, note.path);
        void work.then((r) => {
            new Notice(r.ok ? (item.kind === 'none' ? plugin.t.rhythm.sameMeetingLeft : plugin.t.rhythm.sameMeetingDone) : formatGuidance(describeError(plugin.t, r.error)), 6000);
        });
    }
}

/** Open the picker for a note; says so when the note is no meeting note that can be grouped, or there is no other. */
export function openSameMeeting(plugin: AIOrganiserPlugin, path: string): void {
    if (!weeklyRhythmOn(plugin.settings)) return;
    const note = seriesNoteAt(plugin, path);
    if (!note) return;
    if (note.shared) { new Notice(plugin.t.process.meetingSharedId, 8000); return; }
    if (seriesIndex(plugin).filter((n) => !n.shared).length < 2) { new Notice(plugin.t.rhythm.sameMeetingEmpty, 6000); return; }
    new SameMeetingModal(plugin.app, plugin, note).open();
}
