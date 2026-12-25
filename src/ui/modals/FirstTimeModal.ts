/**
 * Set up the AI and make a first summary, in one window: which AI, its key (or the address from IT, or the program on this computer),
 * one check, one note. Opens once on a new install; later from Setup and tools, the settings, or Summarise without an AI.
 * What is typed here is stored only after it answered, or when the person keeps it anyway.
 */
import { App, ButtonComponent, DropdownComponent, Modal, Notice, Platform, Setting, TextComponent, TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { summarizeNote } from '../../commands/summarizeCommands';
import { actionName } from '../../core/actionRegistry';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { DEFAULT_SETTINGS } from '../../core/settings';
import type { AdapterType } from '../../services/adapters';
import { aiFailureText, type AiFailure } from '../../services/aiFailure';
import { adviseStart, doneHere, momentary } from '../../services/aiAdvice';
import { askOf } from '../../services/aiCheck';
import { companyName, mainAiName, type AiJobId } from '../../services/aiJobs';
import { checkMainProviderConfigured } from '../../services/apiKeyHelpers';
import { isAzureMode } from '../../services/azure/endpointResolver';
import { companyByShape, KEY_PAGES } from '../../services/keyCompany';
import {
    azureCandidates, checkMainAi, findLocal, keyCandidate, keyCompanies, ownServerCandidate, useMainAi, type CheckFailure, type MainAi,
} from '../../services/mainAi';
import { WANT_GROUPS, WANTS, type WantGroup, type WantId } from '../../services/wants';
import { logger } from '../../utils/logger';
import { extractHost, isLikelyLocalEndpoint } from '../../utils/smallHelpers';
import { listen, nameByHeading } from '../utils/domUtils';
import { openVaultFilePicker } from '../utils/filePickers';
import { isInsideOrEqual } from '../../core/protectedPaths';
import { drawResults } from '../settings/aiResults';
import { AzureConfigImportModal } from './AzureConfigImportModal';

const OLLAMA_PAGE = 'https://ollama.com/download';

export interface FirstTimeActions {
    jobs: () => void;
    browse: () => void;
    /** Called once when the window closes, however it closes; `wanted` are the ticks of "Help me choose". */
    seen: (summarised: boolean, wanted: ReadonlySet<WantId>) => void;
}

export class FirstTimeModal extends Modal {
    private readonly t: AIOrganiserPlugin['t']['welcome'];
    private cleanups: (() => void)[] = [];
    /** What runs now: a check, a search on this computer, or a summary. Only one at a time. */
    private running: AbortController | null = null;
    private body!: HTMLElement;
    private status!: HTMLElement;
    private buttons!: HTMLElement;
    /** What else the AI that was just stored does. */
    private results!: HTMLElement;
    private leaveTests: () => void = () => undefined;
    /** Drawn again when what the person typed changed, and after a check. */
    private idleButtons: () => void = () => undefined;
    private summarised = false;
    /** What was ticked in "Help me choose". Used for the advice; when this window closes, the list of ticks opens with them for a new install. */
    private readonly wanted = new Set<WantId>();

    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly actions: FirstTimeActions) {
        super(app);
        this.t = plugin.t.welcome;
    }

    onOpen(): void {
        this.contentEl.empty();
        this.contentEl.addClass('ai-organiser-first-time');
        this.body = this.contentEl.createDiv({ cls: 'ai-organiser-setup-body' });
        this.status = this.contentEl.createDiv({ cls: 'ai-organiser-first-time-status', attr: { role: 'status', 'aria-live': 'polite' } });
        this.results = this.contentEl.createDiv({ attr: { role: 'status', 'aria-live': 'polite' } });
        this.buttons = this.contentEl.createDiv({ cls: 'ai-organiser-setup-buttons' });
        this.leaveTests = this.plugin.aiRetest.open((run) => void drawResults(this.plugin, this.results, run), this.contentEl.ownerDocument);
        this.titleEl.setText(this.t.title);
        const run = this.begin();
        // When it cannot be read, the doors are still the right start.
        void Promise.all([checkMainProviderConfigured(this.plugin).catch(() => true), this.lastFailure()]).then(([missing, failure]) => {
            if (run.signal.aborted) return;
            if (missing) this.showDoors();
            else if (failure === 'key-refused') this.askAgain();
            else if (failure) this.showReady(this.failureText(failure), true, 'bad');
            else this.showReady(this.t.homeNow.replace('{company}', this.nameOf(this.currentCompany())), true);
        });
    }

    /** Why the AI of now does not work, when that was heard and waiting does not help. */
    private async lastFailure(): Promise<AiFailure | null> {
        try {
            const ask = await askOf(this.plugin, 'text');
            const failure = ask && (await this.plugin.aiHeard.of(ask.use))?.failure;
            return failure && !momentary(failure) ? failure : null;
        } catch {
            logger.warn('AI', 'What the main AI answered last could not be looked up'); // no error text: it could hold an address or a key
            return null;
        }
    }

    /** The key was refused: straight to where a key is entered, with the reason. */
    private askAgain(): void {
        const { cloudServiceType, azureAIEndpoint, azureOpenAIEndpoint } = this.plugin.settings;
        const company = this.currentCompany();
        if (company === 'own-server') this.showDoors();
        else if (isAzureMode(this.plugin.settings)) this.showAzure((cloudServiceType === 'azure-claude' ? azureAIEndpoint : azureOpenAIEndpoint) ?? '');
        else this.showKey();
        this.say(`${this.nameOf(company)}: ${this.failureText('key-refused')}`, 'bad');
    }

    onClose(): void {
        this.end();
        this.leaveTests();
        for (const cleanup of this.cleanups) cleanup();
        this.cleanups = [];
        this.contentEl.empty();
        this.actions.seen(this.summarised, this.wanted);
    }

    // ── Shared parts ─────────────────────────────────────────────────────────

    /** Start the one thing that runs; whatever ran before is stopped. */
    private begin(): AbortController {
        this.end();
        return (this.running = new AbortController());
    }

    private end(): void {
        this.running?.abort();
        this.running = null;
    }

    private view(title: string, draw: () => void): void {
        this.end();
        for (const cleanup of this.cleanups) cleanup();
        this.cleanups = [];
        this.idleButtons = () => undefined;
        this.titleEl.setText(title);
        this.body.empty();
        this.buttons.empty();
        this.say('');
        draw();
        window.setTimeout(() => this.contentEl.querySelector<HTMLElement>('input, select, button')?.focus(), 0);
    }

    private say(text: string, kind: '' | 'good' | 'bad' = ''): void {
        this.status.setText(kind === 'good' ? `✓ ${text}` : kind === 'bad' ? `✗ ${text}` : text);
        this.status.toggleClass('is-good', kind === 'good');
        this.status.toggleClass('is-bad', kind === 'bad');
    }

    private button(label: string, go: () => void, cta = false): ButtonComponent {
        const button = new ButtonComponent(this.buttons).setButtonText(label).onClick(go);
        return cta ? button.setCta() : button;
    }

    private door(name: string, desc: string, go: () => void, cta = false): void {
        const el = this.body.createEl('button', { cls: 'ai-organiser-first-time-door' });
        if (cta) el.addClass('mod-cta');
        el.createDiv({ text: name, cls: 'ai-organiser-first-time-door-name' });
        el.createDiv({ text: desc, cls: 'ai-organiser-first-time-door-desc' });
        this.cleanups.push(listen(el, 'click', go));
    }

    private currentCompany(): MainAi['company'] {
        return this.plugin.settings.serviceType === 'local' ? 'own-server' : this.plugin.settings.cloudServiceType;
    }

    private nameOf(company: MainAi['company']): string {
        return mainAiName(this.plugin.t, company);
    }

    private hasKeyStore(): boolean {
        return this.plugin.secretStorageService.isAvailable();
    }

    private failureText(failure: CheckFailure): string {
        return failure === 'stopped' ? this.t.stopped : aiFailureText(this.plugin.t, failure);
    }

    /** Check these ways in turn. Nothing typed later reaches this run: editing a field ends it. */
    private async check(candidates: readonly MainAi[], onFailure?: (failure: CheckFailure) => void): Promise<void> {
        const run = this.begin();
        this.buttons.empty();
        this.say(this.t.checking.replace('{company}', this.nameOf(candidates[0].company)));
        this.button(this.t.stop, () => { this.edited(); this.say(this.t.stopped); this.focusMain(); }).buttonEl.focus();
        const checked = await checkMainAi(this.app, this.plugin.settings, candidates, run.signal);
        if (run.signal.aborted) return;
        if (checked.ok) {
            await this.keep(checked.value, true);
            return;
        }
        this.running = null;
        const failure = checked.error as CheckFailure;
        this.say(this.failureText(failure), 'bad');
        this.buttons.empty();
        this.idleButtons();
        // A refused key never works; anything else can be right and only not reachable now.
        if (failure !== 'key-refused') this.button(this.t.keep, () => { void this.keep(candidates[0], false); });
        this.focusMain();
        onFailure?.(failure);
    }

    /** The button that had the focus is gone: go on from the main one that is there now. */
    private focusMain(): void {
        this.buttons.querySelector<HTMLElement>('button.mod-cta')?.focus();
    }

    /** What was typed or chosen changed: an answer to the old values means nothing any more. */
    private edited(): void {
        this.end();
        this.say('');
        this.buttons.empty();
        this.idleButtons();
    }

    private async keep(candidate: MainAi, answered: boolean): Promise<void> {
        this.buttons.empty();
        // Storing cannot be stopped halfway, so nothing can be changed until it is done.
        this.body.toggleAttribute('inert', true);
        const saved = await useMainAi(this.plugin, candidate);
        this.body.toggleAttribute('inert', false);
        if (!this.contentEl.isConnected) {
            if (!saved.ok) new Notice(formatGuidance(describeError(this.plugin.t, saved.error)), 12_000);
            return;
        }
        if (!saved.ok) {
            this.say(formatGuidance(describeError(this.plugin.t, saved.error)), 'bad');
            this.idleButtons();
            return;
        }
        const name = this.nameOf(candidate.company);
        if (answered) this.showReady(this.t.answered.replace('{company}', name), false, 'good');
        else this.showReady(this.t.keptAnyway, false, 'bad');
    }

    // ── Which AI ─────────────────────────────────────────────────────────────

    private showDoors(): void {
        this.results.empty();
        this.view(this.t.title, () => {
            this.body.createEl('p', { text: this.t.doorsIntro });
            this.door(this.t.doorKey, this.t.doorKeyDesc, () => this.showKey());
            this.door(this.t.doorAzure, this.t.doorAzureDesc, () => this.showAzure());
            // The program runs on the computer itself, so a phone cannot use it.
            if (!Platform.isMobile) this.door(this.t.doorLocal, this.t.doorLocalDesc, () => this.showLocal());
            const { door, doorDesc } = this.plugin.t.yourAi.help;
            this.door(door, doorDesc, () => this.showHelp());
        });
    }

    /** What somebody wants to do, before an AI is chosen. */
    private showHelp(): void {
        const { help } = this.plugin.t.yourAi;
        const { names, groups } = this.plugin.t.settingsPages.wants;
        this.view(help.door, () => {
            this.body.createEl('p', { text: help.ticks });
            for (const group of Object.keys(WANT_GROUPS) as WantGroup[]) {
                const list = this.body.createDiv({ attr: { role: 'group' } });
                nameByHeading(list, list.createEl('h3', { text: groups[group] }));
                for (const id of WANT_GROUPS[group]) {
                    const label = list.createEl('label', { cls: 'ai-organiser-first-time-tick' });
                    const box = label.createEl('input', { type: 'checkbox' });
                    box.checked = this.wanted.has(id);
                    label.createSpan({ text: names[id] });
                    this.cleanups.push(listen(box, 'change', () => { if (box.checked) this.wanted.add(id); else this.wanted.delete(id); }));
                }
            }
            this.button(this.t.back, () => this.showDoors());
            this.button(help.next, () => this.showFits(), true);
        });
    }

    private showFits(): void {
        const ticked = [...this.wanted].flatMap((id) => WANTS[id].job ?? []);
        const { help } = this.plugin.t.yourAi;
        const { names } = this.plugin.t.aiJobs;
        const list = (jobs: readonly AiJobId[]): string => jobs.map((job) => names[job]).join(', ');
        const start = adviseStart(ticked);
        this.view(help.title, () => {
            const company = companyName(start.company, true);
            this.door((start.later.length > 0 ? help.firstKey : help.oneKey).replace('{company}', company), [
                help.does.replace('{jobs}', list(start.does)),
                ...start.later.map((later) => help.later.replace('{jobs}', list(later.jobs)).replace('{company}', companyName(later.company, true))),
                help.goes.replace('{company}', company),
            ].join(' '), () => this.showKey(start.company), true);
            if (!Platform.isMobile) {
                const here = doneHere(ticked);
                const rest = ticked.filter((job) => !here.includes(job));
                this.door(help.here, [
                    help.does.replace('{jobs}', list(here)), ...(rest.length > 0 ? [help.waits.replace('{jobs}', list(rest))] : []), help.stays,
                ].join(' '), () => this.showLocal());
            }
            this.button(this.t.back, () => this.showHelp());
            this.button(this.t.doorKey, () => this.showKey());
        });
    }

    /** `first` is the company that was advised: its page is shown at once. Any other key is as good. */
    private showKey(first?: AdapterType): void {
        this.view(this.t.doorKey, () => {
            const companies = keyCompanies();
            let key = '';
            let company: AdapterType | '' = '';
            const start = (): void => { if (company) void this.check([keyCandidate(this.plugin.settings, this.hasKeyStore(), company, key)]); };

            const list = new Setting(this.body).setName(this.t.companyName);
            // Read before the list below exists; it is only shown when the key itself does not say whose it is.
            const read = (value: string, pasted: boolean): void => {
                key = value.trim();
                const shape = companyByShape(key);
                const known = companies.find((c) => c === shape);
                company = known ?? (shape ? '' : dropdown.getValue() as AdapterType | '');
                list.settingEl.toggleClass('ai-organiser-hidden', !key || shape !== null);
                this.edited();
                if (shape && !known) this.say(this.t.notForText.replace('{company}', companyName(shape)), 'bad');
                else if (pasted && known) start();
            };
            const field = this.keyField(this.t.keyName, this.hasKeyStore() ? this.t.keyDesc : this.t.keyDescPlain, this.t.keyPlaceholder, read);
            this.body.insertBefore(field, list.settingEl);
            let dropdown!: DropdownComponent;
            list.addDropdown((d) => {
                dropdown = d;
                d.addOption('', this.t.companyChoose);
                for (const c of companies) d.addOption(c, companyName(c, true));
                d.onChange((value) => { company = value as AdapterType | ''; this.edited(); });
                d.selectEl.setAttribute('aria-label', this.t.companyName);
            });
            list.settingEl.addClass('ai-organiser-hidden');

            const fold = this.body.createEl('details', { cls: 'ai-organiser-first-time-fold' });
            fold.open = first !== undefined;
            fold.createEl('summary', { text: this.t.noKey });
            fold.createEl('p', { text: this.t.noKeySteps });
            for (const [c, page] of KEY_PAGES) {
                if (first && c !== first) continue;
                const open = fold.createEl('button', { text: this.t.openPage.replace('{company}', companyName(c, true)) });
                this.cleanups.push(listen(open, 'click', () => window.open(page, '_blank')));
            }

            this.idleButtons = () => {
                this.button(this.t.back, () => (first ? this.showFits() : this.showDoors()));
                this.button(this.t.check, start, true).setDisabled(!key || !company);
            };
            this.idleButtons();
        });
    }

    /** A field for a key. `read` hears every change, and whether it came by pasting. */
    private keyField(name: string, desc: string, placeholder: string, read: (value: string, pasted: boolean) => void): HTMLElement {
        let pasting = false;
        const setting = new Setting(this.body).setName(name).setDesc(desc);
        setting.addText((text) => {
            text.setPlaceholder(placeholder);
            Object.assign(text.inputEl, { type: 'password', autocomplete: 'off' });
            text.inputEl.setAttribute('aria-label', name);
            this.cleanups.push(listen(text.inputEl, 'paste', () => { pasting = true; }));
            this.cleanups.push(listen(text.inputEl, 'input', () => { const pasted = pasting; pasting = false; read(text.getValue(), pasted); }));
        });
        return setting.settingEl;
    }

    /** `was` is the address of now, when only its key is wrong. */
    private showAzure(was = ''): void {
        this.view(this.t.doorAzure, () => {
            const typed: { address: string; key: string; name: string; setup?: Record<string, unknown> } = { address: was, key: '', name: '' };
            const start = (): void => {
                const candidates = azureCandidates(this.plugin.settings, this.hasKeyStore(), typed);
                if (!candidates.ok) this.say(formatGuidance(describeError(this.plugin.t, candidates.error)), 'bad');
                else void this.check(candidates.value, (failure) => {
                    if (failure !== 'model-unknown') return;
                    this.say(this.t.modelUnknown, 'bad');
                    model.setting.settingEl.removeClass('ai-organiser-hidden');
                    model.text.inputEl.focus();
                });
            };
            const line = (name: string, desc: string, placeholder: string, set: (value: string) => void): { setting: Setting; text: TextComponent } => {
                let text!: TextComponent;
                const setting = new Setting(this.body).setName(name).setDesc(desc).addText((input) => {
                    text = input.setPlaceholder(placeholder).onChange((value) => { set(value.trim()); this.edited(); });
                    input.inputEl.setAttribute('aria-label', name);
                });
                return { setting, text };
            };
            const address = line(this.t.addressName, this.t.addressDesc, this.t.addressPlaceholder, (value) => {
                typed.address = value;
                if (!typed.setup) return;
                // The key goes only where this field says: the addresses of the set-up text no longer count, its names do.
                typed.setup = { ...typed.setup, azureAIEndpoint: '', azureOpenAIEndpoint: '' };
                address.setting.setDesc(this.t.addressDesc);
            });
            address.text.setValue(was);
            this.keyField(this.t.azureKeyName, this.hasKeyStore() ? '' : this.t.keyDescPlain, this.t.azureKeyPlaceholder, (value) => {
                typed.key = value.trim();
                this.edited();
            });
            const model = line(this.t.modelName, this.t.modelDesc, '', (value) => { typed.name = value; });
            model.setting.settingEl.addClass('ai-organiser-hidden');

            this.idleButtons = () => {
                this.button(this.t.back, () => this.showDoors());
                this.button(this.t.pasteSetup, () => this.readSetupText((setup, where) => {
                    typed.setup = setup;
                    address.text.setValue(typed.address = where);
                    const second = setup.azureOpenAIEndpoint;
                    const also = typeof second === 'string' && second.trim() && second !== where;
                    address.setting.setDesc(also ? this.t.addressAlso.replace('{address}', () => second) : this.t.addressDesc);
                    this.edited();
                    this.say(this.t.setupRead);
                }));
                this.button(this.t.check, start, true).setDisabled(!typed.address || !typed.key);
            };
            this.idleButtons();
        });
    }

    /** The text that another computer's settings export. Nothing is stored before the check. */
    private readSetupText(use: (setup: Record<string, unknown>, address: string) => void): void {
        const az = this.plugin.t.settings.llm.azure;
        new AzureConfigImportModal(this.app, az, (raw) => {
            let setup: unknown;
            try {
                setup = JSON.parse(raw);
            } catch {
                new Notice(az.importInvalidJson);
                return;
            }
            const fields = (typeof setup === 'object' && setup !== null ? setup : {}) as Record<string, unknown>;
            const address = [fields.azureAIEndpoint, fields.azureOpenAIEndpoint].find((a): a is string => typeof a === 'string' && a.trim() !== '');
            if (!address) new Notice(az.importNoFields);
            else use(fields, address);
        }).open();
    }

    private showLocal(): void {
        this.view(this.t.doorLocal, () => {
            const look = async (): Promise<void> => {
                const run = this.begin();
                this.body.empty();
                // Only the way back: what an earlier look found may be gone.
                this.idleButtons = () => { this.button(this.t.back, () => this.showDoors()); };
                this.buttons.empty();
                this.idleButtons();
                this.say(this.t.localLooking);
                const { localEndpoint, localModel } = this.plugin.settings;
                const found = await findLocal([localEndpoint, DEFAULT_SETTINGS.localEndpoint], run.signal);
                if (run.signal.aborted) return;
                this.running = null;
                const { models, endpoint } = found.ok ? found.value : { models: [], endpoint: '' };
                if (models.length === 0) {
                    this.say(found.ok ? this.t.localNoModel : formatGuidance(describeError(this.plugin.t, found.error)));
                    this.body.createEl('p', { text: this.t.doorLocalDesc });
                    if (!found.ok) this.button(this.t.openOllama, () => window.open(OLLAMA_PAGE, '_blank'));
                    this.button(this.t.getModel, () => {
                        void import('./LocalSetupWizardModal').then((m) => new m.LocalSetupWizardModal(this.app, this.plugin).open());
                    });
                    this.button(this.t.lookAgain, () => void look(), true);
                    this.focusMain();
                    return;
                }
                let model = models.includes(localModel) ? localModel : models[0];
                const start = (): void => void this.check([ownServerCandidate(this.plugin.settings, endpoint, model)]);
                this.idleButtons = () => {
                    this.button(this.t.back, () => this.showDoors());
                    this.button(this.t.lookAgain, () => void look());
                    this.button(this.t.localUse, start, true);
                };
                new Setting(this.body).setName(this.t.localModel).addDropdown((d) => {
                    for (const name of models) d.addOption(name, name);
                    d.setValue(model).onChange((value) => { model = value; this.edited(); });
                    d.selectEl.setAttribute('aria-label', this.t.localModel);
                });
                if (models.length === 1) start();
                else {
                    this.edited();
                    this.body.querySelector('select')?.focus();
                }
            };
            void look();
        });
    }

    // ── The first summary ────────────────────────────────────────────────────

    /** An AI is there: try it on a note. `home` adds the other ways in, for somebody who comes back. */
    private showReady(line: string, home: boolean, kind: '' | 'good' | 'bad' = ''): void {
        this.view(home ? this.t.homeTitle : this.t.title, () => {
            this.say(line, kind);
            const run = this.begin();
            void this.openNote().then((note) => {
                if (run.signal.aborted) return;
                this.running = null;
                this.drawReady(note, home);
            });
        });
    }

    private drawReady(note: TFile | null, home: boolean, written: TFile | null = null): void {
        this.body.empty();
        this.buttons.empty();
        const choose = (): void => openVaultFilePicker(this.app, {
            // What AI Organiser wrote for itself is not a note to try it on
            predicate: (file) => file.extension === 'md' && !isInsideOrEqual(file.path, this.plugin.settings.pluginFolder), placeholder: this.t.chooseNote, onChoose: (file) => { void this.summarise(file, home); },
        });
        if (note) this.door(this.t.summarise, `${this.t.summariseNote.replace('{note}', () => note.basename)} ${this.whereTo()}`, () => { void this.summarise(note, home); }, true);
        this.door(this.t.chooseNote, note ? this.t.chooseNoteDesc : `${this.t.chooseNoteDesc} ${this.whereTo()}`, choose, !note && !written);
        if (home) {
            this.button(this.t.useOther, () => this.showDoors());
            this.button(this.t.jobs, () => { this.close(); this.actions.jobs(); });
            this.button(this.t.browse, () => { this.close(); this.actions.browse(); });
        } else {
            this.button(this.t.close, () => this.close());
        }
        if (written) {
            this.button(this.t.openIt, () => {
                this.close();
                void this.app.workspace.getLeaf(false).openFile(written).catch((error: unknown) => logger.warn('FirstTime', 'The note did not open', error));
            }, true);
            this.focusMain();
        } else this.body.querySelector('button')?.focus();
    }

    /** The open note, when it has text. */
    private async openNote(): Promise<TFile | null> {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== 'md') return null;
        const text = await this.app.vault.cachedRead(file).catch(() => '');
        return text.replace(/^---\n[\s\S]*?\n---\n?/, '').trim() ? file : null;
    }

    private whereTo(): string {
        const company = this.currentCompany();
        if (company !== 'own-server') return this.t.goesTo.replace('{company}', this.nameOf(company));
        const { localEndpoint } = this.plugin.settings;
        return isLikelyLocalEndpoint(localEndpoint) ? this.t.staysHere : this.t.goesToHost.replace('{host}', extractHost(localEndpoint));
    }

    private async summarise(note: TFile, home: boolean): Promise<void> {
        if (!this.contentEl.isConnected) return;
        const run = this.begin();
        const again = (): void => {
            this.running = null;
            // The note can be deleted while it is summarised or its summary is read.
            const there = this.app.vault.getAbstractFileByPath(note.path) === note ? note : null;
            if (inserted) this.drawReady(null, home, there);
            else this.drawReady(there, home);
        };
        let inserted = false;
        this.body.empty();
        this.buttons.empty();
        this.say(this.t.summarising);
        this.button(this.t.stop, () => { this.end(); this.say(this.t.stopped); again(); }).buttonEl.focus();
        let failed = '';
        // A note that cannot be read is no empty note: the summary itself then says that it failed.
        const text = await this.app.vault.cachedRead(note).catch(() => null);
        if (run.signal.aborted) return;
        if (text?.trim() === '') failed = this.t.emptyNote;
        const action = failed ? undefined : await summarizeNote(this.plugin, note, {
            signal: run.signal, insertLabel: this.t.insert, onFailure: (reason) => { failed = reason; }, onInserted: () => { inserted = true; },
        }).catch((error: unknown) => {
            logger.error('FirstTime', 'The summary failed', error);
            failed = formatGuidance(describeError(this.plugin.t, 'unknown'));
            return undefined;
        });
        if (run.signal.aborted) return;
        again();
        if (!action) {
            this.say(failed, failed ? 'bad' : '');
            return;
        }
        this.summarised = true;
        const next = (Platform.isMobile ? this.t.nextTimePhone : this.t.nextTime).replace('{action}', actionName(this.plugin.t, 'smart-summarize'));
        this.say(inserted ? `${this.t.inserted.replace('{note}', () => note.basename)} ${next}` : next, inserted ? 'good' : '');
    }
}
