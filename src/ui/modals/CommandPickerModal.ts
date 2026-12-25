/**
 * The full window: a search over every action and setting, the actions for what is open, the person's favourites and the eight places of the
 * settings. This is the shell. It draws one page at a time and runs what is chosen; which rows stand on a page is decided in `fullWindow/pages.ts`,
 * what a typed text finds in `commandPickerViewModel.ts`.
 *
 * The keys: the focus stays in the search field (on a phone or tablet in the list, so that no keyboard comes up) and `aria-activedescendant` names
 * the active cell. A row has two cells, its name and its star, so the list is a grid.
 */
import { App, Modal, Notice, Platform, prepareFuzzySearch, setIcon, setTooltip } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { logger } from '../../utils/logger';
import { plural } from '../../utils/plural';
import type { Translations } from '../../i18n/types';
import type { ActionSearch } from '../../core/actionSearch';
import type { FeatureId } from '../../core/features';
import { ACTIONS } from '../../core/actionRegistry';
import { favouriteIds, withFavourite, withoutFavourite } from '../../core/favourites';
import { saveSettingsData } from '../../core/pluginDataStore';
import { featureToActivate } from '../../services/featureActivation';
import { isFeatureEnabled } from '../../services/featureService';
import { openSettingsPage, openSettingsSection } from '../../utils/noticeUtils';
import { listen, nameContainer } from '../utils/domUtils';
import { NAV_PAGES, SETTINGS_ROW, offCommand, pageName, pageRows, startPage, type PageId, type WindowPart, type WindowRow } from '../fullWindow/pages';
import type { PickerCommand, WindowModel } from '../fullWindow/windowModel';
import { SEARCH_PARTS, prepareActionSearch, searchActions, type SearchPart } from './commandPickerViewModel';
import { FeatureActivationModal } from './FeatureActivationModal';
import { buildContext, checkLeaf, type RequirementContext, type RequirementState } from './pickerRequirements';
import { findSettings, type SettingsRow } from './settingsResults';

/** Below this the places stand on a page of their own instead of beside the list. */
const NARROW_PX = 640;
const BACK_ROW = 'page-back';

export interface WindowOptions {
    /** The page to open with. Omitted = the open thing, else the favourites. */
    readonly page?: PageId;
    /** What waits for the person. Its button closes this window. */
    readonly waiting?: { readonly count: number; readonly open: () => void } | null;
}

interface DrawnRow { readonly row: WindowRow; readonly key: string; readonly el: HTMLElement; readonly name: HTMLElement; readonly star: HTMLElement | null }
interface Visit { readonly page: PageId; readonly key: string | null }

export class CommandPickerModal extends Modal {
    private readonly t: Translations;
    /** Listeners for as long as the window is open. */
    private readonly cleanups: (() => void)[] = [];
    /** Listeners of the drawn rows, released before the list is drawn again. */
    private readonly rowCleanups: (() => void)[] = [];

    private narrow = false;
    private page: PageId = 'home';
    private readonly before: Visit[] = [];
    private query = '';
    private drawn: DrawnRow[] = [];
    private active = 0;
    /** The page could not be shown. */
    private failed = false;
    /** The star of the active row is the active cell. */
    private onStar = false;
    /** Made with the first typed letter, kept while the window is open. */
    private search: ActionSearch<WindowRow> | null = null;
    /** Kept while the window is open, so that no letter asks the vault again. A chosen row is checked against a new one. */
    private context: RequirementContext | null = null;
    private focusTimer: number | null = null;
    /** Stars are saved one after the other. */
    private saving: Promise<void> = Promise.resolve();

