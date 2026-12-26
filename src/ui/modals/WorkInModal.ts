import { shownStyleName } from '../../utils/styleNames';
import { ButtonComponent, type DropdownComponent, Modal, Setting } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { DEFAULT_DETAIL_STRATEGY } from '../../core/constants';
import type { DetailStrategy, FormatStrategy, PlacementStrategy } from '../../core/constants';
import { mainAiName } from '../../services/aiJobs';
import type { Persona } from '../../services/configurationService';
import { thingTitle } from '../../services/keptForLater/workInText';
import type { KeptEntry } from '../../utils/keptSection';
import { listen, mainFirstOnPhone } from '../utils/domUtils';

/** Where the texts go: `add` puts each beside what it belongs to and leaves the person's sentences alone. */
export type WorkPlacement = 'add' | PlacementStrategy;
export interface WorkInChoice {
    /** The kept things that are not ticked, by their place in the list. */
    readonly off: Set<number>;
    placement: WorkPlacement;
    format: FormatStrategy;
    /** Null until the person chooses one: the standard length depends on the place. */
    detail: DetailStrategy | null;
    persona: Persona;
    tags: boolean;
}

/** Beside the person's own sentences only the key points; a text for a whole place is as before. */
export const detailOf = (choice: Pick<WorkInChoice, 'detail' | 'placement'>): DetailStrategy => choice.detail ?? (choice.placement === 'add' ? 'concise' : DEFAULT_DETAIL_STRATEGY);

/** "Work in what I kept", before anything is sent: which things, and folded away how. */
export class WorkInModal extends Modal {
    private cleanups: (() => void)[] = [];
    private said!: HTMLElement;
    private none!: HTMLElement;
    private start!: ButtonComponent;

    constructor(private readonly plugin: AIOrganiserPlugin, private readonly entries: readonly KeptEntry[], private readonly personas: readonly Persona[], private readonly choice: WorkInChoice, private readonly then: { keep(): void; go(choice: WorkInChoice): void }) { super(plugin.app); }

    onOpen(): void {
        const t = this.plugin.t.modals.workIn;
        const { contentEl, choice } = this;
        this.setTitle(t.title);
        this.modalEl.addClass('ai-organiser-keep');
        if (!this.entries.length) {
            contentEl.createEl('p', { text: t.nothingKept });
            new Setting(contentEl).addButton((b) => b.setButtonText(t.keepSomething).setCta().onClick(() => { this.close(); this.then.keep(); }));
            return;
        }
        this.said = contentEl.createEl('p', { cls: 'ai-organiser-keep-old' });
        const list = contentEl.createEl('ul', { cls: 'ai-organiser-work-in-list' });
        this.entries.forEach((entry, i) => {
            const row = list.createEl('li');
            const label = row.createEl('label', { cls: 'ai-organiser-keep-tick' });
            const tick = label.createEl('input', { type: 'checkbox' });
            tick.checked = !choice.off.has(i);
            label.createSpan({ text: thingTitle(entry) });
            this.cleanups.push(listen(tick, 'change', () => { if (tick.checked) choice.off.delete(i); else choice.off.add(i); this.draw(); }));
            const whole = [entry.link, entry.text].filter(Boolean).join('\n\n');
            if (!whole || whole === thingTitle(entry)) return;
            const fold = row.createEl('details');
            fold.createEl('summary', { text: t.show, attr: { 'aria-label': t.showOf.replace('{title}', () => thingTitle(entry)) } });
            fold.createDiv({ cls: 'ai-organiser-work-in-text', text: whole });
        });
        this.none = contentEl.createEl('p', { cls: 'ai-organiser-keep-problem', attr: { role: 'status' } });
        this.more(contentEl);
        let cancel: HTMLElement | undefined;
        new Setting(contentEl)
            .addButton((b) => { cancel = b.setButtonText(this.plugin.t.modals.cancel).onClick(() => this.close()).buttonEl; })
            .addButton((b) => { this.start = b.setButtonText(t.start).setCta().onClick(() => { this.close(); this.then.go(choice); }); });
        mainFirstOnPhone(cancel);
        this.draw();
    }

    onClose(): void {
        for (const done of this.cleanups) done();
        this.cleanups = [];
        this.contentEl.empty();
    }

    private draw(): void {
        const t = this.plugin.t.modals.workIn;
        const { placement, off } = this.choice;
        const { serviceType, cloudServiceType } = this.plugin.settings;
        const ai = mainAiName(this.plugin.t, serviceType === 'cloud' ? cloudServiceType : 'own-server');
        this.said.setText((placement === 'cursor' || placement === 'append' ? t.sentThings : placement === 'add' ? t.sentAll : t.sentRewrite).replace('{ai}', () => ai));
        const none = off.size >= this.entries.length;
        this.none.setText(none ? t.tickOne : '');
        this.start.setDisabled(none);
    }

    /** What most people never change, folded away. */
    private more(parent: HTMLElement): void {
        const t = this.plugin.t.modals.workIn;
        const { choice } = this;
        const box = parent.createEl('details', { cls: 'ai-organiser-work-in-more' });
        box.createEl('summary', { text: t.more });
        const pick = <T extends string>(name: string, options: readonly (readonly [T, string])[], now: T, set: (value: T) => void): DropdownComponent => {
            let list!: DropdownComponent;
            new Setting(box).setName(name).addDropdown((d) => {
                list = d;
                for (const [value, label] of options) d.addOption(value, label);
                d.selectEl.setAttribute('aria-label', name);
                d.setValue(now).onChange((value) => { set(value as T); this.draw(); });
            });
            return list;
        };
        pick<WorkPlacement>(t.where, [['add', t.whereAdd], ['append', t.whereAppend], ['cursor', t.whereCursor], ['callout', t.whereCallout], ['merge', t.whereMerge]], choice.placement, (v) => { choice.placement = v; length.setValue(detailOf(choice)); });
        pick<FormatStrategy>(t.form, [['prose', t.formProse], ['bullets', t.formBullets], ['tasks', t.formTasks], ['table', t.formTable]], choice.format, (v) => { choice.format = v; });
        const length = pick<DetailStrategy>(t.length, [['full', t.lengthFull], ['concise', t.lengthConcise], ['summary', t.lengthSummary]], detailOf(choice), (v) => { choice.detail = v; });
        if (this.personas.length > 1) pick(t.style, this.personas.map((p) => [p.id, shownStyleName(p.name)] as const), choice.persona.id, (id) => { choice.persona = this.personas.find((p) => p.id === id) ?? choice.persona; });
        const label = box.createEl('label', { cls: 'ai-organiser-keep-tick' });
        const tick = label.createEl('input', { type: 'checkbox' });
        tick.checked = choice.tags;
        label.createSpan({ text: t.tags });
        this.cleanups.push(listen(tick, 'change', () => { choice.tags = tick.checked; }));
    }
}
