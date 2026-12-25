/**
 * "What do you want to do?": one list of ticks. Shown once to a new user after the first summary, and at any time from "More you can do" in the settings.
 * Beside each tick stands what it still needs. Nothing is written before the button, and only what was changed is.
 */
import { App, ButtonComponent, Modal, Notice, Platform } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { readAiFacts } from '../../services/aiJobFacts';
import { answerJob, jobNeedText, type AiJobId } from '../../services/aiJobs';
import { lineOf, type AiLine } from '../../services/aiLines';
import { lineText } from '../settings/aiResults';
import { desktopOnlyFeature } from '../../services/featureActivation';
import { resolveEnable } from '../../services/featureService';
import { reloadSelf } from '../../services/pluginLifecycle';
import { setupNeeds } from '../../services/setupNeeds';
import { planWants, saveWants, wantAlso, WANT_GROUPS, WANTS, wantsOn, type WantGroup, type WantId } from '../../services/wants';
import { openSettingsPage, settingsPageReopener } from '../../utils/noticeUtils';
import { nameByHeading } from '../utils/domUtils';

/** What the AI does for a tick, and whether it worked. */
type Lines = ReadonlyMap<AiJobId, AiLine>;

export class WantListModal extends Modal {
    private readonly before: ReadonlySet<WantId>;
    private readonly ticked: Set<WantId>;
    private readonly t: AIOrganiserPlugin['t']['settingsPages']['wants'];
    private confirm!: HTMLElement;
    private button!: ButtonComponent;
    private busy = false;
    private inAzure = false;
    /** The person read what else goes off, for exactly these ticks. */
    private readFor = '';

    /** `also`: ticks from "Help me choose", set for the person but not yet done. */
    constructor(app: App, private readonly plugin: AIOrganiserPlugin, also: ReadonlySet<WantId> = new Set()) {
        super(app);
        this.t = plugin.t.settingsPages.wants;
        this.before = wantsOn(plugin.settings);
        this.ticked = new Set([...this.before, ...also]);
    }

    onOpen(): void {
        this.titleEl.setText(this.t.title);
        this.contentEl.addClass('ai-organiser-wants');
        this.contentEl.createEl('p', { text: this.t.intro });
        const list = this.contentEl.createDiv();
        this.confirm = this.contentEl.createDiv({ attr: { role: 'status' } });
        const buttons = this.contentEl.createDiv({ cls: 'ai-organiser-setup-buttons' });
        new ButtonComponent(buttons).setButtonText(this.t.close).onClick(() => this.close());
        this.button = new ButtonComponent(buttons).setCta().onClick(() => void this.save());
        this.changed();
        // The list stands without the keys as well: then it does not say what the AI needs.
        void this.look().then((lines) => this.draw(list, lines), () => this.draw(list, new Map()));
    }

    private async look(): Promise<Lines> {
        const read = await readAiFacts(this.plugin);
        if (!read.ok) return new Map();
        const facts = read.value;
        this.inAzure = !!facts.azure;
        const jobs = [...new Set(Object.values(WANTS).flatMap(({ job }) => job ?? []))];
        return new Map(await Promise.all(jobs.map(async (job) => [job, await lineOf(this.plugin, job, facts)
            // What it needs is known without the last result.
            .catch((): AiLine => ({ job, answer: answerJob(job, facts), ask: null, result: null, state: 'no-answer', toTest: false }))] as const)));
    }

    onClose(): void {
        this.contentEl.empty();
    }

    private draw(list: HTMLElement, lines: Lines): void {
        for (const group of Object.keys(WANT_GROUPS) as WantGroup[]) {
            const box = list.createDiv({ attr: { role: 'group' } });
            nameByHeading(box, box.createEl('h3', { text: this.t.groups[group] }));
            for (const id of WANT_GROUPS[group]) this.drawTick(box, id, lines);
        }
        list.querySelector<HTMLElement>('input')?.focus();
    }

