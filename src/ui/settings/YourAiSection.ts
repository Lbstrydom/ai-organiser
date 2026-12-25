/**
 * "Your AI": for every job of a feature that is on, whether this person's AI can do it, what is proven, and what to do when it cannot.
 * Draws only. What does a job is in `aiJobs.ts`, what was heard in `aiHeard.ts`, the ways on in `aiAdvice.ts`; asking is `aiCheck.ts` and
 * storing `aiChoice.ts`. Nothing is asked without a click.
 */
import { ButtonComponent, Notice, Setting } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { partsForIt, stateOf, waysOn, type JobLine, type WayOn } from '../../services/aiAdvice';
import { askOf, checkJobs, type JobAsk } from '../../services/aiCheck';
import { applyWay, prepareWay, proposeAddress, proposeAzure, type Proposal } from '../../services/aiChoice';
import { aiFailureText } from '../../services/aiFailure';
import { readAiFacts } from '../../services/aiJobFacts';
import { AI_JOBS, answerJob, companyName, JOB_FEATURES, jobNeedText, mainAiName, waysFor, type AiFacts, type AiJobId, type AiWay } from '../../services/aiJobs';
import { isFeatureEnabled } from '../../services/featureService';
import { KEY_PAGES } from '../../services/keyCompany';
import { logger } from '../../utils/logger';
import { isLikelyLocalEndpoint } from '../../utils/smallHelpers';
import type { AIOrganiserSettingTab } from './AIOrganiserSettingTab';
import { BaseSettingSection } from './BaseSettingSection';

/** What must survive a redraw of the whole page. */
export interface YourAiMemory {
    /** The one thing that runs: a check, or the asking of a new key. */
    run: AbortController | null;
    openJob: AiJobId | null;
    /** Where the focus goes after a redraw. */
    focus: AiJobId | null;
    /** To be asked after a redraw, because it was just given back to Azure. */
    ask: AiJobId[];
    /** The latest look at the settings. An older one that is still waiting for keys draws nothing and takes no question. */
    look: symbol | null;
    found: Map<AiJobId, Proposal>;
}

export const newYourAiMemory = (): YourAiMemory => ({ run: null, openJob: null, focus: null, ask: [], look: null, found: new Map() });

interface Line extends JobLine {
    ask: JobAsk | null;
}

const SIGN = { worked: '✓', failed: '✗', untested: '?', missing: '✗', impossible: '✗', 'left-out': '–' } as const;
const SOUND: ReadonlySet<AiJobId> = new Set<AiJobId>(['recordings', 'speakers', 'read-aloud', 'podcast']);

export class YourAiSection extends BaseSettingSection {
    private readonly t: AIOrganiserPlugin['t']['yourAi'];
    private facts: AiFacts | null = null;
    private lines: Line[] = [];
    private rows = new Map<AiJobId, HTMLElement>();
    private readonly asking = new Set<AiJobId>();
    /** Gives back the fields of the way that is being asked. */
    private release: (() => void) | null = null;
    private head!: HTMLElement;
    private status!: HTMLElement;
    private list!: HTMLElement;

    constructor(plugin: AIOrganiserPlugin, containerEl: HTMLElement, settingTab: AIOrganiserSettingTab) {
        super(plugin, containerEl, settingTab);
        this.t = plugin.t.yourAi;
    }

    /** A key that was typed and not yet tried: a line that is drawn again keeps it. */
    private typed: { job: AiJobId; route: string; key: string } | null = null;

    private get memory(): YourAiMemory {
        return this.settingTab.yourAi;
    }

    display(): void {
        // A redraw means that settings changed: an answer to the old ones is kept for them, but not waited for.
        this.stop();
        this.containerEl.addClass('ai-organiser-your-ai');
        this.head = this.containerEl.createDiv();
        this.status = this.containerEl.createDiv({ cls: 'ai-organiser-first-time-status', attr: { role: 'status', 'aria-live': 'polite' } });
        this.list = this.containerEl.createDiv();
        this.list.createEl('p', { text: this.t.looking, cls: 'setting-item-description' });
        void this.load().then((shown) => {
            if (!shown) return undefined;
            const { ask } = this.memory;
            this.memory.ask = [];
            if (this.facts && ask.length > 0) return this.check(ask);
            return undefined;
        }).catch((error: unknown) => logger.error('Settings', 'Your AI could not be shown', error));
    }

