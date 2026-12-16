/**
 * The people that were named in meetings, in the Plaud import settings: find, rename, merge and remove, the same on every computer. It
 * shows names only; nothing about how often someone was there.
 */
import { App, FuzzySuggestModal, Modal, Notice, Setting } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import type { Result } from '../../core/result';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { plural } from '../../utils/plural';
import type { MeetingNamesService } from '../../services/meetingPipeline/people/meetingNamesService';
import { sameNameKey, type Person } from '../../services/meetingPipeline/people/meetingPeople';
import { confirmWithModal } from '../modals/ConfirmationModal';

/** Rows drawn at once; the filter finds the rest. */
const SHOWN = 50;

class PersonPicker extends FuzzySuggestModal<Person> {
    constructor(app: App, private readonly people: Person[], title: string, private readonly done: (p: Person) => void) { super(app); this.setPlaceholder(title); }
    getItems(): Person[] { return this.people; }
    getItemText(p: Person): string { return p.name; }
    onChooseItem(p: Person): void { this.done(p); }
}

class RenameModal extends Modal {
    constructor(private readonly plugin: AIOrganiserPlugin, private readonly person: Person, private readonly save: (name: string) => Promise<string | null>) { super(plugin.app); }
    onOpen(): void {
        const t = this.plugin.t.meetingNames;
        this.setTitle(`${t.rename}: ${this.person.name}`);
        let name = this.person.name;
        const problem = this.contentEl.createEl('p', { cls: 'ai-organiser-plaud-error', attr: { role: 'alert' } });
        const submit = async (): Promise<void> => { const e = await this.save(name); if (e === null) this.close(); else problem.setText(e); };
        new Setting(this.contentEl).setName(t.rename).addText((text) => {
            text.setValue(name).onChange((v) => { name = v; });
            text.inputEl.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); void submit(); } });
            text.inputEl.select();
        });
        new Setting(this.contentEl)
            .addButton((b) => b.setButtonText(t.cancel).onClick(() => this.close()))
            .addButton((b) => b.setButtonText(t.save).setCta().onClick(() => { void submit(); }));
    }
    onClose(): void { this.contentEl.empty(); }
}

export class MeetingPeopleList {
    private filter = '';
    private readonly status: HTMLElement;
    private readonly list: HTMLElement;

    constructor(private readonly plugin: AIOrganiserPlugin, private readonly names: MeetingNamesService, el: HTMLElement) {
        const t = plugin.t.meetingNames;
        el.empty();
        this.status = el.createDiv({ cls: 'setting-item-description' });
        new Setting(el).setName(t.peopleName).setDesc(t.peopleDesc)
            .addText((text) => text.setPlaceholder(t.peopleFind).onChange((v) => { this.filter = v.trim().toLowerCase(); this.drawList(); }));
        this.list = el.createDiv({ cls: 'ai-organiser-people-list' });
    }

    draw(): void {
        const t = this.plugin.t.meetingNames;
        const say = (code: string): string => formatGuidance(describeError(this.plugin.t, code));
        this.status.empty();
        const waiting = this.names.counts().waiting;
        if (!this.names.on() && waiting > 0) this.status.createDiv({ text: plural(t.settingHeld, waiting) });
        const h = this.names.health();
        if (h.readOnly) this.status.createDiv({ cls: 'ai-organiser-plaud-warning', text: say('meeting-people-protected') });
        if (h.many) this.status.createDiv({ text: t.manyFiles });
        if (h.unreadable + h.missing.length > 0) {
            const line = this.status.createDiv({ cls: 'ai-organiser-plaud-warning', text: say('meeting-people-unreadable') });
            if (h.missing.length > 0) {
                line.createSpan({ text: ` ${t.ignoreDesc} ` });
                line.createEl('button', { text: t.ignore }).addEventListener('click', () => { void this.names.ignoreMissing().then(() => this.draw()); });
            }
        }
        this.drawList();
    }

    private drawList(): void {
        const t = this.plugin.t.meetingNames;
        const all = [...this.names.store.get().people.values()].sort((a, b) => a.name.localeCompare(b.name));
        const found = all.filter((p) => [p.name, ...p.aliases].some((n) => n.toLowerCase().includes(this.filter)));
        const readOnly = this.names.health().readOnly;
        this.list.empty();
        if (found.length === 0) this.list.createEl('p', { cls: 'setting-item-description', text: t.peopleNone });
        for (const p of found.slice(0, SHOWN)) {
            const row = new Setting(this.list).setName(p.name);
            if (p.aliases.length > 0) row.setDesc(p.aliases.join(', '));
            if (readOnly) continue;
            row.addButton((b) => b.setButtonText(t.rename).onClick(() => new RenameModal(this.plugin, p, (name) => this.rename(p, name)).open()));
            if (all.length > 1) row.addButton((b) => b.setButtonText(t.merge).onClick(() => new PersonPicker(this.plugin.app, all.filter((x) => x.id !== p.id), t.mergeTitle.replace('{name}', () => p.name), (into) => { void this.run(this.names.mergePeople(p.id, into.id)); }).open()));
            row.addButton((b) => b.setButtonText(t.remove).setWarning().onClick(() => { void this.remove(p); }));
        }
        if (found.length > SHOWN) this.list.createEl('p', { cls: 'setting-item-description', text: '…' });
    }

    private async rename(p: Person, name: string): Promise<string | null> {
        const key = sameNameKey(name);
        if ([...this.names.store.get().people.values()].some((x) => x.id !== p.id && sameNameKey(x.name) === key)) return this.plugin.t.meetingNames.sameName;
        const r = await this.names.renamePerson(p.id, name);
        this.draw();
        return r.ok ? null : formatGuidance(describeError(this.plugin.t, r.error));
    }

    private async remove(p: Person): Promise<void> {
        const t = this.plugin.t.meetingNames;
        if (await confirmWithModal(this.plugin, t.removeTitle.replace('{name}', () => p.name), t.removeAsk.replace('{name}', () => p.name))) await this.run(this.names.removePerson(p.id));
    }

    private async run(work: Promise<Result<void>>): Promise<void> {
        const r = await work;
        if (!r.ok) new Notice(formatGuidance(describeError(this.plugin.t, r.error)), 9000);
        this.draw();
    }
}
