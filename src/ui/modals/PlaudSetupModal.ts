/**
 * Guided Plaud setup: Node.js, the Plaud tool, sign-in and a test, each a live status row with Check again. Install and sign-in run only
 * from their own button; nothing here runs on open except the read-only checks. Built from the setup kit's pieces: the board model
 * (`plaudSetupBoard`), the shared guidance wording and the `ai-organiser-setup-*` styles.
 */
import { App, Modal, Platform } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidanceInSetup } from '../../core/friendlyErrors';
import { PLAUD_CLI_CHECKED_VERSION, type SetupRow } from '../../services/plaudImport/plaudSetup';
import { boardComplete, deriveBoard, type BoardInput, type StepId } from '../../services/plaudImport/plaudSetupBoard';
import { logger } from '../../utils/logger';

const NODE_URL = 'https://nodejs.org/';

export class PlaudSetupModal extends Modal {
    private input: BoardInput = { node: null, cli: null, signin: null, test: null };
    private busy: StepId | 'install' | 'login' | null = null;
    private installOutput = '';
    private latestTitle = '';
    private closed = false;
    private abort: AbortController | null = null;

    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly onDone: () => void = () => undefined) {
        super(app);
    }

    onOpen(): void {
        this.contentEl.addClass('ai-organiser-plaud-setup');
        this.setTitle(this.plugin.t.meetingPipeline.setupTitle);
        void this.checkAll();
    }

    onClose(): void {
        this.closed = true;
        this.abort?.abort();
        this.contentEl.empty();
        this.onDone();
    }

    private get setup(): NonNullable<AIOrganiserPlugin['plaudImport']>['setup'] | null {
        return this.plugin.plaudImport?.setup ?? null;
    }

    /** The read-only checks, in order. A later step is only asked once the one before it passes. */
    private async checkAll(): Promise<void> {
        const setup = this.setup;
        if (!setup || Platform.isMobile) { this.draw(); return; }
        this.draw();
        this.input = { node: null, cli: null, signin: null, test: null };
        this.input.node = await this.guard(() => setup.node());
        this.draw();
        if (this.input.node?.state !== 'ok') return;
        this.input.cli = setup.cli();
        this.draw();
        if (this.input.cli.state === 'missing') return;
        this.input.signin = await this.guard(() => setup.signedIn());
        this.draw();
        if (this.input.signin?.state !== 'ok') return;
        await this.runTest();
    }

    private async guard(fn: () => Promise<SetupRow>): Promise<SetupRow> {
        try {
            return await fn();
        } catch (e) {
            logger.warn('PlaudImport', 'A setup check failed unexpectedly', e);
            return { state: 'failed', value: '', code: 'plaud-cli-failed' };
        }
    }

    private async runTest(): Promise<void> {
        const setup = this.setup;
        if (!setup || this.closed) return;
        this.busy = 'test';
        this.draw();
        const r = await setup.latest();
        this.busy = null;
        if (this.closed) return;
        if (r.ok) {
            this.latestTitle = r.value;
            this.input.test = { state: 'ok', value: '', code: null };
            // The connection works: the scheduled check may start (saved once).
            this.plugin.plaudImport?.markVerified();
        } else {
            this.input.test = { state: 'failed', value: '', code: r.error };
        }
        this.draw();
    }

    private async install(): Promise<void> {
        const setup = this.setup;
        if (!setup || this.busy) return;
        this.busy = 'install';
        this.installOutput = '';
        this.abort = new AbortController();
        this.draw();
        const out = await setup.install(this.abort.signal);
        this.busy = null;
        if (this.closed) return;
        this.installOutput = out.output;
        this.input.cli = out.result.ok ? setup.cli() : { state: 'failed', value: '', code: out.result.error };
        this.draw();
        if (out.result.ok) await this.afterInstall();
    }

    private async afterInstall(): Promise<void> {
        const setup = this.setup;
        if (!setup || this.closed) return;
        this.input.signin = await this.guard(() => setup.signedIn());
        this.draw();
        if (this.input.signin.state === 'ok') await this.runTest();
    }

    private async login(): Promise<void> {
        const setup = this.setup;
        if (!setup || this.busy) return;
        this.busy = 'login';
        this.abort = new AbortController();
        this.draw();
        const r = await setup.login(this.abort.signal);
        this.busy = null;
        if (this.closed) return;
        this.input.signin = r.ok ? await this.guard(() => setup.signedIn()) : { state: 'failed', value: '', code: r.error };
        this.draw();
        if (this.input.signin.state === 'ok') await this.runTest();
    }

    private line(row: SetupRow | null, id: StepId): string {
        const t = this.plugin.t.meetingPipeline;
        if (this.busy === id || (id === 'cli' && this.busy === 'install') || (id === 'signin' && this.busy === 'login')) return t.setupRunning;
        if (row === null) return t.setupNotChecked;
        if (row.state === 'ok' || row.state === 'warn') {
            const text = id === 'node' ? t.setupOkNode.replace('{version}', row.value)
                : id === 'cli' ? (row.value ? t.setupOkCli.replace('{version}', row.value) : t.setupOkCliNoVersion)
                : id === 'signin' ? t.setupOkSignIn
                : this.latestTitle ? t.setupOkTest.replace('{title}', this.latestTitle) : t.setupOkTestNone;
            return row.state === 'warn' && row.code ? `${text} ${t.setupCliOldWarn.replace('{checked}', PLAUD_CLI_CHECKED_VERSION)}`.replace(/ $/, '') : text;
        }
        return row.code ? formatGuidanceInSetup(describeError(this.plugin.t, row.code)) : '';
    }

    private draw(): void {
        if (this.closed) return;
        const t = this.plugin.t.meetingPipeline;
        const el = this.contentEl;
        el.empty();
        el.createEl('p', { cls: 'setting-item-description', text: t.setupIntro });
        if (Platform.isMobile || !this.setup) {
            el.createEl('p', { cls: 'ai-organiser-plaud-error', text: this.plugin.t.guidance['plaud-desktop-only'].message });
            return;
        }
        const names: Record<StepId, string> = { node: t.setupStepNode, cli: t.setupStepCli, signin: t.setupStepSignIn, test: t.setupStepTest };
        for (const step of deriveBoard(this.input)) {
            const box = el.createDiv({ cls: 'ai-organiser-setup-body ai-organiser-plaud-setup-step' });
            box.createEl('h4', { text: names[step.id] });
            const failed = step.row !== null && (step.row.state === 'missing' || step.row.state === 'failed');
            box.createEl('p', { cls: failed ? 'ai-organiser-plaud-error' : 'setting-item-description', text: step.reachable || step.row ? this.line(step.row, step.id) : t.setupWaitingOn });
            const row = box.createDiv({ cls: 'ai-organiser-plaud-actions' });
            const again = row.createEl('button', { text: t.setupCheckAgain, attr: { 'aria-label': `${t.setupCheckAgain}: ${names[step.id]}` } });
            again.disabled = this.busy !== null;
            again.addEventListener('click', () => { void this.checkAll(); });
            if (step.action === 'get-node') row.createEl('a', { text: t.setupNodeLink, href: NODE_URL, cls: 'external-link' });
            if (step.action === 'install') {
                const b = row.createEl('button', { text: t.setupInstall, cls: 'mod-cta' });
                b.disabled = this.busy !== null;
                b.addEventListener('click', () => { void this.install(); });
                row.createEl('span', { cls: 'setting-item-description', text: t.setupInstallNote });
            }
            if (step.action === 'login') {
                const b = row.createEl('button', { text: t.setupSignIn, cls: 'mod-cta' });
                b.disabled = this.busy !== null;
                b.addEventListener('click', () => { void this.login(); });
                row.createEl('span', { cls: 'setting-item-description', text: t.setupSignInNote });
            }
            if (step.id === 'cli' && this.installOutput) {
                box.createEl('p', { cls: 'setting-item-description', text: t.setupInstallOutput });
                box.createEl('pre', { cls: 'ai-organiser-plaud-setup-output', text: this.installOutput });
            }
        }
        if (boardComplete(this.input)) el.createEl('p', { cls: 'setting-item-description', text: t.setupDone });
    }
}