    private stop(): void {
        this.memory.run?.abort();
        this.memory.run = null;
        this.release?.();
        this.release = null;
    }

    private begin(): AbortController {
        this.stop();
        // A check that was running ends here: its lines are as before.
        const waiting = this.lines.filter(({ job }) => this.asking.has(job));
        this.asking.clear();
        for (const line of waiting) this.drawLine(line);
        if (waiting.length > 0) { this.say(this.t.checkStopped); this.drawHead(); }
        return (this.memory.run = new AbortController());
    }

    private say(text: string, kind: '' | 'good' | 'bad' = ''): void {
        this.status.setText(text);
        this.status.toggleClass('is-good', kind === 'good');
        this.status.toggleClass('is-bad', kind === 'bad');
    }

    // ── Reading ──────────────────────────────────────────────────────────────

    /** False when a newer look took its place. */
    private async load(): Promise<boolean> {
        const look = this.memory.look = Symbol('look');
        const read = await readAiFacts(this.plugin);
        let facts: AiFacts | null = null;
        let lines: Line[] = [];
        if (read.ok) {
            const shown = AI_JOBS.filter((job) => JOB_FEATURES[job].length === 0 || JOB_FEATURES[job].some((id) => isFeatureEnabled(this.plugin.settings, id)));
            try {
                lines = await Promise.all(shown.map((job) => this.lineOf(job, read.value)));
                facts = read.value;
            } catch {
                logger.warn('Settings', 'What does the jobs could not be looked up'); // no error text: it could hold an address or a key
            }
        }
        if (this.memory.look !== look) return false;
        const writing = this.typed && this.list.querySelector<HTMLElement>('input:focus') ? this.typed.job : null;
        this.facts = facts;
        this.lines = lines;
        this.head.empty();
        this.list.empty();
        this.rows.clear();
        if (!facts) {
            // No line at all: calling a job missing because a key could not be read would be wrong.
            new Setting(this.head).setName(this.t.unreadable).addButton((b) => b.setButtonText(this.t.tryAgain).onClick(() => void this.load()));
            return true;
        }
        this.drawHead();
        for (const line of this.lines) this.drawLine(line);
        const { focus } = this.memory;
        this.memory.focus = null;
        const row = focus && this.rows.get(focus);
        if (row) (row.querySelector<HTMLElement>('button') ?? row).focus();
        else if (writing) this.rows.get(writing)?.querySelector<HTMLElement>('input.has-typed-key')?.focus();
        return true;
    }

    private async lineOf(job: AiJobId, facts: AiFacts): Promise<Line> {
        const answer = answerJob(job, facts);
        const ask = answer.now ? await askOf(this.plugin, job) : null;
        const result = ask ? await this.plugin.aiHeard.of(ask.use) : null;
        const leftOut = this.plugin.settings.aiJobsLeftOut?.includes(job) ?? false;
        return { job, answer, ask, result, state: stateOf(answer, result, leftOut), found: !answer.now && this.memory.found.has(job) };
    }

    // ── The top ──────────────────────────────────────────────────────────────

    private introText(facts: AiFacts): string {
        const { settings } = this.plugin;
        if (!facts.mainReady) return this.t.introNone;
        if (facts.ownServerIsMain && isLikelyLocalEndpoint(settings.localEndpoint)) return this.t.introHere;
        return this.t.intro.replace('{company}', mainAiName(this.plugin.t, facts.ownServerIsMain ? 'own-server' : facts.cloud));
    }

    private drawHead(): void {
        const { facts } = this;
        if (!facts) return;
        this.head.empty();
        const running = this.asking.size > 0;
        const row = new Setting(this.head).setName(this.introText(facts)).setDesc(this.t.checkDesc);
        const parts = partsForIt(this.lines, facts);
        if (parts.length > 0) {
            row.addButton((b) => b.setButtonText(this.t.requestButton.replace('{n}', String(parts.length))).onClick(() => this.showRequest()));
        }
        if (running) row.addButton((b) => b.setButtonText(this.t.stop).onClick(() => { this.stop(); this.say(this.t.checkStopped); void this.afterCheck(true); }));
        else if (this.lines.some((line) => line.ask?.ask)) {
            row.addButton((b) => {
                b.setButtonText(this.t.check).setCta().onClick(() => void this.check(this.lines.map((line) => line.job)));
                b.buttonEl.addClass('ai-organiser-your-ai-check');
            });
        }
        row.settingEl.addClass('ai-organiser-your-ai-head');
        this.head.createDiv({ cls: 'ai-organiser-your-ai-request' });
    }

