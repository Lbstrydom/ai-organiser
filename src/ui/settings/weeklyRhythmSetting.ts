import { Notice, Setting } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { filingFeedActive, noteFilingOn } from '../../services/filing/filingGate';
import { countDatedNotes } from '../../services/rhythm/rhythmGate';
import { pathExcluder, protectedTester } from '../../services/process/waitingSources';
import { validatePeopleFolder } from '../../services/rhythm/personNotes';
import { reloadSelf } from '../../services/pluginLifecycle';
import { plural } from '../../utils/plural';
import { logger } from '../../utils/logger';

/**
 * "Weekly review, return dates and agendas": one switch, drawn by each feature that fills an inbox (next to "Help me file notes"), so the person
 * finds it wherever they are. It is the same setting everywhere; with none of those features on, the rhythm does not exist and it is not drawn.
 * A change shows the plugin's reload prompt in the row (the command is added at load); the page reads again at once. Switching off with return
 * dates on notes that will no longer come back says how many; the dates stay in the notes.
 */
export function renderWeeklyRhythmSetting(el: HTMLElement, plugin: AIOrganiserPlugin, onChange?: () => void): void {
    if (!filingFeedActive(plugin.settings)) return;
    const t = plugin.t;
    const setting = new Setting(el)
        .setName(t.rhythm.settingName)
        .setDesc(t.rhythm.settingDesc);
    const prompt = setting.descEl.createDiv({ cls: 'ai-organiser-reload-pending', attr: { role: 'status' } });
    const showReload = (): void => {
        prompt.empty();
        prompt.createDiv({ cls: 'setting-item-description', text: t.features.reloadPending });
        const button = prompt.createEl('button', { cls: 'mod-cta', text: t.features.reloadNow });
        let reloading = false;
        button.addEventListener('click', () => {
            if (reloading) return;
            reloading = true;
            const failed = formatGuidance(describeError(t, 'features-reload-failed'));
            if (reloadSelf(plugin.app, plugin.manifest.id, failed, () => { reloading = false; }).ok) return;
            reloading = false;
            new Notice(formatGuidance(describeError(t, 'features-reload-unsupported')), 8000);
        });
    };
    if (plugin.featureReloadPending) showReload();
    setting.addToggle((tg) => tg.setValue(plugin.settings.weeklyRhythm).onChange(async (value) => {
        const before = plugin.settings.weeklyRhythm;
        // The rollback below sets the toggle back, which can call this again: nothing to do when it already is what was asked.
        if (value === before) return;
        plugin.settings.weeklyRhythm = value;
        try {
            await plugin.saveSettings();
        } catch (e) {
            // Not saved: the running plugin goes back to what is on disk, and the switch is drawn as it was.
            logger.warn('Rhythm', 'The switch could not be saved', e);
            plugin.settings.weeklyRhythm = before;
            tg.setValue(before);
            new Notice(formatGuidance(describeError(t, 'filing-failed')), 8000);
            return;
        }
        plugin.waitingStore?.request({ immediate: true });
        plugin.app.workspace.updateOptions();
        if (!value) {
            const { vault, metadataCache } = plugin.app;
            const files = vault.getMarkdownFiles().map((f) => ({ path: f.path, frontmatter: metadataCache.getFileCache(f)?.frontmatter as Record<string, unknown> | undefined }));
            const excluded = pathExcluder(plugin);
            const isProtected = protectedTester(plugin);
            const n = countDatedNotes(files, plugin.settings.sweepInboxFolders, noteFilingOn(plugin.settings), (path) => !excluded(path) || isProtected(path));
            if (n > 0) new Notice(plural(t.rhythm.switchedOff, n), 10000);
        }
        plugin.featureReloadPending = true;
        showReload();
        onChange?.();
    }));
    if (plugin.settings.weeklyRhythm) renderPeopleFolderSetting(el, plugin);
}

/** The folder with a note for each person, below the switch and only while it is on. A folder that cannot hold them is said and not saved. */
function renderPeopleFolderSetting(el: HTMLElement, plugin: AIOrganiserPlugin): void {
    const t = plugin.t;
    const exists = (path: string): boolean => (plugin.app.vault.getAbstractFileByPath(path) as { children?: unknown } | null)?.children !== undefined;
    new Setting(el)
        .setName(t.rhythm.peopleFolderName)
        .setDesc(`${t.rhythm.peopleFolderDesc} ${t.rhythm.linkEarlierSetting}`)
        .addText((text) => {
            text.setPlaceholder('People').setValue(plugin.settings.peopleNotesFolder).onChange(async (value) => {
                // Typing goes through half-written names: only a complete folder that can hold the notes is saved; the reason is said when the field is left.
                const checked = validatePeopleFolder(value, plugin.settings, exists);
                if (!checked.ok) return;
                const before = plugin.settings.peopleNotesFolder;
                if (checked.value === before) return;
                plugin.settings.peopleNotesFolder = checked.value;
                try {
                    await plugin.saveSettings();
                } catch (e) {
                    logger.warn('Rhythm', 'The people folder could not be saved', e);
                    plugin.settings.peopleNotesFolder = before;
                    text.setValue(before);
                    new Notice(formatGuidance(describeError(t, 'filing-failed')), 8000);
                }
            });
            text.inputEl.addEventListener('blur', () => {
                const checked = validatePeopleFolder(text.getValue(), plugin.settings, exists);
                if (checked.ok) return;
                new Notice(formatGuidance(describeError(t, checked.error)), 6000);
                text.setValue(plugin.settings.peopleNotesFolder);
            });
        });
}
