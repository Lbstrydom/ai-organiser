import { Modal, type App } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import type { MeetingNamesService } from '../../services/meetingPipeline/people/meetingNamesService';
import { PeopleChips, type Choice } from '../components/PeopleChips';
import { listen } from '../utils/domUtils';

/** Who was there at a recording that is not imported yet. Every click counts at once; closing the window keeps them. */
export class MeetingPresentModal extends Modal {
    private readonly ticked: Map<string, Choice>;
    private readonly people: PeopleChips;
    private parts: Array<() => void> = [];

    constructor(app: App, private readonly plugin: AIOrganiserPlugin, names: MeetingNamesService, private readonly title: string, present: readonly Choice[], private readonly done: (present: Choice[]) => void) {
        super(app);
        this.ticked = new Map(present.map((c) => [c.key, c]));
        this.people = new PeopleChips(names, plugin.t.meetingNames, (k) => this.ticked.has(k), ({ key, name, ref }) => {
            if (this.ticked.has(key)) this.ticked.delete(key); else this.ticked.set(key, { key, name, ref });
            this.people.keep({ key, name, ref });
            this.render(key);
        });
        this.people.sort(null, [...present]);
    }

    onOpen(): void {
        this.modalEl.addClass('ai-organiser-names');
        this.setTitle(this.plugin.t.meetingNames.whoWasThere);
        this.render(null);
        this.people.focus();
    }
    onClose(): void {
        for (const c of this.parts.splice(0)) c();
        this.contentEl.empty();
        this.done([...this.ticked.values()]);
    }

    private render(focus: string | null): void {
        for (const c of this.parts.splice(0)) c();
        const el = this.contentEl;
        el.empty();
        el.createEl('p', { cls: 'setting-item-description', text: `${this.title}. ${this.plugin.t.meetingNames.whoWasThereSays}` });
        this.people.draw(el, this.parts);
        const b = el.createDiv({ cls: 'ai-organiser-names-buttons' }).createEl('button', { text: this.plugin.t.meetingNames.presentDone, cls: 'mod-cta', attr: { type: 'button', 'data-control': 'done' } });
        this.parts.push(listen(b, 'click', () => this.close()));
        if (focus !== null) el.querySelector<HTMLElement>(`[data-control="${CSS.escape(`person-${focus}`)}"]`)?.focus();
    }
}