    /** One text with all that is missing, open to be read and changed. No key, address or name is put into it. */
    private showRequest(): void {
        const { facts } = this;
        const place = this.head.querySelector<HTMLElement>('.ai-organiser-your-ai-request');
        if (!facts || !place) return;
        place.empty();
        const lines = partsForIt(this.lines, facts).map((part, i) => `${i + 1}. ${this.t.parts[part]}`).join('\n');
        place.createEl('p', { text: this.t.requestDesc, cls: 'setting-item-description', attr: { id: 'ai-organiser-your-ai-request' } });
        const text = place.createEl('textarea', { attr: { 'aria-labelledby': 'ai-organiser-your-ai-request', rows: '12' } });
        text.value = this.t.request.replace('{lines}', () => lines);
        new ButtonComponent(place.createDiv({ cls: 'ai-organiser-setup-buttons' })).setButtonText(this.t.requestCopy).setCta().onClick(async () => {
            try {
                await navigator.clipboard.writeText(text.value);
                this.say(this.t.requestCopied, 'good');
            } catch {
                this.say(this.t.requestNotCopied, 'bad');
                text.select();
            }
        });
        text.focus();
        place.scrollIntoView({ block: 'nearest' });
    }

    // ── A check ──────────────────────────────────────────────────────────────

    private async check(jobs: readonly AiJobId[]): Promise<void> {
        const run = this.begin();
        const asked = this.lines.filter((line) => jobs.includes(line.job) && line.ask?.ask);
        for (const { job } of asked) this.asking.add(job);
        this.memory.found.clear();
        this.say(this.t.checking);
        this.drawHead();
        for (const line of this.lines) this.drawLine(line);
        const checked = await checkJobs(this.plugin, jobs, run.signal, (job) => {
            if (run.signal.aborted) return;
            this.asking.delete(job);
            void this.refresh(job);
        });
        if (run.signal.aborted) return;
        this.memory.run = null;
        if (checked.ok) for (const found of checked.value.found) this.memory.found.set(found.job, proposeAddress(this.plugin, found));
        this.say(checked.ok ? this.t.checkDone : formatGuidance(describeError(this.plugin.t, checked.error)), checked.ok ? '' : 'bad');
        await this.afterCheck(false);
    }

    private async afterCheck(stopped: boolean): Promise<void> {
        this.asking.clear();
        await this.load();
        // The button that was pressed is gone.
        if (stopped) this.head.querySelector<HTMLElement>('.ai-organiser-your-ai-check')?.focus();
    }

    /** One answer came: only its own line changes. */
    private async refresh(job: AiJobId): Promise<void> {
        const { facts } = this;
        const at = this.lines.findIndex((line) => line.job === job);
        if (!facts || at < 0) return;
        // Cannot be read now: the line as it was, no longer as "being asked". The end of the check reads them all again.
        const line = await this.lineOf(job, facts).catch(() => this.lines[at]);
        if (facts !== this.facts) return;
        this.lines[at] = line;
        this.drawLine(line);
    }

    // ── A line ───────────────────────────────────────────────────────────────

    private stateText(line: Line): string {
        const { t } = this;
        const { state, result, answer } = line;
        const day = result ? new Date(result.at) : null;
        const today = day?.toDateString() === new Date().toDateString();
        const date = day?.toLocaleDateString() ?? '';
        switch (state) {
            case 'worked': return `${today ? t.workedToday : t.worked.replace('{date}', date)}. ${this.byText(answer.now)}`;
            case 'failed': return `${today ? t.failedToday : t.failed.replace('{date}', date)}. ${result?.failure ? aiFailureText(this.plugin.t, result.failure) : ''}`;
            case 'untested': return `${t.untested}. ${this.byText(answer.now)}${!line.ask?.ask || line.ask.kind === 'ping' ? ` ${t.onlyUse}` : ''}`;
            case 'missing': return `${t.missing}. ${jobNeedText(this.plugin.t, answer)}.`;
            case 'impossible': return `${t.impossible}. ${answer.azure ? t.impossibleAzure : ''}`;
            default: return `${t.leftOut}.`;
        }
    }

