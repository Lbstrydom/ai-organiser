/**
 * "Open from last time" as it is drawn: on a meeting note (with the question which meeting it belongs with) and under a row of the waiting page.
 * It is drawn, never written: only Yes, No, Change…, Take off this list and Put back change a note, each its own property.
 *
 * It draws nothing first, reads, then fills. A result that is not the newest one, or that arrives after the release, is dropped.
 */
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { logger } from '../../utils/logger';
import { titleWithoutDay } from '../../utils/dateInTitle';
import { dayString } from '../../services/filing/laterDate';
import { describeMonth, describeShortDay } from '../../services/rhythm/bringBackOn';
import { canTakeOff, openFromLastTime, putBack, takeAllOff, takeOff } from '../../services/rhythm/lastTime';
import { joinSeries, lastOf, leaveSeries, membersOf, missesShared, roleOf, seriesIndex, seriesNoteAt, suggestSeries, type SeriesNote, type SeriesReason } from '../../services/rhythm/meetingSeries';
import { openCount, type NoteRef, type OpenList, type OpenRow } from '../../services/rhythm/openPoints';
import { onMeetingsChanged } from '../../services/rhythm/personMeetings';
import { weeklyRhythmOn } from '../../services/rhythm/rhythmGate';
import { err, type Result } from '../../core/result';
import { BringBackModal } from '../modals/BringBackModal';
import { openSameMeeting } from '../modals/SameMeetingModal';
import { openExistingNote } from '../utils/openExistingNote';
import { listen } from '../utils/domUtils';

const CLS = 'ai-organiser-last-time';
const PAGE = 20;
const SETTLE_MS = 400;

export interface LastTimeOptions {
    /** On the waiting page only the list is drawn, and nothing when nothing is open */
    page?: boolean;
    /** Which folds are open, kept by the owner across redraws */
    folds: Set<string>;
    /** The size changed (an editor measures its blocks) */
    drawn?: () => void;
}

type Shows =
    | { kind: 'nothing' }
    | { kind: 'ask'; with: SeriesNote; reasons: SeriesReason[] }
    | { kind: 'later'; last: SeriesNote }
    | { kind: 'shared' }
    | { kind: 'failed'; error: string }
    | { kind: 'list'; list: OpenList; shared: boolean };

/** What this note shows now, from the metadata cache; the list itself is read only for a note that shows it. */
async function readShows(plugin: AIOrganiserPlugin, path: string, page: boolean, now: number): Promise<Shows> {
    if (!weeklyRhythmOn(plugin.settings)) return { kind: 'nothing' };
    const note = seriesNoteAt(plugin, path);
    if (!note) return { kind: 'nothing' };
    const notes = seriesIndex(plugin);
    const shared = missesShared(notes, note);
    if (note.shared) return (note.said || shared) && !page ? { kind: 'shared' } : { kind: 'nothing' };
    const today = dayString(new Date(now));
    const series = membersOf(notes, note);
    if (series.length === 0) {
        if (shared) return page ? { kind: 'nothing' } : { kind: 'shared' };
        const other = page ? null : suggestSeries(note, notes);
        return other ? { kind: 'ask', with: other.note, reasons: other.reasons } : { kind: 'nothing' };
    }
    const last = lastOf(series, today);
    if (!page && last && roleOf(note, last, today) === 'earlier') return { kind: 'later', last };
    const list = await openFromLastTime(plugin, path, now);
    if (!list.ok) return { kind: 'failed', error: list.error };
    if (list.value === null || (page && openCount(list.value) + list.value.old.length === 0 && list.value.unread.length === 0 && !shared)) return { kind: 'nothing' };
    return { kind: 'list', list: list.value, shared };
}

