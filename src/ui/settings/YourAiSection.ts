/**
 * "Your AI": for every job of a feature that is on, whether this person's AI can do it, what is proven, and what to do when it cannot.
 * Draws only. What does a job is in `aiJobs.ts`, what was heard in `aiHeard.ts`, the ways on in `aiAdvice.ts`; asking is `aiCheck.ts` and
 * storing `aiChoice.ts`. What was changed, and what has no result on this device yet, is asked by `aiRetest.ts`, once.
 */
import { ButtonComponent, Notice, Setting } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { partsForIt, waysOn, type WayOn } from '../../services/aiAdvice';
import { checkJobs } from '../../services/aiCheck';
import { applyWay, prepareWay, proposeAddress, proposeAzure, type Proposal } from '../../services/aiChoice';
import { toldText } from '../../services/aiFailure';
import { companyName, mainAiName, waysFor, type AiFacts, type AiJobId, type AiWay } from '../../services/aiJobs';
import { lineOf, lookAtAi, type AiLine } from '../../services/aiLines';
import type { Retest } from '../../services/aiRetest';
import { KEY_PAGES } from '../../services/keyCompany';
import { logger } from '../../utils/logger';
import { isLikelyLocalEndpoint } from '../../utils/smallHelpers';
import type { AIOrganiserSettingTab } from './AIOrganiserSettingTab';
import { lineText, sentText, SIGN } from './aiResults';
import { BaseSettingSection } from './BaseSettingSection';

/** What must survive a redraw of the whole page. */
export interface YourAiMemory {
    /** The one thing that runs: a check, or the asking of a new key. */
    run: AbortController | null;
    openJob: AiJobId | null;
    /** Where the focus goes after a redraw. */
    focus: AiJobId | null;
    /** Draws what the test after a change says. */
    retested: ((run: Retest) => void) | null;
    /** The latest look at the settings. An older one that is still waiting for keys draws nothing and takes no question. */
    look: symbol | null;
    found: Map<AiJobId, Proposal>;
}

export const newYourAiMemory = (): YourAiMemory => ({ run: null, openJob: null, focus: null, retested: null, look: null, found: new Map() });

const SOUND: ReadonlySet<AiJobId> = new Set<AiJobId>(['recordings', 'speakers', 'read-aloud', 'podcast']);

/** Whose key a job used: one company's key is another one than the same text at another company. Never logged. */
function keyOwner(line: AiLine | undefined): string | undefined {
    const use = line?.ask?.use;
    return use?.key ? `${use.company}\n${use.key}` : undefined;
}

export class YourAiSection extends BaseSettingSection {
    private readonly t: AIOrganiserPlugin['t']['yourAi'];
    private facts: AiFacts | null = null;
    private lines: AiLine[] = [];
    private rows = new Map<AiJobId, HTMLElement>();
    /** The grouping that the top was last drawn with. */
    private shown = '';
    private readonly asking = new Set<AiJobId>();
    /** Gives back the fields of the way that is being asked. */
    private release: (() => void) | null = null;
    private head!: HTMLElement;
    private status!: HTMLElement;
    private list!: HTMLElement;

    /** `only`: these jobs and nothing around them, for the page of something that needs them. */
    constructor(plugin: AIOrganiserPlugin, containerEl: HTMLElement, settingTab: AIOrganiserSettingTab, private readonly only?: readonly AiJobId[]) {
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
        this.memory.retested = (run) => void this.onRetest(run);
        void this.load().catch((error: unknown) => logger.error('Settings', 'Your AI could not be shown', error));
    }

    private isAsked(job: AiJobId): boolean {
        return this.asking.has(job) || !!this.plugin.aiRetest.now?.waiting.has(job);
    }

    /** The test after a change that was seen last. */
    private seen: Retest | null = null;

