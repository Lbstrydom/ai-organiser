/**
 * "Set up: {name}": every step from "not there yet" to "ready" for one thing of "More you can do", with one button on the first step that is
 * still open. The steps are worked out from the settings each time (`setUpSteps.ts`). No other window reports back: this list stays under the
 * window that a step opens and looks again when that one is gone, so a step whose window was cancelled is simply still open.
 */
import { ButtonComponent, Component, Modal, Notice, Setting, type App } from 'obsidian';
import { openAgentIndexSetup } from '../../commands/agentIndexCommands';
import { openCloudInventorySetup } from '../../commands/cloudInventoryCommands';
import { openInboxSweepSetup, openTasksSetup } from '../../commands/inboxSweepCommands';
import { openUpkeepSetup } from '../../commands/upkeepCommands';
import { ACTION_BY_ID, actionName, type ActionDef } from '../../core/actionRegistry';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import type AIOrganiserPlugin from '../../main';
import { readAiFacts } from '../../services/aiJobFacts';
import { isFeatureEnabled } from '../../services/featureService';
import { applyNoteFilingSetting } from '../../services/filing/filingLive';
import type { AiFacts, AiJobId } from '../../services/aiJobs';
import { lineOf } from '../../services/aiLines';
import { GUIDE_ITEMS, type GuideItem, type GuideItemId } from '../../services/guide/featureGuide';
import { foldersOf } from '../../services/guide/guideNote';
import { decides, FIRST_ACTION, OWN_WINDOW_GOES_ON, setUpSteps, type AiTested, type SetUpList, type SetUpStep } from '../../services/guide/setUpSteps';
import { offloadablePairs } from '../../services/offload/offloadPlan';
import { logger } from '../../utils/logger';
import { openSettingsAiJob, openSettingsSection } from '../../utils/noticeUtils';
import { lineText } from '../settings/aiResults';
import { saveSetting, saveSettingsOf } from '../settings/saveSetting';
import { openCaptureInboxSetup } from './CaptureInboxSetupModal';
import { FeatureActivationModal, reloadWithFeature } from './FeatureActivationModal';
import { PlaudSetupModal } from './PlaudSetupModal';

/** The set-up of each thing that has one: a window of its own, or its part of the settings. */
const SET_UP: Readonly<Partial<Record<GuideItemId, (plugin: AIOrganiserPlugin) => void>>> = {
    'inbox-sweep': openInboxSweepSetup,
    'capture-inbox': openCaptureInboxSetup,
    'note-filing': (plugin) => (isFeatureEnabled(plugin.settings, 'inbox-sweep') ? openInboxSweepSetup : openCaptureInboxSetup)(plugin),
    'google-tasks-export': openTasksSetup,
    'cloud-inventory': openCloudInventorySetup,
    'vault-upkeep': openUpkeepSetup,
    'agent-index': openAgentIndexSetup,
    newsletter: (plugin) => openSettingsSection(plugin, 'sub-newsletter'),
    'ai-workspaces': (plugin) => openSettingsSection(plugin, 'sub-ai-workspaces'),
    'claude-import': (plugin) => openSettingsSection(plugin, 'sub-claude-import'),
};
/** For the test that holds it against the guide. */
export const hasSetUp = (id: GuideItemId): boolean => SET_UP[id] !== undefined;

/** It works on the thing that is open, so it does nothing without one. */
const needsANote = (def: ActionDef | undefined): boolean => def?.menu !== undefined && def.menu !== 'search-only' && def.menu.scope === 'item';
/** Obsidian's own command for a new note. */
const NEW_NOTE = 'file-explorer:new-file';
/** These bring their text from elsewhere, so an empty note is a good place for them. */
const IN_A_NEW_NOTE: ReadonlySet<GuideItemId> = new Set<GuideItemId>(['youtube', 'pdf', 'summarize']);

/** A test runs a few seconds, and its answer can come when this list is on top again. */
const TEST_AGAIN_MS = 1000;