    private byText(now: AiWay | 'azure' | null): string {
        if (now === 'azure') return this.t.byAzure;
        if (!now) return '';
        if (now.takes === 'server' || now.takes === 'consent') return this.t.byHere;
        return (this.facts?.azure ? this.t.byChoice : this.t.by).replace('{company}', companyName(now.company, true));
    }

    private drawLine(line: Line): void {
        const { facts, t } = this;
        if (!facts) return;
        const { job, state } = line;
        const old = this.rows.get(job);
        const row = this.list.createDiv({ cls: 'ai-organiser-your-ai-job', attr: { tabindex: '-1' } });
        const asking = this.asking.has(job);
        const setting = new Setting(row).setName(this.plugin.t.aiJobs.names[job]);
        setting.nameEl.id = `ai-organiser-your-ai-${job}`;
        setting.descEl.createSpan({ text: asking ? '…' : SIGN[state], cls: 'ai-organiser-your-ai-sign', attr: { 'aria-hidden': 'true' } });
        setting.descEl.createSpan({ text: asking ? t.checking : this.stateText(line) });
        setting.settingEl.addClass(`is-${asking ? 'asking' : state}`);
        const ways = asking ? [] : waysOn(line, facts, this.lines);
        if (state === 'left-out' && !asking) {
            setting.addButton((b) => b.setButtonText(t.undo).onClick(() => void this.leaveOut(job, false)));
        } else if (ways.length > 0) {
            const open = this.memory.openJob === job;
            setting.addButton((b) => {
                b.setButtonText(state === 'worked' || state === 'untested' ? t.change : t.whatNow).onClick(() => this.toggle(job));
                b.buttonEl.setAttribute('aria-expanded', String(open));
            });
            if (open) this.drawWays(row, line, ways, facts);
        }
        old?.replaceWith(row);
        this.rows.set(job, row);
    }

    private toggle(job: AiJobId): void {
        const before = this.memory.openJob;
        // A key that is being asked belongs to the place that closes now.
        if (this.asking.size === 0) this.stop();
        this.memory.openJob = before === job ? null : job;
        this.typed = null;
        for (const line of this.lines) if (line.job === job || line.job === before) this.drawLine(line);
        this.rows.get(job)?.querySelector<HTMLElement>('button')?.focus();
    }

    private async leaveOut(job: AiJobId, out: boolean): Promise<void> {
        // A key that is being checked for this job must not be stored after this.
        if (this.asking.size === 0) this.stop();
        const { settings } = this.plugin;
        const before = settings.aiJobsLeftOut;
        settings.aiJobsLeftOut = [...(before ?? []).filter((other) => other !== job), ...(out ? [job] : [])];
        try {
            await this.plugin.saveSettings();
        } catch (error) {
            logger.error('Settings', 'A job could not be left out', error);
            settings.aiJobsLeftOut = before;
            this.say(formatGuidance(describeError(this.plugin.t, 'setting-not-saved')), 'bad');
            return;
        }
        this.memory.openJob = null;
        this.memory.focus = job;
        await this.load();
    }

    // ── What can I do? ───────────────────────────────────────────────────────

    private drawWays(row: HTMLElement, line: Line, ways: readonly WayOn[], facts: AiFacts): void {
        const { t } = this;
        const { job } = line;
        const place = row.createDiv({ cls: 'ai-organiser-your-ai-ways', attr: { role: 'group', 'aria-labelledby': `ai-organiser-your-ai-${job}` } });
        if (facts.azure && facts.strictSound && SOUND.has(job) && !line.answer.now) place.createEl('p', { text: t.strictSound, cls: 'setting-item-description' });
        let more: HTMLElement | null = null;
        let keys = 0;
        for (const way of ways) {
            if (way.kind === 'key') {
                // One company to begin with; the others are there, but do not stand in the way.
                if (++keys === 2) {
                    more = place.createEl('details', { cls: 'ai-organiser-first-time-fold' });
                    more.createEl('summary', { text: t.others });
                }
                this.drawKeyWay(more ?? place, line, way.way, facts);
            } else this.drawWay(place, line, way, facts);
        }
    }

