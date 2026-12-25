/**
 * The search of the settings: every row of the features that are on, by its own name; every feature that is off; and what the app decides itself now.
 * The rows are read from the sections themselves, drawn once outside the page at the first letter and kept until a feature is switched.
 */
import { FEATURE_BY_ID, type FeatureId } from '../../core/features';
import { SETTINGS_PAGES, sectionsOf, type SettingsPageId } from '../../core/settingsPlaces';
import type AIOrganiserPlugin from '../../main';
import { isFeatureEnabled } from '../../services/featureService';
import { WANT_IDS, WANTS } from '../../services/wants';
import { logger } from '../../utils/logger';
import type { AIOrganiserSettingTab } from './AIOrganiserSettingTab';
import { sectionTexts } from './sectionTexts';
import { drawDoor, drawSection } from './settingsParts';
import { findLines, goneLines, namesBefore, type SearchEntry } from './settingsSearch';
import { SETTINGS_SECTIONS } from './settingsSections';

export interface Place { page: SettingsPageId; section?: string; row?: string; feature?: FeatureId }
type Entry = SearchEntry & Place;

const FIRST_LINES = 12;

/** Every place that a search can lead to. */
export async function settingsIndex(plugin: AIOrganiserPlugin, tab: AIOrganiserSettingTab, doc: Document): Promise<Entry[]> {
    const { t, settings } = plugin;
    const entries: Entry[] = [];
    for (const page of SETTINGS_PAGES) {
        const { name, desc } = t.settingsPages.pages[page.id];
        entries.push({ name, where: '', texts: [desc], page: page.id });
        for (const id of sectionsOf(page)) {
            const feature = page.cards.find((card) => card.sections.includes(id))?.feature;
            if (feature && !isFeatureEnabled(settings, feature)) continue;
            const title = SETTINGS_SECTIONS[id].title(t);
            const where = [name, feature ? t.features[feature].label : title].join(' › ');
            const seen = new Set<string>();
            const add = (row: string, texts: string[]): void => {
                if (!row || seen.has(row)) return;
                seen.add(row);
                entries.push({ name: row, where, texts: [title, namesBefore(t.settingsSearch.renamed, row), ...texts], page: page.id, section: id, row, feature });
            };
            // Not drawn a second time: it looks up every key and draws nothing before that.
            if (id === 'your-ai') { for (const job of Object.values(t.aiJobs.names)) add(job, []); continue; }
            // A section with the name of its feature is found once, as the feature.
            if (!feature || title !== t.features[feature].label && page.cards.some((card) => card.sections.length > 1 && card.sections.includes(id))) entries.push({ name: title, where: name, texts: [namesBefore(t.settingsSearch.renamed, title)], page: page.id, section: id, feature });
            const el = await drawSection(plugin, tab, doc.createElement('div'), id, false);
            for (const row of Array.from(el.querySelectorAll('.setting-item'))) {
                add(row.querySelector('.setting-item-name')?.textContent?.trim() ?? '', [row.querySelector('.setting-item-description')?.textContent ?? '']);
            }
        }
        for (const { feature, sections } of page.cards) {
            const off = !isFeatureEnabled(settings, feature);
            const { label, desc: does } = t.features[feature];
            const wants = WANT_IDS.filter((id) => WANTS[id].features.includes(feature)).map((id) => t.settingsPages.wants.names[id]);
            // Its sections are not drawn: what they hold is read from the language file.
            const rows = off ? sections.flatMap((id) => { const found = sectionTexts(t, id); return found ? [found.title, ...found.texts.map((x) => `${x} ${namesBefore(t.settingsSearch.renamed, x)}`)] : []; }) : [];
            entries.push({ name: label, where: off ? `${name} · ${t.settingsPages.off}` : name, texts: [does, t.settingsSearch.oldNames[feature] ?? '', ...wants], loose: rows, page: page.id, feature });
        }
    }
    const provider = t.features[FEATURE_BY_ID.provider.id];
    entries.push({ name: provider.label, where: t.settingsPages.pages['your-ai'].name, texts: [provider.desc], page: 'your-ai', section: 'ai-provider' });
    return entries;
}

export class SettingsFinder {
    private query = '';
    private index: Promise<Entry[]> | null = null;
    private timer: number | null = null;

    constructor(private readonly plugin: AIOrganiserPlugin, private readonly tab: AIOrganiserSettingTab) {}

    /** The rows can have changed: read them again at the next letter. */
    forget(): void {
        this.index = null;
    }

    end(): void {
        this.query = '';
        this.forget();
    }

    draw(el: HTMLElement, body: HTMLElement): void {
        const t = this.plugin.t.settingsSearch;
        const input = el.createEl('input', { type: 'search', cls: 'ai-organiser-settings-search-input', attr: { placeholder: t.placeholder, 'aria-label': t.label } });
        input.value = this.query;
        const status = el.createDiv({ cls: 'ai-organiser-settings-search-status', attr: { role: 'status' } });
        const results = el.createDiv();
        input.addEventListener('input', () => {
            this.query = input.value;
            if (this.timer !== null) window.clearTimeout(this.timer);
            this.timer = window.setTimeout(() => { this.timer = null; void this.show(results, status, body); }, 150);
        });
        if (this.query) void this.show(results, status, body);
    }

    private async show(el: HTMLElement, status: HTMLElement, body: HTMLElement, all = false): Promise<void> {
        const query = this.query.trim();
        if (!query) {
            el.empty();
            status.setText('');
            body.removeClass('ai-organiser-hidden');
            return;
        }
        this.index ??= settingsIndex(this.plugin, this.tab, el.ownerDocument);
        const reading = this.index;
        const index = await reading.catch((error: unknown) => {
            logger.error('Settings', 'The settings could not be read for the search', error);
            // The next letter tries again.
            if (this.index === reading) this.index = null;
            return null;
        });
        // Newer letters, or another page: that search draws itself.
        if (query !== this.query.trim() || !el.isConnected) return;
        if (!index) { status.setText(this.plugin.t.yourAi.unreadable); return; }
        const t = this.plugin.t.settingsSearch;
        const { lines, named } = findLines(index, query, t.synonyms);
        const gone = goneLines(t.gone, query, named);
        el.empty();
        body.toggleClass('ai-organiser-hidden', lines.length + gone.length > 0);
        status.setText(lines.length + gone.length === 0 ? t.noMatch.replace('{query}', query) : t.found.replace('{n}', String(lines.length + gone.length)));
        const doors = el.createDiv({ cls: 'ai-organiser-settings-doors' });
        for (const line of all ? lines : lines.slice(0, FIRST_LINES)) drawDoor(doors, { name: line.name, desc: line.where, go: () => this.tab.goTo(line) });
        if (!all && lines.length > FIRST_LINES) {
            const more = el.createEl('button', { text: t.showAll.replace('{n}', String(lines.length)), attr: { type: 'button' } });
            more.addEventListener('click', () => void this.show(el, status, body, true).then(() => el.querySelectorAll<HTMLElement>('button')[FIRST_LINES]?.focus()));
        }
        for (const { was, now } of gone) {
            const line = el.createDiv({ cls: 'ai-organiser-settings-gone' });
            line.createDiv({ text: was, cls: 'ai-organiser-settings-door-name' });
            line.createDiv({ text: now, cls: 'ai-organiser-settings-door-desc' });
        }
    }
}