    private boxEl!: HTMLElement;
    private inputEl!: HTMLInputElement;
    private listEl!: HTMLElement;
    private navEl!: HTMLElement;
    private statusEl!: HTMLElement;
    private navButtons: { readonly page: PageId | null; readonly el: HTMLButtonElement }[] = [];

    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly model: WindowModel, private readonly options: WindowOptions = {}) {
        super(app);
        this.t = model.t;
        this.modalEl.addClass('ai-organiser-command-picker-modal');
    }

    // ── Opening and closing ──────────────────────────────────────────────────────────────

    onOpen(): void {
        const { contentEl, modalEl } = this;
        const cp = this.t.modals.commandPicker;
        contentEl.empty();
        // Obsidian's .modal has a fixed height and hides what is longer, so it is made invisible and a box of our own is what the person sees.
        // Never Obsidian's .prompt: on a phone that is a sheet with its search box at the bottom, which ends below the screen inside a .modal.
        for (const [name, value, cls] of [['--bg', 'none', 'bg'], ['--shadow', 'none', 'shadow'], ['--border', 'none', 'border'], ['--overflow', 'visible', 'overflow'], ['--pad', '0', 'pad']] as const) {
            modalEl.setCssProps({ [name]: value });
            modalEl.addClass(`ai-organiser-${cls}-custom`);
        }
        for (const [name, value, cls] of [['--overflow', 'visible', 'overflow'], ['--pad', '0', 'pad'], ['--margin', '0', 'margin']] as const) {
            contentEl.setCssProps({ [name]: value });
            contentEl.addClass(`ai-organiser-${cls}-custom`);
        }
        // Near the top of the screen (Obsidian centres it), above the keyboard on a phone: styles.css
        this.containerEl.addClass('ai-organiser-command-picker-container');
        // Obsidian's own title and close button sit on the invisible .modal: hidden, and both drawn inside the box
        modalEl.querySelectorAll<HTMLElement>('.modal-title, .modal-close-button, .modal-header, .modal-header-button').forEach((el) => el.addClass('ai-organiser-hidden'));

        const box = this.boxEl = contentEl.createDiv({ cls: 'ai-organiser-command-picker-box' });
        box.createDiv({ cls: 'ai-organiser-command-picker-header' })
            .createEl('span', { cls: 'ai-organiser-command-picker-heading', text: cp.title, attr: { id: 'picker-title' } });
        modalEl.setAttribute('aria-labelledby', 'picker-title');

        const top = box.createDiv({ cls: 'ai-organiser-command-picker-search' });
        this.inputEl = top.createEl('input', {
            cls: 'prompt-input', type: 'text', placeholder: cp.placeholder,
            attr: { role: 'combobox', 'aria-label': cp.placeholder, 'aria-autocomplete': 'list', 'aria-haspopup': 'grid', 'aria-controls': 'picker-grid', 'aria-expanded': 'true' },
        });
        this.drawWaiting(top);
        const body = box.createDiv({ cls: 'ai-organiser-command-picker-body' });
        this.navEl = body.createEl('nav', { cls: 'ai-organiser-command-picker-nav' });
        nameContainer(this.navEl, this.t.pluginMenu.window.places);
        // tabindex -1: the search field drives it, so Tab passes it
        this.listEl = body.createDiv({ cls: 'ai-organiser-command-picker-list', attr: { role: 'grid', id: 'picker-grid', tabindex: '-1', 'aria-labelledby': 'picker-title' } });
        this.drawHints(box);
        // Last in the document, so that Tab starts in the search field; CSS draws it in the corner
        const close = box.createEl('button', { cls: 'clickable-icon ai-organiser-command-picker-close', attr: { type: 'button', 'aria-label': cp.closeLabel } });
        setIcon(close, 'x');
        this.statusEl = box.createDiv({ cls: 'ai-organiser-visually-hidden', attr: { role: 'status', 'aria-live': 'polite' } });

        this.cleanups.push(
            listen(close, 'click', () => this.close()),
            listen(this.inputEl, 'input', () => { this.query = this.inputEl.value; this.toFirst(); this.draw(); }),
            listen(this.inputEl, 'keydown', (e) => this.onKey(e)),
            // The list has the focus on a phone or tablet: with a keyboard attached the arrows work, and a letter goes into the search box
            listen(this.listEl, 'keydown', (e) => {
                if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) this.inputEl.focus();
                else this.onKey(e);
            }),
            listen(this.navEl, 'keydown', (e) => this.onNavKey(e)),
        );
        const view = this.view();
        const resized = (): void => this.onResize();
        view.addEventListener('resize', resized);
        this.cleanups.push(() => view.removeEventListener('resize', resized));

        this.narrow = this.isNarrow();
        const start = startPage(this.model, this.narrow);
        this.page = this.options.page ?? start;
        if (this.page !== start) this.before.push({ page: start, key: null });
        this.drawNav();
        this.draw();
        this.takeFocus();
        // Obsidian moves the focus after onOpen (to the close button): taken back, but only from there or from the page body, so that a person
        // who has already clicked elsewhere keeps their place.
        this.focusTimer = view.setTimeout(() => {
            this.focusTimer = null;
            const doc = this.contentEl.ownerDocument;
            const at = doc.activeElement;
            if (at === null || at === doc.body || at === close || at === this.inputEl) this.takeFocus();
        }, 0);
    }

    onClose(): void {
        if (this.focusTimer !== null) this.view().clearTimeout(this.focusTimer);
        this.focusTimer = null;
        for (const cleanup of [...this.rowCleanups.splice(0), ...this.cleanups.splice(0)]) cleanup();
        this.drawn = [];
        this.context = null;
        this.contentEl.empty();
    }

    private view(): Window {
        return this.contentEl.ownerDocument.defaultView ?? activeWindow;
    }

    /** A phone stays narrow on its side: there the places beside the list would take half of the little height. */
    private isNarrow(): boolean {
        return Platform.isPhone || this.view().innerWidth < NARROW_PX;
    }

    private onResize(): void {
        const narrow = this.isNarrow();
        if (narrow === this.narrow) return;
        this.narrow = narrow;
        const start = startPage(this.model, narrow);
        const moved = (page: PageId): PageId => (narrow ? (page === 'note' || page === 'favourites' ? 'home' : page) : page === 'home' ? start : page === 'more' ? 'note' : page);
        this.page = moved(this.page);
        this.before.splice(0, this.before.length, ...(this.page === start ? [] : [{ page: start, key: null }]));
        this.drawNav();
        this.redraw();
    }

    /** The search field on a computer. On a phone or tablet the list: a keyboard comes only with a tap in the search field. */
    private takeFocus(): void {
        (Platform.isMobile ? this.listEl : this.inputEl).focus({ preventScroll: true });
    }

    private drawWaiting(into: HTMLElement): void {
        const { waiting } = this.options;
        if (!waiting || waiting.count <= 0) return;
        const w = this.t.pluginMenu.window;
        const count = String(waiting.count);
        const button = into.createEl('button', { cls: 'ai-organiser-command-picker-waiting', text: w.waiting.replace('{count}', count), attr: { type: 'button', 'aria-label': w.waitingAria.replace('{count}', count) } });
        this.cleanups.push(listen(button, 'click', () => { this.close(); waiting.open(); }));
    }

    private drawHints(box: HTMLElement): void {
        const cp = this.t.modals.commandPicker;
        const hints = box.createDiv({ cls: 'prompt-instructions' });
        for (const [keys, what] of [['↑↓', cp.navigateHint], ['↵', cp.selectHint], ['esc', cp.closeHint]]) {
            const hint = hints.createEl('span', { cls: 'prompt-instruction' });
            hint.createEl('span', { cls: 'prompt-instruction-command', text: keys });
            hint.createEl('span', { text: what });
        }
    }

    // ── The places beside the list ───────────────────────────────────────────────────────

    private drawNav(): void {
        this.navEl.empty();
        this.navButtons = [];
        this.boxEl.toggleClass('is-narrow', this.narrow);
        this.navEl.toggleClass('ai-organiser-hidden', this.narrow);
        if (this.narrow) return;
        const button = (page: PageId | null, text: string, icon: string): void => {
            const el = this.navEl.createEl('button', { cls: 'ai-organiser-command-picker-place', attr: { type: 'button' } });
            setIcon(el.createEl('span', { cls: 'ai-organiser-command-picker-icon', attr: { 'aria-hidden': 'true' } }), icon);
            el.createEl('span', { text });
            // The buttons live as long as the window or its size: their listeners go with them
            el.addEventListener('click', () => { if (page === null) this.openSettings(); else this.goTo(page, true); this.takeFocus(); });
            this.navButtons.push({ page, el });
        };
        for (const { page, icon } of NAV_PAGES) button(page, pageName(this.model, page), icon);
        button(null, this.t.modals.commandPicker.categorySettings, 'settings');
    }

    private markPlace(): void {
        // A page of choices belongs to the place it was opened from
        const current = this.query.trim() ? null : this.page.startsWith('entry:') ? this.before.at(-1)?.page : this.page;
        for (const { page, el } of this.navButtons) {
            const here = page !== null && page === current;
            el.toggleClass('is-active', here);
            if (here) el.setAttribute('aria-current', 'page'); else el.removeAttribute('aria-current');
        }
    }

    private onNavKey(e: KeyboardEvent): void {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        const at = this.navButtons.findIndex(({ el }) => el === e.target);
        if (at < 0) return;
        e.preventDefault();
        const n = this.navButtons.length;
        this.navButtons[(at + (e.key === 'ArrowDown' ? 1 : n - 1)) % n].el.focus();
    }

    // ── Pages ────────────────────────────────────────────────────────────────────────────

    /** `fresh`: from the places, where no way back is needed. */
    private goTo(page: PageId, fresh = false): void {
        if (fresh) this.before.length = 0;
        else this.before.push({ page: this.page, key: this.drawn[this.active]?.key ?? null });
        this.show(page, null);
    }

    private goBack(): void {
        const last = this.before.pop();
        this.show(last?.page ?? startPage(this.model, this.narrow), last?.key ?? null);
    }

    private show(page: PageId, key: string | null): void {
        this.page = page;
        this.query = '';
        this.inputEl.value = '';
        this.toFirst();
        this.draw();
        const at = key === null ? -1 : this.drawn.findIndex((d) => d.key === key);
        if (at >= 0) this.activate(at, false);
        this.scrollToActive();
        if (!this.failed) this.statusEl.setText(plural(this.t.pluginMenu.window.rows.replace('{page}', () => pageName(this.model, page)), this.drawn.length));
    }

    private openSettings(): void {
        this.close();
        openSettingsPage(this.plugin, null);
    }

    // ── What stands in the list ──────────────────────────────────────────────────────────

    private draw(): void {
        const query = this.query.trim();
        this.clearList();
        if (query) this.drawResults(query);
        else this.drawPage();
        this.markPlace();
        // On a page with a way back the first row of its own is the active one, so that Enter does not lead away
        const first = this.active === 0 && this.drawn.length > 1 && this.drawn[0].row.command.id === BACK_ROW && !query ? 1 : this.active;
        this.activate(Math.min(first, Math.max(0, this.drawn.length - 1)), this.onStar);
    }

    private clearList(): void {
        for (const cleanup of this.rowCleanups.splice(0)) cleanup();
        this.listEl.empty();
        this.drawn = [];
    }

    /** The same page again, on the same row and at the same height. */
    private redraw(): void {
        const { scrollTop } = this.listEl;
        const key = this.drawn[this.active]?.key;
        const star = this.onStar;
        this.draw();
        const at = this.drawn.findIndex((d) => d.key === key);
        // A row that left (a favourite that is none any more): the next one now stands in its place, or else the one before
        this.activate(at >= 0 ? at : Math.min(this.active, this.drawn.length - 1), star);
        this.listEl.scrollTop = scrollTop;
    }

    private drawPage(): void {
        this.failed = false;
        try {
            const parts = pageRows(this.page, this.model);
            // The last choice of a page of choices went away
            if (parts.length === 0 && this.page.startsWith('entry:') && this.before.length > 0) {
                this.page = this.before.pop()!.page;
                this.drawPage();
                return;
            }
            const back = this.before.length > 0 ? [{ title: null, rows: [this.backRow()] }] : [];
            this.drawParts([...back, ...parts]);
        } catch (e) {
            logger.error('UI', `A page of the full window could not be shown: ${this.page}`, e);
            this.clearList();
            this.failed = true;
            const w = this.t.pluginMenu.window;
            this.drawParts([{ title: null, text: w.failed, rows: [
                { command: { id: 'page-again', name: w.tryAgain, icon: 'refresh-cw', stays: true, callback: () => { this.toFirst(); this.draw(); } } },
                this.wayOut(),
            ] }]);
            this.statusEl.setText(w.failed);
        }
    }

    private backRow(): WindowRow {
        return { command: { id: BACK_ROW, name: this.t.pluginMenu.window.back, icon: 'arrow-left', stays: true, callback: () => this.goBack() } };
    }

    /** From a page that could not be shown: the one before, else the favourites, which need nothing of what is open. */
    private wayOut(): WindowRow {
        const to = this.before.at(-1)?.page ?? 'favourites';
        const name = this.t.pluginMenu.window.backTo.replace('{page}', () => pageName(this.model, to));
        return { command: { id: 'page-out', name, icon: 'arrow-left', stays: true, callback: () => { if (this.before.length > 0) this.goBack(); else this.show(to, null); } } };
    }

    private drawResults(query: string): void {
        const cp = this.t.modals.commandPicker;
        const enabled = (feature: FeatureId): boolean => isFeatureEnabled(this.plugin.settings, feature);
        this.search ??= prepareActionSearch(this.model);
        const ctx = this.requirements();
        const { parts, named, off } = searchActions(this.search, query, prepareFuzzySearch(query),
            (c) => (c.contextItem === true || c.jobItem === true || (!c.otherKind && checkLeaf(c, ctx, this.t).met)) && (c.ai?.need() ?? null) === null);
        const { rows, gone } = findSettings(this.t, query, enabled, named, off);
        const settings = (want: (r: SettingsRow) => boolean): WindowRow[] => rows.filter(want).map((r) => ({ command: this.settingsCommand(r) }));
        const all: Record<SearchPart, readonly WindowRow[]> = {
            ...parts,
            off: [...parts.off.map((r) => ({ ...r, command: offCommand(this.model, r.command) })), ...settings((r) => r.off !== null)],
            settings: [...settings((r) => !r.off && r.titled), ...parts.settings, ...settings((r) => !r.off && !r.titled)],
        };
        const title: Record<SearchPart, string | null> = { ready: null, notReady: cp.partNotReady, off: cp.partOff, settings: cp.categorySettings };
        this.drawParts(SEARCH_PARTS.filter((p) => all[p].length > 0).map((p) => ({ title: title[p], rows: all[p] })));
        if (gone.length > 0) this.drawGone(gone);
        else if (this.drawn.length === 0) this.listEl.createDiv({ cls: 'suggestion-empty', text: cp.noMatch.replace('{query}', () => query) });
    }

    private settingsCommand(found: SettingsRow): PickerCommand {
        const cp = this.t.modals.commandPicker;
        const { off } = found;
        const s = this.t.settingsSearch;
        return {
            id: `settings:${found.id}`, icon: off ? 'power' : 'settings', contextItem: true,
            name: off ? s.inOff.replace('{section}', found.title) : found.title,
            description: off ? s.offDesc.replace('{feature}', this.t.features[off].label) : found.text ?? cp.opensSettings,
            callback: () => {
                const action = off ? ACTIONS.find((a) => featureToActivate(a.id) === off) : undefined;
                if (action) new FeatureActivationModal(this.app, this.plugin, action.id).open();
                else openSettingsSection(this.plugin, found.id);
            },
        };
    }

    // ── Drawing ──────────────────────────────────────────────────────────────────────────

    private drawParts(parts: readonly WindowPart[]): void {
        const ctx = this.requirements();
        const stars = new Set(favouriteIds(this.plugin.settings));
        for (const part of parts) {
            const into = this.drawPart(part.title);
            if (part.text) into.createDiv({ cls: 'ai-organiser-picker-text', text: part.text });
            for (const row of part.rows) this.drawRow(row, `${part.title ?? ''}|${row.command.id}`, into, ctx, stars);
        }
    }

    /** A part of the list, named by its heading. The heading is no row: the arrow keys pass it. */
    private drawPart(title: string | null): HTMLElement {
        const part = this.listEl.createDiv({ cls: 'ai-organiser-picker-part', attr: { role: 'rowgroup' } });
        if (title === null) return part;
        const id = `picker-part-${this.listEl.childElementCount}`;
        part.setAttribute('aria-labelledby', id);
        part.createDiv({ cls: 'ai-organiser-picker-part-title', text: title, attr: { id, role: 'presentation' } });
        return part;
    }

    private drawRow(row: WindowRow, key: string, into: HTMLElement, ctx: RequirementContext, stars: ReadonlySet<string>): void {
        const at = this.drawn.length;
        const c = row.command;
        const el = into.createDiv({ cls: 'suggestion-item ai-organiser-command-picker-item', attr: { role: 'row' } });
        el.dataset.row = c.id;
        const cell = el.createDiv({ cls: 'ai-organiser-command-picker-cell', attr: { role: 'gridcell', id: `picker-cell-${at}`, ...(row.star ? {} : { 'aria-colspan': '2' }) } });
        setIcon(cell.createEl('span', { cls: 'ai-organiser-command-picker-icon', attr: { 'aria-hidden': 'true' } }), c.icon);
        const text = cell.createDiv({ cls: 'ai-organiser-command-picker-text' });
        text.createEl('span', { text: c.name, cls: 'ai-organiser-command-picker-name' });
        const state = this.stateOf(c, ctx);
        if (state) {
            const chip = text.createEl('span', { cls: 'ai-organiser-command-picker-requires' });
            chip.toggleClass('ai-organiser-picker-chip-off', c.featureOff === true);
            setIcon(chip.createEl('span', { cls: 'ai-organiser-command-picker-requires-icon', attr: { 'aria-hidden': 'true' } }), state.icon);
            chip.createEl('span', { text: state.text });
            if (state.reason) { chip.createEl('span', { cls: 'ai-organiser-visually-hidden', text: `. ${state.reason}` }); setTooltip(chip, state.reason); }
            if (state.gated) { el.addClass('is-gated'); cell.setAttribute('aria-disabled', 'true'); }
        }
        const description = c.featureOff ? c.description : c.ai?.need() ?? c.description;
        if (description) text.createEl('span', { text: description, cls: 'ai-organiser-command-picker-description' });
        if (row.from) cell.createEl('span', { cls: 'ai-organiser-command-picker-from', text: row.from });
        if (row.go) setIcon(cell.createEl('span', { cls: 'ai-organiser-command-picker-chevron', attr: { 'aria-hidden': 'true' } }), 'chevron-right');
        const star = row.star ? this.drawStar(el, row.star, c.name, at, stars.has(row.star)) : null;
        this.drawn.push({ row, key, el, name: cell, star });
        this.rowCleanups.push(
            listen(el, 'click', () => this.choose(at)),
            // A row that is drawn or scrolled under a resting mouse gets `mouseenter` too: only a real move chooses
            listen(el, 'mousemove', () => { if (this.active !== at || this.onStar) this.activate(at, false); }),
        );
    }

    private drawStar(rowEl: HTMLElement, id: string, name: string, at: number, on: boolean): HTMLElement {
        const cell = rowEl.createDiv({ cls: 'ai-organiser-command-picker-star-cell', attr: { role: 'gridcell' } });
        const star = cell.createEl('span', {
            cls: 'ai-organiser-command-picker-star',
            attr: { role: 'button', id: `picker-star-${at}`, 'aria-pressed': on ? 'true' : 'false', 'aria-label': this.t.pluginMenu.window.star.replace('{name}', () => name) },
        });
        setIcon(star, 'star');
        this.rowCleanups.push(listen(cell, 'click', (e) => { e.stopPropagation(); this.activate(at, true); this.toggleStar(id); this.takeFocusUnlessTyping(); }));
        return star;
    }

    /** What stands in the way, shown beside the name; null when nothing does. */
    private stateOf(c: PickerCommand, ctx: RequirementContext): { icon: string; text: string; reason?: string; gated: boolean } | null {
        const cp = this.t.modals.commandPicker;
        if (c.featureOff) return { icon: 'power', text: cp.chipFeatureOff, gated: false };
        const met = this.checked(c, ctx);
        if (!met.met) return { icon: met.chipIcon!, text: met.chipText!, reason: met.reason, gated: true };
        return c.otherKind && this.query.trim() ? { icon: 'file-question', text: cp.chipOtherKind, reason: cp.reasonOtherKind, gated: false } : null;
    }

    private checked(c: PickerCommand, ctx: RequirementContext): RequirementState {
        return c.contextItem || c.jobItem ? { met: true } : checkLeaf(c, ctx, this.t);
    }

    /** Settings that no longer exist, each with what became of it. No rows: there is nothing to choose. */
    private drawGone(gone: Translations['settingsSearch']['gone']): void {
        const part = this.drawPart(this.t.modals.commandPicker.partGone);
        for (const { was, now } of gone) {
            const note = part.createDiv({ cls: 'ai-organiser-picker-gone', attr: { role: 'row' } }).createDiv({ attr: { role: 'gridcell', 'aria-colspan': '2' } });
            note.createDiv({ cls: 'ai-organiser-command-picker-name', text: was });
            note.createDiv({ cls: 'ai-organiser-command-picker-description', text: now });
        }
    }

    private requirements(): RequirementContext {
        return this.context ??= this.askRequirements();
    }

    private askRequirements(): RequirementContext {
        return buildContext({
            activeFile: this.app.workspace.getActiveFile(),
            editor: this.app.workspace.activeEditor?.editor ?? null,
            hasMarkdownFiles: this.app.vault.getMarkdownFiles().length > 0,
            enableSemanticSearch: isFeatureEnabled(this.plugin.settings, 'semantic-search'),
            hasVectorStore: !!this.plugin.vectorStore,
            isMobile: Platform.isMobile,
        });
    }

    // ── The active cell and the keys ─────────────────────────────────────────────────────

    private toFirst(): void {
        this.active = 0;
        this.onStar = false;
    }

    private activate(at: number, star: boolean): void {
        this.active = Math.max(0, at);
        const now = this.drawn[this.active];
        this.onStar = star && now?.star != null;
        this.drawn.forEach((d, i) => {
            d.el.toggleClass('is-selected', i === this.active);
            d.star?.toggleClass('is-active', i === this.active && this.onStar);
        });
        const id = now ? (this.onStar ? now.star! : now.name).id : null;
        // On both, because the list has the focus on a phone or tablet
        for (const el of [this.inputEl, this.listEl]) {
            if (id) el.setAttribute('aria-activedescendant', id); else el.removeAttribute('aria-activedescendant');
        }
    }

    private scrollToActive(): void {
        // The first row brings its heading into view too
        if (this.active <= 1) this.listEl.scrollTop = 0;
        else this.drawn[this.active]?.el.scrollIntoView({ block: 'nearest' });
    }

    private onKey(e: KeyboardEvent): void {
        // Enter ends a word in some writing systems, and that is not a choice
        if (e.isComposing) return;
        const down = e.key === 'ArrowDown';
        if (down || e.key === 'ArrowUp') {
            e.preventDefault();
            if (e.altKey) this.nextPlace(down ? 1 : -1);
            else this.move(down ? 1 : -1);
        } else if (e.key === 'ArrowRight' && !this.onStar && this.caretAtEnd() && this.drawn[this.active]?.star) {
            e.preventDefault();
            this.activate(this.active, true);
        } else if (e.key === 'ArrowLeft' && this.onStar) {
            e.preventDefault();
            this.activate(this.active, false);
        } else if (e.key === 'Enter') {
            e.preventDefault();
            const star = this.onStar ? this.drawn[this.active]?.row.star : undefined;
            if (star) this.toggleStar(star); else this.choose(this.active);
        } else if (e.key === 'Escape') {
            e.preventDefault();
            this.close();
        }
    }

    /** Else the right arrow moves the caret, as in every text field. */
    private caretAtEnd(): boolean {
        const { selectionStart, selectionEnd, value } = this.inputEl;
        return selectionStart === selectionEnd && selectionEnd === value.length;
    }

    private move(by: number): void {
        const n = this.drawn.length;
        if (n === 0) return;
        this.activate((this.active + by + n) % n, false);
        this.scrollToActive();
    }

    private nextPlace(by: number): void {
        if (this.narrow) return;
        const from = this.page.startsWith('entry:') ? this.before.at(-1)?.page : this.page;
        const at = NAV_PAGES.findIndex(({ page }) => page === from);
        const n = NAV_PAGES.length;
        this.goTo(NAV_PAGES[at < 0 ? 0 : (at + by + n) % n].page, true);
    }

    private takeFocusUnlessTyping(): void {
        if (this.contentEl.ownerDocument.activeElement !== this.inputEl) this.takeFocus();
    }

    // ── Favourites ───────────────────────────────────────────────────────────────────────

    private toggleStar(id: string): void {
        const { settings } = this.plugin;
        const ids = favouriteIds(settings);
        const at = ids.indexOf(id);
        settings.pickerPinnedCommandIds = at < 0 ? withFavourite(ids, id) : withoutFavourite(ids, id);
        this.redraw();
        this.saving = this.saving.then(async () => {
            try { await saveSettingsData(this.plugin, settings); } catch (e) {
                logger.warn('UI', 'A favourite could not be saved', e);
                // Only this change is taken back, so one made after it stays
                const now = favouriteIds(settings);
                settings.pickerPinnedCommandIds = at < 0 ? withoutFavourite(now, id) : withFavourite(now, id, at);
                if (this.contentEl.isConnected && this.contentEl.childElementCount > 0) this.redraw();
                new Notice(this.t.pluginMenu.window.starFailed, 10000);
            }
        });
    }

    // ── Choosing ─────────────────────────────────────────────────────────────────────────

    private choose(at: number): void {
        const row = this.drawn[at]?.row;
        if (!row) return;
        const c = row.command;
        if (row.go) { this.active = at; this.goTo(row.go); this.takeFocusUnlessTyping(); return; }
        if (c.id === SETTINGS_ROW) { this.openSettings(); return; }
        if (c.stays) { this.run(c); this.takeFocusUnlessTyping(); return; }
        if (!c.featureOff) {
            // Asked again: another note may be open now, or the settings may have changed
            const state = this.checked(c, this.askRequirements());
            if (!state.met) { new Notice(state.reason!); return; }
            if (c.ai && c.ai.need() !== null) { this.close(); c.ai.open(); return; }
        }
        this.close();
        this.run(c);
    }

    private run(c: PickerCommand): void {
        const failed = (e: unknown): void => { logger.error('UI', 'Command error:', e); new Notice(this.t.messages.failedToGenerate, 6000); };
        try {
            const result = c.callback();
            if (result instanceof Promise) result.catch(failed);
        } catch (e) { failed(e); }
    }
}
