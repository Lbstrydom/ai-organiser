/**
 * The marks "Someday" and "Project…" on the rows of Review meeting actions. A mark is only held here: nothing is written or sent until Send,
 * and Undo takes it away completely.
 */
import { App } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { somedayDestination } from '../services/meetingPipeline/meetingDestination';
import type { ActionChoice, Selection } from '../services/meetingPipeline/meetingActionsService';
import type { ReviewMeeting, ReviewRow } from '../services/meetingPipeline/reviewModel';
import { getProjectService } from '../services/projects/projectService';
import { rowTakesChoice } from '../services/rhythm/raiseChoices';
import { MeetingProjectModal } from './modals/MeetingProjectModal';

export interface Mark {
    as: ActionChoice;
    /** The project's name as shown */
    name: string;
    fingerprint: string;
    /** How the row's tick stood before the first choice, so Undo puts it back */
    before: TickState;
    /** Why Send left this row out */
    note: string;
}
export interface TickState { ticked: boolean; auto: boolean; declined: boolean }

/** What the window does for the marks. */
export interface ChoiceHost {
    readonly app: App;
    readonly plugin: AIOrganiserPlugin;
    tickState(key: string): TickState;
    tickFor(key: string): void;
    restoreTick(key: string, state: TickState): void;
    redraw(): void;
}

export class MeetingChoices {
    readonly marks = new Map<string, Mark>();
    private readonly focus = new Map<string, HTMLElement>();

    constructor(private readonly host: ChoiceHost) {}

    private get t() { return this.host.plugin.t.meetingPipeline; }

    private canSomeday(): boolean { return somedayDestination(this.host.plugin.settings) !== null; }

    /** The projects a row can choose from: the archive and ids two notes carry are left out. */
    private projects() {
        const index = getProjectService(this.host.plugin)?.index();
        return index ? index.projects.filter((p) => p.rootKind !== 'archive' && !index.duplicates.has(p.aioId)) : [];
    }

    private canProject(): boolean {
        const service = getProjectService(this.host.plugin);
        return !!service && (service.newProjectRoot() !== null || this.projects().length > 0);
    }

    /** True when this row can take a choice now (the switch, what is set up, and the row itself). */
    offered(row: ReviewRow, canSend: boolean): boolean {
        return this.host.plugin.settings.meetingActionChoices === true && canSend && row.key !== '' && rowTakesChoice(row) && (this.canSomeday() || this.canProject());
    }

    selectionPart(key: string): Pick<Selection, 'as'> {
        const mark = this.marks.get(key);
        return mark ? { as: mark.as } : {};
    }

    hasProject(): boolean {
        return [...this.marks.values()].some((m) => m.as.kind === 'project');
    }

    private set(row: ReviewRow, as: ActionChoice, name: string): void {
        const before = this.marks.get(row.key)?.before ?? this.host.tickState(row.key);
        this.marks.set(row.key, { as, name, fingerprint: row.fingerprint, before, note: '' });
        this.host.tickFor(row.key);
        this.host.redraw();
        this.focus.get(row.key)?.focus();
    }

    private undo(key: string): void {
        const mark = this.marks.get(key);
        if (!mark) return;
        this.marks.delete(key);
        this.host.restoreTick(key, mark.before);
        this.host.redraw();
    }

    private openProject(meeting: ReviewMeeting, row: ReviewRow, opener: HTMLElement): void {
        const service = getProjectService(this.host.plugin);
        if (!service) return;
        const mark = this.marks.get(row.key);
        const source = service.resolveSourceProject(meeting.notePath);
        new MeetingProjectModal(this.host.app, this.host.plugin, {
            words: row.line.text,
            projects: this.projects(),
            ...(source.kind === 'project' ? { suggested: source.aioId } : {}),
            newRoot: service.newProjectRoot(),
            ...(mark?.as.kind === 'project' ? { initial: { project: mark.as.project, name: mark.name, step: mark.as.step } } : {}),
            onUse: (choice) => this.set(row, { kind: 'project', project: choice.project, step: choice.step }, choice.name),
            onCancel: () => opener.focus(),
        }).open();
    }

    /** The buttons and the chosen line of one row, after its other buttons. */
    draw(body: HTMLElement, actions: HTMLElement, meeting: ReviewMeeting, row: ReviewRow): void {
        const t = this.t;
        const mark = this.marks.get(row.key);
        const button = (host: HTMLElement, label: string, fn: (el: HTMLElement) => void): HTMLElement => {
            const el = host.createEl('button', { cls: 'clickable-icon', text: label });
            el.addEventListener('click', () => fn(el));
            return el;
        };
        if (!mark) {
            if (this.canSomeday()) button(actions, t.choiceSomedayButton, () => this.set(row, { kind: 'someday' }, ''));
            if (this.canProject()) button(actions, t.choiceProjectButton, (el) => this.openProject(meeting, row, el));
            return;
        }
        const line = body.createDiv({ cls: 'ai-organiser-meeting-choice' });
        const list = somedayDestination(this.host.plugin.settings)?.title ?? '';
        const says = mark.as.kind === 'someday'
            ? t.choiceSomeday.replace('{list}', () => list)
            : t.choiceProject.replace('{name}', () => mark.name).replace('{step}', () => (mark.as.kind === 'project' ? mark.as.step : ''));
        line.createSpan({ text: says, attr: { role: 'status' } });
        if (mark.as.kind === 'project') button(line, t.choiceChange, (el) => this.openProject(meeting, row, el));
        else if (this.canProject()) button(line, t.choiceProjectButton, (el) => this.openProject(meeting, row, el));
        this.focus.set(row.key, button(line, t.choiceUndo, () => this.undo(row.key)));
        if (mark.note !== '') body.createDiv({ cls: 'ai-organiser-meeting-error', text: mark.note, attr: { role: 'alert' } });
    }

    /** After a new reading: a choice whose action is gone, decided or changed is dropped. True when one was. */
    reconcile(rows: ReadonlyMap<string, ReviewRow>, restore: boolean): boolean {
        let dropped = false;
        for (const [key, mark] of this.marks) {
            const row = rows.get(key);
            if (row && rowTakesChoice(row) && row.fingerprint === mark.fingerprint) continue;
            this.marks.delete(key);
            if (restore) this.host.restoreTick(key, mark.before);
            dropped = true;
        }
        return dropped;
    }

    /** What Send left out stays, with its reason, and a row that was not sent keeps its choice; the rest is cleared. A project that was made is from then on an existing one. */
    afterSend(sent: ReadonlySet<string>, refused: ReadonlyArray<{ key: string; code: string }>, made: ReadonlyArray<{ name: string; aioId: string }>, reason: (code: string) => string): void {
        const why = new Map(refused.map((r) => [r.key, r.code]));
        for (const [key, mark] of this.marks) {
            const code = why.get(key);
            if (code === undefined) { if (sent.has(key)) this.marks.delete(key); continue; }
            mark.note = reason(code);
            const as = mark.as;
            if (as.kind !== 'project' || !('newName' in as.project)) continue;
            const newName = as.project.newName.trim().toLowerCase();
            const hit = made.find((m) => m.name.toLowerCase() === newName);
            if (hit) { mark.as = { ...as, project: { aioId: hit.aioId } }; mark.name = hit.name; }
        }
    }
}