    private drawTick(box: HTMLElement, id: WantId, lines: Lines): void {
        const label = box.createEl('label', { cls: 'ai-organiser-first-time-tick' });
        const tick = label.createEl('input', { type: 'checkbox' });
        tick.checked = this.ticked.has(id);
        const texts = label.createSpan();
        texts.createSpan({ text: this.t.names[id] });
        // Plain until it is ticked (styles.css): a need is no warning before somebody wants the thing.
        const need = this.needText(id, lines);
        if (need) texts.createDiv({ text: need, cls: 'ai-organiser-want-need' });
        const note = this.noteText(id);
        if (note) texts.createDiv({ text: note, cls: 'ai-organiser-want-note' });
        // On a phone, what only a computer can do is no choice; one that is on stays as it is.
        tick.disabled = this.computerOnly(id);
        tick.addEventListener('change', () => { if (tick.checked) this.ticked.add(id); else this.ticked.delete(id); this.changed(); });
    }

    private computerOnly(id: WantId): boolean {
        const { features } = WANTS[id];
        return Platform.isMobile && features.length > 0 && features.every(desktopOnlyFeature);
    }

    /** What stands between a tick and the result, as it is now. */
    private needText(id: WantId, lines: Lines): string {
        const { t, settings } = this.plugin;
        if (this.computerOnly(id)) return '';
        const { features, job } = WANTS[id];
        const line = job && lines.get(job);
        const flags = features.reduce((now, feature) => resolveEnable(now, feature).flags, settings.featureFlags);
        const steps = setupNeeds({ ...settings, featureFlags: flags }, Platform.isMobile, features);
        return [
            line && !line.answer.now ? jobNeedText(t, line.answer) : '',
            line && line.state === 'failed' ? lineText(t, line, this.inAzure) : '',
            ...steps.map((need) => t.settingsPages.needs[need.step].short),
            id === 'kindle' && !this.before.has(id) ? this.t.kindle : '',
        ].filter(Boolean).join(' · ');
    }

    private noteText(id: WantId): string {
        const { t, settings } = this.plugin;
        if (this.computerOnly(id)) return t.settingsPages.computerOnly;
        const also = wantAlso(settings, id);
        return also.length > 0 ? this.t.also.replace('{features}', also.map((other) => t.features[other].label).join(', ')) : '';
    }

    private changed(): void {
        this.confirm.empty();
        const { switches } = planWants(this.plugin.settings, this.before, this.ticked);
        this.button.setButtonText(switches ? this.t.reload : this.t.done);
    }

    private async save(): Promise<void> {
        if (this.busy) return;
        const { t, settings } = this.plugin;
        const plan = planWants(settings, this.before, this.ticked);
        const key = [...this.ticked].sort().join();
        if (plan.alsoOff.length > 0 && this.readFor !== key) {
            this.readFor = key;
            this.confirm.empty();
            this.confirm.createEl('p', { text: this.t.alsoOff.replace('{features}', plan.alsoOff.map((id) => t.features[id].label).join(', ')), cls: 'mod-warning' });
            this.button.setButtonText(this.t.reload);
            return;
        }
        this.busy = true;
        this.button.setDisabled(true);
        const saved = await saveWants(this.plugin, this.before, this.ticked);
        this.busy = false;
        if (!saved.ok) {
            this.button.setDisabled(false);
            this.confirm.empty();
            this.confirm.createEl('p', { text: formatGuidance(describeError(t, saved.error)), cls: 'mod-warning' });
            return;
        }
        this.close();
        if (saved.value === 'same') return;
        if (saved.value === 'saved') { new Notice(t.yourAi.saved); return; }
        const failed = formatGuidance(describeError(t, 'features-reload-failed'));
        const { plugin } = this;
        // After the reload the person sees what the new ticks still need; not when they closed the settings meanwhile.
        const reload = reloadSelf(this.app, plugin.manifest.id, failed, undefined, settingsPageReopener(plugin) ?? (() => openSettingsPage(plugin, null)));
        if (!reload.ok) new Notice(formatGuidance(describeError(t, 'features-reload-unsupported')), 8000);
    }
}