export class SetUpStepsModal extends Modal {
    private readonly cleanups: (() => void)[] = [];
    /** The latest look at the settings; an older one that is still waiting for keys draws nothing. */
    private look: symbol | null = null;
    private shown = '';
    private busy = false;
    private isOpen = false;
    private later: number | null = null;

    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly id: GuideItemId, private readonly run: (actionId: string) => void) {
        super(app);
    }

    onOpen(): void {
        this.isOpen = true;
        this.contentEl.addClass('ai-organiser-set-up-steps');
        // A reload ends the plugin this list belongs to; it opens again by itself afterwards
        const life = new Component();
        life.register(() => { if (this.look) this.close(); });
        this.plugin.addChild(life);
        this.cleanups.push(() => this.plugin.removeChild(life));
        const around = this.containerEl.parentElement;
        const view = this.contentEl.ownerDocument.defaultView;
        if (around) {
            const gone = new MutationObserver((changes) => { if (changes.some((c) => c.removedNodes.length > 0)) void this.lookAgain(); });
            gone.observe(around, { childList: true });
            this.cleanups.push(() => gone.disconnect());
        }
        // The settings can have a window of their own
        const back = (): void => { void this.lookAgain(); };
        view?.addEventListener('focus', back);
        this.cleanups.push(() => view?.removeEventListener('focus', back));
        void this.lookAgain();
    }

    onClose(): void {
        this.isOpen = false;
        this.look = null;
        this.waitForTest(false);
        for (const cleanup of this.cleanups.splice(0)) cleanup();
        this.contentEl.empty();
    }

    private async lookAgain(): Promise<void> {
        // A step can still be saving when the list is closed
        if (!this.isOpen) return;
        try { await this.lookAtSettings(); } catch (e) {
            logger.error('Guide', `The steps of ${this.id} could not be shown`, e);
            this.shown = '';
            this.contentEl.empty();
            this.contentEl.createEl('p', { text: formatGuidance(describeError(this.plugin.t, 'set-up-step-failed')), attr: { role: 'status' } });
            this.main(new ButtonComponent(this.contentEl.createDiv({ cls: 'modal-button-container' })), this.plugin.t.guide.setUp.lookAgain, () => this.lookAgain());
        }
    }

    private async lookAtSettings(): Promise<void> {
        const look = this.look = Symbol('look');
        this.waitForTest(false);
        const read = await readAiFacts(this.plugin).catch(() => null);
        const facts = read?.ok ? read.value : null;
        const tested = facts && await this.testedOf(facts);
        if (this.look !== look) return;
        const list = setUpSteps(this.plugin.t, { settings: this.plugin.settings, facts, existingFolders: foldersOf(this.app.vault) }, this.id, tested);
        this.waitForTest(tested !== null && tested.state !== 'worked');
        // The same as before: the person keeps their place
        const now = JSON.stringify([list.steps, this.plugin.featureReloadPending, this.app.workspace.getActiveFile() !== null, this.canMakeNote(), this.placeToGo()]);
        if (now === this.shown) return;
        this.shown = now;
        this.draw(list);
    }

    /** What "Your AI" knows of the jobs of this thing that somebody can do. */
    private async testedOf(facts: AiFacts): Promise<AiTested | null> {
        const { t, aiRetest } = this.plugin;
        const lines = await Promise.all(((GUIDE_ITEMS[this.id] as GuideItem).jobs ?? []).map((job) => lineOf(this.plugin, job, facts)));
        return decides(lines.flatMap((line): AiTested[] => {
            if (aiRetest.now?.waiting.has(line.job) && line.answer.now) return [{ job: line.job, state: 'testing', text: t.yourAi.checking }];
            const { state } = line;
            return state === 'worked' || state === 'failed' || state === 'no-answer' ? [{ job: line.job, state, text: lineText(t, line, !!facts.azure) }] : [];
        }));
    }

    private waitForTest(on: boolean): void {
        if (this.later !== null) window.clearTimeout(this.later);
        this.later = on ? window.setTimeout(() => { void this.lookAgain(); }, TEST_AGAIN_MS) : null;
    }

    private draw({ entry, steps, ready }: SetUpList): void {
        const { contentEl, plugin } = this;
        const s = plugin.t.guide.setUp;
        this.setTitle(s.title.replace('{name}', () => entry.name));
        contentEl.empty();
        contentEl.createEl('p', { text: entry.sentence });
        const list = contentEl.createDiv({ attr: { role: 'list' } });
        const next = steps.find((x) => !x.done);
        for (const step of steps) {
            const row = new Setting(list).setName(step.name).setDesc(step.text);
            row.settingEl.setAttribute('role', 'listitem');
            row.settingEl.addClass(step.done ? 'ai-organiser-job-row-ready' : 'ai-organiser-job-row-missing');
            // It answers by itself
            if (step.tested === 'testing') continue;
            if (step.tested === 'no-answer') row.addButton((b) => b.setButtonText(plugin.t.yourAi.test).onClick(() => openSettingsAiJob(plugin, step.job!)));
            if (step === next) row.addButton((b) => this.main(b, step.kind === 'look-up' ? s.lookAgain : step.kind === 'switch-on' || step.kind === 'first' ? s.turnOn : s.setUp, () => this.openStep(step)));
        }
        const waitsForReload = ready && plugin.featureReloadPending;
        const status = contentEl.createEl('p', { attr: { role: 'status' } });
        const action = FIRST_ACTION[this.id];
        const def = action ? ACTION_BY_ID.get(action) : undefined;
        const noNote = needsANote(def) && !this.app.workspace.getActiveFile();
        const opensNew = noNote && IN_A_NEW_NOTE.has(this.id) && this.canMakeNote();
        const end = this.placeToGo();
        if (ready) {
            const untested = steps.some((x) => x.tested === 'no-answer');
            const text = waitsForReload ? s.reloadFirst : end?.text ?? (OWN_WINDOW_GOES_ON.has(this.id) ? s.goesOn : untested ? s.untested : s.ready).replace('{name}', () => entry.name);
            status.setText(noNote && !opensNew && !waitsForReload ? `${text} ${s.openNote.replace('{action}', () => actionName(plugin.t, action!))}` : text);
        }

        const buttons = contentEl.createDiv({ cls: 'modal-button-container' });
        new ButtonComponent(buttons).setButtonText(s.close).onClick(() => this.close());
        if (!ready) return;
        if (waitsForReload) { this.main(new ButtonComponent(buttons), s.reload, () => this.reload()); return; }
        if (end) this.main(new ButtonComponent(buttons), end.button, () => { this.close(); end.go(); });
        else if (this.id === 'plaud-import') this.main(new ButtonComponent(buttons), plugin.t.meetingPipeline.setupTitle, () => { this.close(); new PlaudSetupModal(this.app, plugin).open(); });
        else if (action && opensNew) this.main(new ButtonComponent(buttons), s.inNewNote.replace('{action}', () => actionName(plugin.t, action)), () => { this.close(); this.runInNewNote(action); });
        else if (action && !noNote) this.main(new ButtonComponent(buttons), actionName(plugin.t, action), () => { this.close(); this.run(action); });
    }

    /** Two things have no action of their own: where they are done. */
    private placeToGo(): { text: string; button: string; go: () => void } | null {
        const { plugin } = this;
        const { guide: { setUp: s }, offload } = plugin.t;
        if (this.id === 'folder-holds') return { text: s.endHolds, button: s.openSettings, go: () => openSettingsSection(plugin, 'sub-protected-folders') };
        if (this.id !== 'cloud-offload') return null;
        // The field for the folder on this computer is there only for a Drive folder that is connected
        if (plugin.settings.cloudInventoryPairs.length === 0) {
            return { text: s.endOffloadDrive.replace('{name}', () => plugin.t.features['cloud-inventory'].label), button: s.setUp, go: () => plugin.openSetUp('cloud-inventory') };
        }
        if (offloadablePairs(plugin.settings.cloudInventoryPairs).length === 0) {
            return { text: s.endOffloadFolder.replace('{field}', () => offload.localFolderName), button: s.openSettings, go: () => openSettingsSection(plugin, 'sub-cloud-inventory') };
        }
        const files = actionName(plugin.t, 'find-embeds');
        return {
            text: s.endOffload.replace('{list}', () => files).replace('{button}', () => offload.offloadAction), button: files,
            go: () => (isFeatureEnabled(plugin.settings, 'embed-scan') ? this.run('find-embeds') : plugin.openSetUp('embed-scan')),
        };
    }

    private get obsidianCommands(): { commands?: Record<string, unknown>; executeCommandById(id: string): boolean } | undefined {
        return (this.app as App & { commands?: { commands?: Record<string, unknown>; executeCommandById(id: string): boolean } }).commands;
    }

    private canMakeNote(): boolean {
        return this.obsidianCommands?.commands?.[NEW_NOTE] !== undefined;
    }

    /** Obsidian makes and opens the note, where and with the name that the person has set; the action follows when it is open. */
    private runInNewNote(action: string): void {
        const { vault, workspace } = this.app;
        const made = new Set<unknown>();
        const stop = (): void => { vault.offref(created); workspace.offref(opened); window.clearTimeout(late); };
        const failed = (): void => { stop(); this.sayFailed(); };
        const created = vault.on('create', (file) => { made.add(file); });
        // Another note can open meanwhile, and a sync service can make files: only a note that is new and opens is written in
        const opened = workspace.on('file-open', (file) => {
            if (!file || !made.has(file)) return;
            stop();
            window.setTimeout(() => this.run(action), 0);
        });
        const late = window.setTimeout(failed, 5000);
        if (!this.obsidianCommands?.executeCommandById(NEW_NOTE)) failed();
    }

    private sayFailed(): void {
        new Notice(formatGuidance(describeError(this.plugin.t, 'set-up-step-failed')), 8000);
    }

    /** The one thing to do now, ready for Enter; not while another window lies over this one and has the focus. */
    private main(button: ButtonComponent, text: string, click: () => void | Promise<void>): void {
        button.setButtonText(text).setCta().onClick(() => {
            if (this.busy) return;
            this.busy = true;
            void Promise.resolve().then(click).catch((e: unknown) => {
                logger.error('Guide', `A step of ${this.id} could not be opened`, e);
                this.sayFailed();
            }).finally(() => { this.busy = false; });
        });
        window.setTimeout(() => { if (button.buttonEl.isConnected && !this.containerEl.nextElementSibling) button.buttonEl.focus(); }, 0);
    }

    private openStep(step: SetUpStep): void | Promise<void> {
        const { plugin, id } = this;
        switch (step.kind) {
            case 'look-up': this.shown = ''; return this.lookAgain();
            case 'first': this.turnOn('capture-inbox'); return;
            case 'switch-on': return this.switchOn();
            case 'ai': return step.tested ? openSettingsAiJob(plugin, step.job!) : this.openAi(step.job);
            case 'setup': {
                const open = SET_UP[id];
                if (!open) throw new Error(`No set-up for ${id}`);
                open(plugin);
            }
        }
    }

    private async openAi(job: AiJobId | undefined): Promise<void> {
        const { plugin } = this;
        // A new installation leaves videos and PDFs out; asking for one is wanting it, and a job left out shows no way to get it
        const wanted: readonly string[] = (GUIDE_ITEMS[this.id] as GuideItem).jobs ?? [];
        const out = plugin.settings.aiJobsLeftOut ?? [];
        const left = out.filter((other) => !wanted.includes(other));
        if (left.length < out.length && await saveSetting(plugin, 'aiJobsLeftOut', left) === 'failed') { new Notice(plugin.t.features.saveError, 6000); return; }
        if (job && job !== 'text') openSettingsAiJob(plugin, job);
        else plugin.openWelcome();
    }

    private turnOn(feature: Parameters<typeof isFeatureEnabled>[1]): void {
        new FeatureActivationModal(this.app, this.plugin, { feature }, { kind: 'guide', id: this.id }).open();
    }

    private async switchOn(): Promise<void> {
        const { plugin, id } = this;
        if (id === 'note-filing') {
            if (await saveSetting(plugin, 'noteFiling', true) === 'failed') { new Notice(plugin.t.features.saveError, 6000); return; }
            applyNoteFilingSetting(plugin);
            return this.lookAgain();
        }
        if (id === 'weekly-rhythm') return this.reload({ weeklyRhythm: true });
        // Pages leave the computer: that is agreed to in the settings, where it says which and to whom
        if (id === 'visual-search' && isFeatureEnabled(plugin.settings, 'semantic-search')) { openSettingsSection(plugin, 'sub-visual-search'); return; }
        this.turnOn(id === 'visual-search' ? 'semantic-search' : id === 'youtube' || id === 'pdf' ? 'summarize' : id);
    }

    /** Kept in one save with what is turned on, so that the list opens again after the reload. */
    private async reload(change: { weeklyRhythm?: true } = {}): Promise<void> {
        const { plugin, id } = this;
        const saved = await saveSettingsOf(plugin, 'guide-set-up', { ...change, pendingResume: { v: 1, kind: 'guide', id, createdAt: Date.now() } });
        if (saved !== 'saved') { new Notice(plugin.t.features.saveError, 6000); return; }
        this.close();
        reloadWithFeature(plugin);
    }
}