    /** A change is being tested: at the start and the end the lines are read again, in between only the one that answered. */
    private async onRetest(run: Retest): Promise<void> {
        if (!this.containerEl.isConnected) return;
        // A way that is being checked, or that did not work, keeps its place with what it says and its buttons.
        if (this.list.querySelector('.ai-organiser-your-ai-way-status')) {
            for (const job of run.jobs) await this.refresh(job, job !== this.memory.openJob);
            this.drawHead();
            return;
        }
        if (this.seen !== run || run.waiting.size === 0) {
            this.seen = run;
            const at = this.typed ? null : [...this.rows].find(([, row]) => row.contains(row.ownerDocument.activeElement))?.[0];
            if (at) this.memory.focus = at;
            await this.load();
            return;
        }
        for (const job of run.jobs) if (!run.waiting.has(job)) await this.refresh(job);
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

    // ── One key, many jobs ───────────────────────────────────────────────────

    /** Jobs that failed because one and the same key was refused: two or more, so that it is said once. */
    private refusedKeys(): AiLine[][] {
        const byKey = new Map<string | undefined, AiLine[]>();
        for (const line of this.lines) {
            const key = keyOwner(line);
            if (!key || line.state !== 'failed' || line.result?.failure !== 'key-refused' || this.isAsked(line.job)) continue;
            if (this.only && !this.only.includes(line.job)) continue;
            byKey.set(key, [...(byKey.get(key) ?? []), line]);
        }
        return [...byKey.values()].filter((group) => group.length > 1);
    }

    private saidAbove(job: AiJobId): boolean {
        return this.refusedKeys().some((group) => group.some((line) => line.job === job));
    }

    /** Which jobs the top speaks for now: when this changes, the top and the lines are drawn again. */
    private grouping(): string {
        return this.refusedKeys().map((group) => group.map((line) => line.job).join()).join(';');
    }

    private drawRefusedKeys(): void {
        const { t } = this;
        for (const group of this.refusedKeys()) {
            const now = group[0].answer.now;
            const said = now === 'azure' || !now ? t.oneKeyAzure : t.oneKey.replace('{company}', companyName(now.company, true));
            const jobs = group.map((line) => this.plugin.t.aiJobs.names[line.job]).join(', ');
            const row = new Setting(this.head).setName(said).setDesc(`${this.plugin.t.guidance['ai-key-refused'].nextStep} ${t.oneKeyJobs.replace('{jobs}', jobs)}`);
            row.addButton((b) => b.setButtonText(t.fixKey).setCta().onClick(() => this.fixKey(group)));
            row.settingEl.addClass('ai-organiser-your-ai-one-key');
        }
    }

    /** The main AI's key is entered in its own window; another one in the field of the first job it stopped. */
    private fixKey(group: readonly AiLine[]): void {
        if (keyOwner(group[0]) === keyOwner(this.lines.find((line) => line.job === 'text'))) {
            this.plugin.openWelcome();
            return;
        }
        const { job } = group[0];
        if (this.memory.openJob !== job) this.toggle(job);
        const row = this.rows.get(job);
        (row?.querySelector<HTMLElement>('input') ?? row?.querySelector<HTMLElement>('.ai-organiser-your-ai-ways button'))?.focus();
    }

    // ── Reading ──────────────────────────────────────────────────────────────

    /** False when a newer look took its place. */
    private async load(): Promise<boolean> {
        const look = this.memory.look = Symbol('look');
        const { facts, lines } = await lookAtAi(this.plugin) ?? { facts: null, lines: [] };
        if (this.memory.look !== look) return false;
        const writing = this.typed && this.list.querySelector<HTMLElement>('input:focus') ? this.typed.job : null;
        this.facts = facts;
        this.lines = lines.map((line) => this.withFound(line));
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
        // Only on the page of the AI itself. While a check runs, it does the same.
        if (!this.only && this.asking.size === 0 && this.lines.some((line) => line.toTest)) this.plugin.aiRetest.first();
        const { focus } = this.memory;
        this.memory.focus = null;
        const row = focus && this.rows.get(focus);
        if (row) (row.querySelector<HTMLElement>('button') ?? row).focus();
        else if (writing) this.rows.get(writing)?.querySelector<HTMLElement>('input.has-typed-key')?.focus();
        return true;
    }

    private withFound(line: AiLine): AiLine {
        return { ...line, found: !line.answer.now && this.memory.found.has(line.job) };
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
        this.shown = this.grouping();
        if (this.only) { this.drawRefusedKeys(); this.head.createDiv({ cls: 'ai-organiser-your-ai-request' }); return; }
        const running = this.lines.some(({ job }) => this.isAsked(job));
        const asked = this.lines.filter((line) => line.ask).map(({ job }) => job);
        const row = new Setting(this.head).setName(this.introText(facts));
        if (asked.length > 0) row.setDesc(this.t.checkDesc.replace('{what}', () => sentText(this.t, asked)));
        const parts = partsForIt(this.lines, facts);
        if (parts.length > 0) {
            row.addButton((b) => b.setButtonText(this.t.requestButton.replace('{n}', String(parts.length))).onClick(() => this.showRequest()));
        }
        if (running) row.addButton((b) => b.setButtonText(this.t.stop).onClick(() => {
            this.stop();
            this.say(this.t.checkStopped);
            void this.plugin.aiRetest.stop().then(() => this.afterCheck(true));
        }));
        else if (asked.length > 0) {
            row.addButton((b) => {
                b.setButtonText(this.t.check).setCta().onClick(() => void this.check(this.lines.map((line) => line.job)));
                b.buttonEl.addClass('ai-organiser-your-ai-check');
            });
        }
        row.settingEl.addClass('ai-organiser-your-ai-head');
        this.drawRefusedKeys();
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
        const asked = this.lines.filter((line) => jobs.includes(line.job) && line.ask);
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
        if (run.signal.aborted) {
            // The lines say that they were stopped.
            if (this.containerEl.isConnected) for (const { job } of asked) await this.refresh(job);
            return;
        }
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
    private async refresh(job: AiJobId, draw = true): Promise<void> {
        const { facts } = this;
        const at = this.lines.findIndex((line) => line.job === job);
        if (!facts || at < 0) return;
        // Cannot be read now: the line as it was, no longer as "being asked". The end of the check reads them all again.
        const line = await lineOf(this.plugin, job, facts).then((l) => this.withFound(l), () => this.lines[at]);
        if (facts !== this.facts) return;
        this.lines[at] = line;
        if (this.grouping() !== this.shown) {
            const held = this.head.contains(this.head.ownerDocument.activeElement) ? this.head.ownerDocument.activeElement?.textContent : null;
            this.drawHead();
            if (held) Array.from(this.head.querySelectorAll('button')).find((b) => b.textContent === held)?.focus();
            for (const other of this.lines) this.drawLine(other);
        } else if (draw) this.drawLine(line);
    }

    // ── A line ───────────────────────────────────────────────────────────────

    private drawLine(line: AiLine): void {
        const { facts, t } = this;
        if (!facts || (this.only && !this.only.includes(line.job))) return;
        const { job, state } = line;
        const old = this.rows.get(job);
        const row = this.list.createDiv({ cls: 'ai-organiser-your-ai-job', attr: { tabindex: '-1' } });
        const asking = this.isAsked(job);
        const setting = new Setting(row).setName(this.plugin.t.aiJobs.names[job]);
        setting.nameEl.id = `ai-organiser-your-ai-${job}`;
        setting.descEl.createSpan({ text: asking ? '' : SIGN[state], cls: 'ai-organiser-your-ai-sign', attr: { 'aria-hidden': 'true' } });
        setting.descEl.createSpan({ text: asking ? t.checking : lineText(this.plugin.t, line, !!facts.azure, this.saidAbove(job)) });
        setting.settingEl.addClass(`is-${asking ? 'asking' : state}`);
        const ways = asking ? [] : waysOn(line, facts, this.lines);
        if (line.ask && !asking && (state === 'no-answer' || state === 'failed' || line.unclear)) {
            setting.addButton((b) => {
                b.setButtonText(line.unclear || state === 'failed' ? t.testAgain : t.test).onClick(() => { this.memory.focus = job; void this.check([job]); });
                b.buttonEl.setAttribute('aria-describedby', setting.nameEl.id);
            });
        }
        if (state === 'left-out' && !asking) {
            setting.addButton((b) => b.setButtonText(t.undo).onClick(() => void this.leaveOut(job, false)));
        } else if (ways.length > 0) {
            const open = this.memory.openJob === job;
            setting.addButton((b) => {
                b.setButtonText(state === 'worked' || state === 'no-answer' ? t.change : t.whatNow).onClick(() => this.toggle(job));
                b.buttonEl.setAttribute('aria-expanded', String(open));
            });
            if (open) this.drawWays(row, line, ways, facts);
        }
        const active = old?.contains(old.ownerDocument.activeElement) ? old.ownerDocument.activeElement : null;
        old?.replaceWith(row);
        // Somebody who is writing goes on writing.
        if (active) (row.querySelector<HTMLElement>(active.matches('input') ? 'input.has-typed-key' : 'button') ?? row).focus();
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

    private drawWays(row: HTMLElement, line: AiLine, ways: readonly WayOn[], facts: AiFacts): void {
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

    private drawWay(place: HTMLElement, line: AiLine, way: Exclude<WayOn, { kind: 'key' }>, facts: AiFacts): void {
        const { t } = this;
        const { job, answer } = line;
        const open = (section: string) => (): void => this.settingTab.reveal(section);
        switch (way.kind) {
            case 'found':
                this.wayRow(place, t.wayFound, t.wayFoundDesc, t.useIt, (row) => {
                    const proposal = this.memory.found.get(job);
                    if (proposal) void this.store(proposal, row);
                });
                return;
            case 'it':
                this.wayRow(place, t.wayIt, `${t.wayItDesc} ${this.itText(line, facts)}`, t.showRequest, () => this.showRequest())
                    .addButton((b) => b.setButtonText(t.enterIt).onClick(open('ai-provider')));
                return;
            case 'azure': {
                const now = answer.now;
                const none = answer.azure?.support === 'none' && now && now !== 'azure';
                // Only when a key does the job now: the person's own server and the model on this computer have none.
                const kept = now && now !== 'azure' && now.takes !== 'server' && now.takes !== 'consent';
                this.wayRow(place, none ? t.wayStop.replace('{company}', companyName(now.company, true)) : t.wayAzure, none ? t.wayStopDesc : kept ? `${t.wayAzureDesc} ${t.wayAzureKept}` : t.wayAzureDesc, none ? t.stop : t.useIt, (row) => {
                    void this.store(proposeAzure(this.plugin, job), row);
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
                this.wayRow(place, t.wayHere, t.wayHereDesc, t.openPlace, open('sub-semantic-search'));
                return;
            case 'page-pictures':
                this.wayRow(place, t.wayPagePictures, t.wayPagePicturesDesc, t.openPlace, open('sub-visual-search'));
                return;
            default:
                this.wayRow(place, t.wayLeave, t.wayLeaveDesc, t.leaveOut, () => void this.leaveOut(job, true));
        }
    }

    private itText(line: AiLine, facts: AiFacts): string {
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

    private drawKeyWay(place: HTMLElement, line: AiLine, way: AiWay, facts: AiFacts): void {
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
        // It did the job, or the key was taken and only this test could not show more.
        if (!told || told === 'no-video' || told === 'test-refused' || told === 'loading') {
            await this.store(prepared.value, row);
            return;
        }
        // A refused key never works; anything else can be right and only not reachable now.
        this.wayStatus(row, `✗ ${toldText(this.plugin.t, told)}`, told === 'key-refused' ? [] : [[this.t.keepAnyway, () => void this.store(prepared.value, row)]]);
        done();
    }

    private async store(proposal: Proposal, row: Setting): Promise<void> {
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
        // Other sections show the same settings.
        this.settingTab.display();
    }
}
