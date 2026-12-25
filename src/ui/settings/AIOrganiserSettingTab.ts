import { App, Platform, PluginSettingTab } from 'obsidian';
import { pageOfSection, SETTINGS_PAGES, type SettingsPageId } from '../../core/settingsPlaces';
import type AIOrganiserPlugin from '../../main';
import { lookAtAi } from '../../services/aiLines';
import { drawPage } from './placePage';
import { drawReloadBanner } from './reloadBanner';
import { SettingsFinder, type Place } from './settingsFinder';
import { drawHome } from './settingsHome';
import type { QuestionId } from '../../services/combinedQuestions';
import { newYourAiMemory } from './YourAiSection';

/** The settings: a first page with what is in use, and one page for each place (`core/settingsPlaces.ts`). */
export class AIOrganiserSettingTab extends PluginSettingTab {
    /** The page that is shown; null is the first one. */
    page: SettingsPageId | null = null;
    /** What the section "Your AI" keeps while the page is drawn again. */
    readonly yourAi = newYourAiMemory();
    /** Folds that the person opened; a redraw keeps them open. */
    readonly openFolds = new Set<string>();
    /** Questions whose settings the person sets one by one, until the page is left. */
    readonly openQuestions = new Set<QuestionId>();
    /** Parts of the page that show what other rows decide. */
    private readonly watchers = new Map<HTMLElement, () => void>();
    private readonly finder: SettingsFinder;

    /** The redraw now running, and whether another was asked for while it ran. */
    private rendering: Promise<void> | null = null;
    private redrawWanted = false;
    /** The person left while the page was being drawn: that drawing stops. */
    private left = false;
    /** What the next drawing brings into view. */
    private target: Place | null = null;
    /** The page that was drawn last, so that a new one starts at its top. */
    private drawn: SettingsPageId | null | undefined = undefined;

    constructor(app: App, private readonly plugin: AIOrganiserPlugin) {
        super(app, plugin);
        this.finder = new SettingsFinder(plugin, this);
    }

    /** Draw `el` again when another row changes what it shows. */
    watch(el: HTMLElement, draw: () => void): void {
        this.watchers.set(el, draw);
    }

    /** A row changed something that others may show. */
    changed(): void {
        for (const [el, draw] of Array.from(this.watchers)) if (el.isConnected) draw(); else this.watchers.delete(el);
    }

    /** Leaving the settings ends a search; the next visit starts on the first page. */
    hide(): void {
        this.left = true;
        this.redrawWanted = false;
        this.finder.end();
        // A key that is still being asked is not stored after the person left.
        this.yourAi.run?.abort();
        this.yourAi.openJob = null;
        this.showPage(null);
        this.drawn = undefined;
        this.openFolds.clear();
        super.hide();
    }

    /** Choose the page of the next `display()`. */
    showPage(page: SettingsPageId | null): void {
        this.page = page;
        this.target = null;
        this.openQuestions.clear();
        // What was to be asked or focused on the other page is over.
        this.yourAi.ask = [];
        this.yourAi.focus = null;
    }

    go(page: SettingsPageId | null): void {
        this.showPage(page);
        this.display();
    }

    goTo(place: Place): void {
        this.showPage(place.page);
        this.target = place;
        this.display();
    }

    /** Choose the page of a section, with that section in view after the next `display()`. */
    revealSection(section: string): void {
        const page = pageOfSection(section);
        if (!page) return;
        this.showPage(page.id);
        this.target = { page: page.id, section, feature: page.cards.find((card) => card.sections.includes(section))?.feature };
    }

    /** Go to a section, or to one row of it. */
    reveal(section: string, row?: string): void {
        this.revealSection(section);
        if (this.target && row) this.target.row = row;
        this.display();
    }

    display(): void { void this.render(); }

    /** The same, to be waited for: a change of the features is done when the page shows it. */
    render(): Promise<void> {
        this.left = false;
        // The page is drawn across awaits, so two at once would draw every section twice.
        if (this.rendering) {
            this.redrawWanted = true;
            return this.rendering;
        }
        this.rendering = this.renderUntilCurrent().finally(() => { this.rendering = null; });
        return this.rendering;
    }

    private async renderUntilCurrent(): Promise<void> {
        do {
            this.redrawWanted = false;
            await this.draw();
        } while (this.redrawWanted);
    }

    private async draw(): Promise<void> {
        const { containerEl, plugin } = this;
        // Read before anything is taken away, so that the page does not blink.
        const look = await lookAtAi(plugin);
        if (this.left) return;
        const { page: id } = this;
        const page = SETTINGS_PAGES.find((p) => p.id === id);
        const same = this.drawn === id;
        const from = this.drawn;
        // A change inside the page (adding a folder, flipping a switch) draws it again; stay where the person was.
        const scrollTop = same ? containerEl.scrollTop : 0;
        containerEl.empty();
        this.watchers.clear();
        containerEl.addClass('ai-organiser-settings');
        drawReloadBanner(containerEl, plugin);
        if (page) await drawPage(plugin, this, containerEl, page, look, !same);
        else {
            this.finder.forget();
            const search = containerEl.createDiv({ cls: 'ai-organiser-settings-search' });
            const body = containerEl.createDiv();
            drawHome(plugin, this, body, look, Platform.isMobile);
            this.finder.draw(search, body);
        }
        if (this.left) return;
        this.drawn = id;

        // Without a focus inside, the arrow keys do not scroll the page. A section that put the focus where the person was working keeps it.
        containerEl.setAttribute('tabindex', '-1');
        if (!containerEl.querySelector(':focus')) {
            const next = same ? null : page ? containerEl.querySelector<HTMLElement>('.ai-organiser-settings-page-title') : containerEl.querySelector<HTMLElement>(`[data-door="${from ?? ''}"]`);
            (next ?? containerEl).focus({ preventScroll: true });
        }
        containerEl.scrollTop = scrollTop;
        // A queued redraw would replace what we scroll to: the last one does the scrolling.
        if (this.target && !this.redrawWanted) {
            const { target } = this;
            this.target = null;
            this.bringIntoView(target);
        }
    }

    private bringIntoView({ section, row, feature }: Place): void {
        const part = section ? this.containerEl.querySelector<HTMLElement>(`[data-section-id="${section}"]`) : null;
        const card = feature ? this.containerEl.querySelector<HTMLElement>(`[data-feature-id="${feature}"]`) : null;
        const line = row && part ? Array.from(part.querySelectorAll<HTMLElement>('.setting-item')).find((el) => el.querySelector('.setting-item-name')?.textContent?.trim() === row) : undefined;
        const found = line ?? part ?? card;
        if (!found) return;
        for (let fold = found.closest('details'); fold; fold = fold.parentElement?.closest('details') ?? null) fold.open = true;
        if (line || !part) found.addClass('ai-organiser-settings-hit');
        found.querySelector<HTMLElement>('input, select, textarea, button, .checkbox-container')?.focus({ preventScroll: true });
        // Once the person scrolls, clicks or types, the page is theirs
        let theirs = false;
        for (const kind of ['wheel', 'touchstart', 'pointerdown', 'keydown']) this.containerEl.addEventListener(kind, () => { theirs = true; }, { once: true, passive: true, capture: true });
        const show = (): void => { if (!theirs && found.isConnected) found.scrollIntoView({ block: line || !part ? 'center' : 'start' }); };
        window.requestAnimationFrame(show);
        // Some sections above fill in just after the page is drawn, which moves this one.
        for (const ms of [150, 400, 800]) window.setTimeout(show, ms);
    }
}
