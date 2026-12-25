import { App, ButtonComponent, FuzzySuggestModal, Setting } from 'obsidian';
import { favouriteIds } from '../../core/favourites';
import { changeFavourites, toggleFavourite } from '../changeFavourites';
import { ACTION_BY_ID, actionName } from '../../core/actionRegistry';
import { actionChoices } from '../fullWindow/windowModel';
import { BaseSettingSection } from './BaseSettingSection';

type Choice = ReturnType<typeof actionChoices>[number];

/** The person's favourites: the same list as the stars in the full window. */
export class QuickCommandsSettingsSection extends BaseSettingSection {
    display(): void {
        const t = this.plugin.t.settings.interface;
        // h2 is CSS-hidden inside a sub-collapsible (the summary is the header);
        // the Setting below supplies the visible name + description.
        this.createSectionHeader(t.pinnedTitle, 'star', 2);
        new Setting(this.containerEl).setName(t.pinnedTitle).setDesc(t.pinnedDesc);
        this.renderList(this.containerEl.createDiv({ cls: 'ai-organiser-pinned-list' }));
    }

    private renderList(host: HTMLElement): void {
        host.empty();
        const t = this.plugin.t.settings.interface;
        const { settings } = this.plugin;
        const redraw = (): void => this.renderList(host);
        /** A star may have been set in the full window meanwhile: nothing is done twice */
        const toggle = (id: string, on: boolean): void => { if (favouriteIds(settings).includes(id) === on) redraw(); else void toggleFavourite(this.plugin, id, redraw); };
        const ids = favouriteIds(settings);

        // One whose own setting is off now still has its row, so that it can be removed. Only an action that no longer exists has none.
        const known = ids.filter((id) => ACTION_BY_ID.has(id));
        if (known.length === 0) host.createDiv({ cls: 'ai-organiser-pinned-empty', text: t.pinnedEmpty });
        else {
            const rows = host.createDiv({ cls: 'ai-organiser-pinned-rows' });
            for (const id of known) {
                const name = actionName(this.plugin.t, id);
                const row = rows.createDiv({ cls: 'ai-organiser-pinned-row' });
                row.createSpan({ cls: 'ai-organiser-pinned-row-name', text: name });
                row.createEl('button', { cls: 'ai-organiser-pinned-row-remove', text: '×', attr: { type: 'button', 'aria-label': t.pinnedRemoveAria.replace('{name}', () => name) } })
                    .addEventListener('click', () => toggle(id, false));
            }
        }

        const actions = host.createDiv({ cls: 'ai-organiser-pinned-actions' });
        new ButtonComponent(actions).setButtonText(t.pinnedAddButton).onClick(() => {
            const free = actionChoices(this.plugin.t, settings).filter((a) => !ids.includes(a.id));
            new FavouriteChooser(this.plugin.app, free, t.pinnedPickerPlaceholder, ({ id }) => toggle(id, true)).open();
        });
        if (known.length > 0) new ButtonComponent(actions).setButtonText(t.pinnedResetButton).onClick(() => { void changeFavourites(this.plugin, (now) => now.filter((id) => !ACTION_BY_ID.has(id)), redraw); });
    }
}

class FavouriteChooser extends FuzzySuggestModal<Choice> {
    constructor(app: App, private readonly choices: Choice[], placeholder: string, private readonly onPick: (choice: Choice) => void) {
        super(app);
        this.setPlaceholder(placeholder);
    }

    getItems(): Choice[] { return this.choices; }
    getItemText(item: Choice): string { return item.name; }
    onChooseItem(item: Choice): void { this.onPick(item); }
}