/** Draw into `host` and keep it up to date until the returned function is called (more than once does no harm). */
export function mountLastTime(host: HTMLElement, plugin: AIOrganiserPlugin, path: string, options: LastTimeOptions): () => void {
    const r = plugin.t.rhythm;
    const doc = host.ownerDocument;
    const win = doc.defaultView ?? window;
    const cleanups: Array<() => void> = [];
    let run = 0;
    let gone = false;
    let busy = false;
    let key = '';
    let day = '';
    let settle: number | null = null;
    let midnight: number | null = null;
    let drawnOf: Shows = { kind: 'nothing' };
    let shownRows = new Map<string, number>();
    const box = host.createDiv({ cls: CLS });
    const status = host.createDiv({ cls: `${CLS}-status`, attr: { role: 'status' } });

    const describe = (d: string): string => describeShortDay(d, Date.now());
    const titled = (n: { title: string; day: string | null }): string => titleWithoutDay(n.title, n.day);
    const listed = (names: readonly string[]): string => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} ${r.openAnd} ${names[names.length - 1]}`);
    /** Why it asks, in the words of the notes: two reasons at most */
    const why = (reasons: readonly SeriesReason[]): string => reasons.slice(0, 2).map((x) => {
        if (x.kind === 'same-title') return r.openWhySameTitle;
        if (x.kind === 'title-words') return r.openWhyWords.replace('{words}', () => listed(x.words.slice(0, 3).map((w) => `"${w}"`)));
        if (x.kind === 'time') return r.openWhyTime.replace('{weekday}', r.openWeekdays[x.weekday]).replace('{time}', `${Math.floor(x.minutes / 60)}:${String(x.minutes % 60).padStart(2, '0')}`);
        return (x.names.length === 1 ? r.openWhyPerson : r.openWhyPeople).replace('{names}', () => listed(x.names.slice(0, 3)));
    }).join(' ');
    const fail = (code: string): string => formatGuidance(describeError(plugin.t, code));
    const goTo = (from: NoteRef, anchor: string): void => { void openExistingNote(plugin.app, from.path, plugin.t.process.noteMissing, anchor || undefined); };
    const release = (): void => { for (const c of cleanups.splice(0)) c(); };

    const load = async (): Promise<void> => {
        const mine = ++run;
        day = dayString(new Date());
        const shows = await readShows(plugin, path, options.page === true, Date.now()).catch((e: unknown): Shows => { logger.warn('Rhythm', 'What is open from last time could not be shown', e); return { kind: 'failed', error: 'last-meeting-unreadable' }; });
        if (gone || mine !== run) return;
        const next = JSON.stringify([shows, day]);
        if (next === key) return;
        key = next;
        draw(shows);
    };

    const button = (el: HTMLElement, text: string, onClick: () => void, name?: string): HTMLButtonElement => {
        const b = el.createEl('button', { text, ...(name ? { attr: { 'aria-label': name } } : {}) });
        b.type = 'button';
        b.disabled = busy;
        cleanups.push(listen(b, 'click', (e) => { e.preventDefault(); e.stopPropagation(); onClick(); }));
        return b;
    };
    const link = (el: HTMLElement, text: string, open: () => void): void => {
        const a = el.createEl('a', { text, cls: 'internal-link', attr: { role: 'link', tabindex: '0' } });
        const go = (e: Event): void => { e.preventDefault(); e.stopPropagation(); open(); };
        cleanups.push(listen(a, 'mousedown', (e) => { e.preventDefault(); e.stopPropagation(); }), listen(a, 'click', go), listen(a, 'keydown', (e) => { if (e.key === 'Enter') go(e); }));
    };
    const fold = (el: HTMLElement, id: string, title: string): HTMLElement => {
        const d = el.createEl('details', { cls: `${CLS}-fold` });
        const name = `${path}|${id}`;
        d.open = options.folds.has(name);
        d.createEl('summary', { text: title });
        cleanups.push(listen(d, 'toggle', () => { if (d.open) options.folds.add(name); else options.folds.delete(name); options.drawn?.(); }));
        return d;
    };

    /** One write at a time; every button waits for it, and the result is said in the status line. */
    const act = (work: () => Promise<Result<void>>, done: string): void => {
        if (busy) return;
        const wait = (on: boolean): void => { busy = on; for (const b of Array.from(box.querySelectorAll('button'))) b.disabled = on; };
        wait(true);
        status.setText('');
        void work().catch((e: unknown): Result<void> => { logger.error('Rhythm', 'An answer or change on the list failed', e); return err('write-failed'); }).then(async (res) => {
            if (gone) return;
            status.setText(res.ok ? done : fail(res.error));
            wait(false);
            await load();
            if (!gone) box.querySelector<HTMLElement>('summary')?.focus({ preventScroll: true });
            options.drawn?.();
        });
    };

    const rowEl = (list: HTMLElement, row: OpenRow, off: boolean): void => {
        const li = list.createEl('li', { cls: `${CLS}-row` });
        const text = li.createDiv({ cls: `${CLS}-text` });
        link(text, row.text, () => goTo(row.from, row.anchor));
        const facts = row.kind === 'action' ? [row.owner || r.openNoOwner, row.due ? r.openDue.replace('{date}', describe(row.due)) : r.openNoDate, ...(row.sent ? [r.openInGoogle] : [])] : [];
        const first = row.older[row.older.length - 1]?.from ?? row.from;
        if (drawnOf.kind === 'list' && first.path !== drawnOf.list.last.path) facts.push(r.openSince.replace('{date}', describeMonth(first.day, Date.now())));
        if (facts.length > 0) text.createSpan({ text: ` · ${facts.join(' · ')}`, cls: `${CLS}-facts` });
        for (const u of row.under) text.createDiv({ text: u, cls: `${CLS}-under` });
        for (const o of row.older) if (o.text !== row.text) { const line = text.createDiv({ cls: `${CLS}-under` }); line.createSpan({ text: `${describe(o.from.day)}: ` }); link(line, o.text, () => goTo(o.from, '')); }
        for (const told of row.told) { const line = text.createDiv({ cls: `${CLS}-under` }); line.createSpan({ text: `${(told.kind === 'decided' ? r.openDecided : r.openDone).replace('{date}', describe(told.from.day))} ` }); link(line, told.text, () => goTo(told.from, '')); }
        if (!canTakeOff(plugin, row)) return;
        if (off) button(li, r.openPutBack, () => act(() => putBack(plugin, row), r.openPutBackDone), `${r.openPutBack}: ${row.text}`);
        else button(li, r.openTakeOff, () => act(() => takeOff(plugin, row), r.openTakeOffDone), `${r.openTakeOff}: ${row.text}`);
    };
    const rowsEl = (el: HTMLElement, id: string, rows: readonly OpenRow[], off: boolean): void => {
        const ul = el.createEl('ul', { cls: `${CLS}-rows` });
        let n = 0;
        const more = (upTo: number): void => {
            for (; n < Math.min(rows.length, upTo); n++) rowEl(ul, rows[n], off);
            // How far it was opened, not how many rows there were: a row that comes back is not behind the button
            shownRows.set(id, Math.max(PAGE, upTo));
        };
        more(shownRows.get(id) ?? PAGE);
        if (n < rows.length) { const b = button(el, r.lastMetMore, () => { more(n + PAGE); b.hidden = n >= rows.length; options.drawn?.(); }); }
    };

    const drawList = (list: OpenList, shared: boolean): void => {
        const count = openCount(list);
        const complete = list.unread.length === 0 && !shared;
        const title = count > 0 || !complete ? r.openTitle.replace('{n}', String(count)) : list.old.length > 0 ? r.openOnlyOld.replace('{n}', String(list.old.length)) : r.openNothing;
        const d = fold(box, 'list', title);
        if (list.last.path !== path || options.page) { const line = d.createDiv({ cls: `${CLS}-from` }); line.createSpan({ text: `${describe(list.last.day)}: ` }); link(line, titled(list.last), () => goTo(list.last, '')); }
        for (const t of list.unread) d.createDiv({ text: r.openUnread.replace('{title}', () => t), cls: `${CLS}-note` });
        if (shared) d.createDiv({ text: plugin.t.process.meetingSharedId, cls: `${CLS}-note` });
        if (list.decisionsUnknown) d.createDiv({ text: r.openDecisionsUnknown, cls: `${CLS}-note` });
        if (list.unread.length > 0 || list.decisionsUnknown) button(d.createDiv({ cls: `${CLS}-buttons` }), r.openTryAgain, () => { key = ''; void load(); });
        if (list.rows.length > 0) rowsEl(d, 'rows', list.rows, false);
        if (list.earlier.length > 0) rowsEl(fold(d, 'earlier', r.openEarlier.replace('{n}', String(list.earlier.length))), 'earlier', list.earlier, false);
        if (list.old.length > 0) {
            const old = fold(d, 'old', r.openOld.replace('{n}', String(list.old.length)));
            if (list.old.some((o) => canTakeOff(plugin, o))) button(old.createDiv({ cls: `${CLS}-buttons` }), r.openTakeAllOff, () => act(() => takeAllOff(plugin, list.old), r.openTakeOffDone));
            rowsEl(old, 'old', list.old, false);
        }
        if (list.takenOff.length > 0) rowsEl(fold(d, 'off', r.openTakenOff.replace('{n}', String(list.takenOff.length))), 'off', list.takenOff, true);
        if (options.page) return;
        const buttons = d.createDiv({ cls: `${CLS}-buttons` });
        button(buttons, r.agendaNextMeeting, () => new BringBackModal(plugin.app, plugin, path).open());
        button(buttons, r.openChange, () => openSameMeeting(plugin, path));
    };

    const draw = (shows: Shows): void => {
        release();
        if (shows.kind !== drawnOf.kind) shownRows = new Map();
        drawnOf = shows;
        const held = box.contains(doc.activeElement) ? doc.activeElement?.getAttribute('aria-label') ?? '' : null;
        box.empty();
        if (shows.kind === 'ask') {
            const line = box.createDiv({ cls: `${CLS}-ask` });
            line.createSpan({ text: r.openAsk.replace('{title}', () => titled(shows.with)).replace('{date}', () => describe(shows.with.day ?? '')) });
            line.createSpan({ text: why(shows.reasons), cls: `${CLS}-facts` });
            button(line, r.openAskYes, () => act(() => joinSeries(plugin, shows.with.path, path), r.sameMeetingDone));
            button(line, r.openAskNo, () => act(() => leaveSeries(plugin, path), ''));
            button(line, r.openAskOther, () => openSameMeeting(plugin, path));
        } else if (shows.kind === 'later') {
            const line = box.createDiv();
            line.createSpan({ text: `${r.openLater} ` });
            link(line, `${titled(shows.last)}, ${describe(shows.last.day ?? '')}`, () => goTo({ path: shows.last.path, title: shows.last.title, day: '' }, ''));
        } else if (shows.kind === 'shared') box.createDiv({ text: plugin.t.process.meetingSharedId, cls: `${CLS}-note` });
        else if (shows.kind === 'failed') box.createDiv({ text: fail(shows.error), cls: `${CLS}-note` });
        else if (shows.kind === 'list') drawList(shows.list, shows.shared);
        if (held) Array.from(box.querySelectorAll<HTMLElement>('button[aria-label]')).find((b) => b.getAttribute('aria-label') === held)?.focus({ preventScroll: true });
        options.drawn?.();
    };

    // What it is made of changed (a meeting note, any file the cache read again): read once things have settled.
    const soon = (): void => {
        if (settle !== null) win.clearTimeout(settle);
        settle = win.setTimeout(() => { settle = null; void load(); }, SETTLE_MS);
    };
    // "Last time" is another meeting tomorrow: at midnight, and when the app is looked at again after a sleep.
    const nextDay = (): void => {
        const now = new Date();
        midnight = win.setTimeout(() => { nextDay(); void load(); }, new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1).getTime() - now.getTime());
    };
    const looked = (): void => { if (!doc.hidden && day !== '' && dayString(new Date()) !== day) void load(); };
    const unlisten = onMeetingsChanged(plugin, soon);
    const unwatch = listen(doc, 'visibilitychange' as keyof HTMLElementEventMap, looked);
    win.addEventListener('focus', looked);
    nextDay();
    void load();

    return () => {
        if (gone) return;
        gone = true;
        unlisten();
        unwatch();
        win.removeEventListener('focus', looked);
        if (settle !== null) win.clearTimeout(settle);
        if (midnight !== null) win.clearTimeout(midnight);
        release();
    };
}
