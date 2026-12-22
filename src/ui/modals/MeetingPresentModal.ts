import { Modal, type App } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import type { MeetingNamesService } from '../../services/meetingPipeline/people/meetingNamesService';
import { PeopleChips, type Choice } from '../components/PeopleChips';
import { InvitePanel, inviteChoices } from '../components/InvitePanel';
import { noInvite, type Invite } from '../../services/meetingPipeline/people/inviteStore';
import { listen } from '../utils/domUtils';

/** Who was there at a recording that is not imported yet. Every click counts at once; closing the window keeps them. */
export class MeetingPresentModal extends Modal {
    private readonly ticked: Map<string, Choice>;
    private readonly people: PeopleChips;
    private readonly panel: InvitePanel;
    private live: HTMLElement | null = null;
    private closing = false;
    private parts: Array<() => void> = [];
    private readonly cleanups: Array<() => void> = [];

    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly names: MeetingNamesService, private readonly title: string, present: readonly Choice[], private readonly done: (present: Choice[], invite: Invite) => void, private invite: Invite = noInvite()) {
        super(app);
        this.ticked = new Map(present.map((c) => [c.key, c]));
        this.people = new PeopleChips(names, plugin.t.meetingNames, (k) => this.ticked.has(k), ({ key, name, ref }) => {
            if (this.ticked.has(key)) this.ticked.delete(key); else this.ticked.set(key, { key, name, ref });
            this.people.keep({ key, name, ref });
            this.render(key);
        });
        this.people.sort(null, [...present]);
        this.panel = new InvitePanel(plugin, names, {
            invite: () => this.invite,
            changed: (next) => { this.invite = next; this.showInvited(); if (!this.closing) this.render(null); },
            redraw: () => { if (!this.closing) this.render(null); },
            renamed: (id, name) => {
                const key = `id:${id}`;
                if (this.ticked.has(key)) this.ticked.set(key, { key, name, ref: { id } });
                this.people.sort(null, [...this.ticked.values()]);
            },
            say: (text) => this.live?.setText(text),
        });
        this.showInvited();
    }

    private showInvited(): void {
        const invited = inviteChoices(this.names, this.invite.invited);
        for (const c of invited) this.people.keep(c);
        this.people.setInvited(invited, () => {
            for (const c of invited) if (!c.declined) this.ticked.set(c.key, c);
            this.render(null);
        });
    }

    onOpen(): void {
        this.modalEl.addClass('ai-organiser-names');
        this.setTitle(this.plugin.t.meetingNames.whoWasThere);
        this.live = this.contentEl.createDiv({ cls: 'ai-organiser-plaud-status', attr: { 'aria-live': 'polite', role: 'status' } });
        this.body = this.contentEl.createDiv();
        this.cleanups.push(listen(this.modalEl, 'paste', (e) => { if (this.panel.takePicture(e.clipboardData)) e.preventDefault(); }));
        this.render(null);
        this.people.focus();
    }
    onClose(): void {
        this.closing = true;
        this.panel.keepTyped();
        this.panel.reset();
        for (const c of [...this.parts.splice(0), ...this.cleanups.splice(0)]) c();
        this.contentEl.empty();
        this.done([...this.ticked.values()], this.invite);
    }

    private body!: HTMLElement;

    private render(focus: string | null): void {
        const el = this.body;
        const was = focus === null ? (el.ownerDocument.activeElement as HTMLElement | null)?.dataset?.control : undefined;
        for (const c of this.parts.splice(0)) c();
        el.empty();
        el.createEl('p', { cls: 'setting-item-description', text: `${this.title}. ${this.plugin.t.meetingNames.whoWasThereSays}` });
        this.panel.draw(el, this.parts);
        this.people.draw(el, this.parts);
        const b = el.createDiv({ cls: 'ai-organiser-names-buttons' }).createEl('button', { text: this.plugin.t.meetingNames.presentDone, cls: 'mod-cta', attr: { type: 'button', 'data-control': 'done' } });
        this.parts.push(listen(b, 'click', () => this.close()));
        const target = focus !== null ? `person-${focus}` : was;
        if (target !== undefined) el.querySelector<HTMLElement>(`[data-control="${CSS.escape(target)}"]`)?.focus();
    }
}