    private wayRow(place: HTMLElement, name: string, desc: string, label: string, go: (row: Setting) => void): Setting {
        const row = new Setting(place).setName(name).setDesc(desc);
        row.addButton((b) => b.setButtonText(label).onClick(() => go(row)));
        return row;
    }

    private drawWay(place: HTMLElement, line: Line, way: Exclude<WayOn, { kind: 'key' }>, facts: AiFacts): void {
        const { t } = this;
        const { job, answer } = line;
        const open = (parent: string, sub: string) => (): void => { this.settingTab.revealSubSection(parent, sub); this.settingTab.display(); };
        switch (way.kind) {
            case 'found':
                this.wayRow(place, t.wayFound, t.wayFoundDesc, t.useIt, (row) => {
                    const proposal = this.memory.found.get(job);
                    if (proposal) void this.store(proposal, row);
                });
                return;
            case 'it':
                this.wayRow(place, t.wayIt, `${t.wayItDesc} ${this.itText(line, facts)}`, t.showRequest, () => this.showRequest())
                    .addButton((b) => b.setButtonText(t.enterIt).onClick(open('ai-provider', 'ai-provider')));
                return;
            case 'azure': {
                const now = answer.now;
                const none = answer.azure?.support === 'none' && now && now !== 'azure';
                this.wayRow(place, none ? t.wayStop.replace('{company}', companyName(now.company, true)) : t.wayAzure, none ? t.wayStopDesc : t.wayAzureDesc, none ? t.stop : t.useIt, (row) => {
                    void this.store(proposeAzure(this.plugin, job), row, !none);
                });
                return;
            }
            case 'use':
                this.wayRow(place, t.wayUse.replace('{company}', companyName(way.way.company, true)), this.leavesText(job, way.way, facts), t.useIt, (row) => {
                    void this.tryWay(job, way.way, null, row);
                });
                return;
            case 'main': {
                const others = job === 'pictures' && facts.mainReady;
                const names = waysFor('pictures').filter((w) => KEY_PAGES.has(w.company)).map((w) => companyName(w.company, true)).join(', ');
                this.wayRow(place, t.wayMain, others ? t.wayMainOther.replace('{companies}', names) : t.wayMainDesc, t.setUp, () => this.plugin.openWelcome());
                return;
            }
            case 'here':
                this.wayRow(place, t.wayHere, t.wayHereDesc, t.openPlace, open('vault-intelligence', 'sub-semantic-search'));
                return;
            case 'page-pictures':
                this.wayRow(place, t.wayPagePictures, t.wayPagePicturesDesc, t.openPlace, open('vault-intelligence', 'sub-visual-search'));
                return;
            default:
                this.wayRow(place, t.wayLeave, t.wayLeaveDesc, t.leaveOut, () => void this.leaveOut(job, true));
        }
    }

    private itText(line: Line, facts: AiFacts): string {
        return partsForIt([line], facts).map((part) => this.t.parts[part]).join(' ');
    }

    /** What goes where, said before the choice. */
    private leavesText(job: AiJobId, way: AiWay, facts: AiFacts): string {
        const { t } = this;
        return [
            `${t.leaves[job].replace('{company}', companyName(way.company, true))}.`,
            facts.azure && job !== 'youtube' ? t.outsideAzure : '',
            job === 'search' ? t.newIndex : '',
        ].filter(Boolean).join(' ');
    }

    private drawKeyWay(place: HTMLElement, line: Line, way: AiWay, facts: AiFacts): void {
        const { t } = this;
        const company = companyName(way.company, true);
        // One key per company: say what else it brings. In Azure every job outside is a choice of its own.
        const also = facts.azure ? [] : this.lines.filter((other) => other.job !== line.job && !other.answer.now
            && other.answer.add.some((w) => w.company === way.company && w.takes === 'key')).map((other) => this.plugin.t.aiJobs.names[other.job]);
        const row = new Setting(place).setName((way === line.answer.now ? t.wayKeyNew : facts.azure ? t.wayKeyOnlyThis : t.wayKey).replace('{company}', company))
            .setDesc([this.leavesText(line.job, way, facts), also.length > 0 ? t.alsoDoes.replace('{jobs}', also.join(', ')) : ''].filter(Boolean).join(' '));
        row.settingEl.addClass('ai-organiser-your-ai-key');
        let key = this.typed?.job === line.job && this.typed.route === way.route ? this.typed.key : '';
        const go = (): void => { if (key) void this.tryWay(line.job, way, key, row); };
        row.addText((text) => {
            Object.assign(text.inputEl, { type: 'password', autocomplete: 'off' });
            if (key) {
                text.setValue(key).inputEl.addClass('has-typed-key');
                place.closest('details')?.setAttribute('open', '');
            }
            text.setPlaceholder(this.plugin.t.welcome.keyPlaceholder);
            text.inputEl.setAttribute('aria-label', t.keyName.replace('{company}', company));
            text.onChange((value) => { key = value.trim(); this.typed = { job: line.job, route: way.route, key }; text.inputEl.addClass('has-typed-key'); if (this.asking.size === 0) this.stop(); this.wayStatus(row, ''); });
            text.inputEl.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); go(); } });
        });
        row.addButton((b) => b.setButtonText(t.checkAndUse).setCta().onClick(go));
        const page = KEY_PAGES.get(way.company);
        if (page) row.addButton((b) => b.setButtonText(this.plugin.t.welcome.openPage.replace('{company}', company)).onClick(() => window.open(page, '_blank')));
    }

    /** The line under a way, for what it does now or why it did not work. */
    private wayStatus(row: Setting, text: string, buttons: ReadonlyArray<readonly [label: string, go: () => void]> = []): void {
        row.settingEl.parentElement?.querySelector('.ai-organiser-your-ai-way-status')?.remove();
        if (!text) return;
        const place = row.settingEl.createDiv({ cls: 'ai-organiser-your-ai-way-status', attr: { role: 'status' } });
        place.createDiv({ text });
        for (const [label, go] of buttons) new ButtonComponent(place).setButtonText(label).onClick(go);
        row.settingEl.insertAdjacentElement('afterend', place);
    }

    /** Ask first, then store what answered. */
    private async tryWay(job: AiJobId, way: AiWay, key: string | null, row: Setting): Promise<void> {
        const run = this.begin();
        row.setDisabled(true);
        this.release = () => { row.setDisabled(false); this.wayStatus(row, ''); };
        const done = (): void => { row.setDisabled(false); row.settingEl.querySelector<HTMLElement>('input, button')?.focus(); };
        this.wayStatus(row, this.t.checkingKey, [[this.t.stop, () => { this.stop(); this.wayStatus(row, this.t.checkStopped); done(); }]]);
        const prepared = await prepareWay(this.plugin, job, way, key, run.signal);
        if (run.signal.aborted) return;
        this.memory.run = null;
        this.release = null;
        if (!prepared.ok) {
            this.wayStatus(row, `✗ ${formatGuidance(describeError(this.plugin.t, prepared.error))}`);
            done();
            return;
        }
        const { told } = prepared.value;
        if (!told) {
            await this.store(prepared.value, row);
            return;
        }
        // A refused key never works; anything else can be right and only not reachable now.
        this.wayStatus(row, `✗ ${aiFailureText(this.plugin.t, told)}`, told === 'key-refused' ? [] : [[this.t.keepUntested, () => void this.store(prepared.value, row)]]);
        done();
    }

    private async store(proposal: Proposal, row: Setting, ask = false): Promise<void> {
        row.setDisabled(true);
        const stored = await applyWay(this.plugin, proposal);
        if (!stored.ok) {
            const text = formatGuidance(describeError(this.plugin.t, stored.error));
            if (!row.settingEl.isConnected) { new Notice(text, 12_000); return; }
            row.setDisabled(false);
            this.wayStatus(row, `✗ ${text}`);
            return;
        }
        this.memory.openJob = null;
        this.memory.focus = proposal.job;
        this.memory.found.delete(proposal.job);
        this.memory.ask = ask ? [proposal.job] : [];
        // Other sections show the same settings.
        this.settingTab.display();
    }
}
