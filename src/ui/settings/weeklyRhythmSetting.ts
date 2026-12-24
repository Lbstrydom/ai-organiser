import { Notice, Setting } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { filingFeedActive, noteFilingOn } from '../../services/filing/filingGate';
import { countDatedNotes } from '../../services/rhythm/rhythmGate';
import { pathExcluder, protectedTester } from '../../services/process/waitingSources';
import { validatePeopleFolder } from '../../services/rhythm/personNotes';
import { changeLaterFolder, claimLaterDevice, emptyLaterFolder, laterFolderState, laterOwnership, laterRescueState } from '../../services/filing/laterFolder';
import { weeklyRhythmOn } from '../../services/rhythm/rhythmGate';
import { settingsPageReopener } from '../../utils/noticeUtils';
import { reloadSelf } from '../../services/pluginLifecycle';
import { plural } from '../../utils/plural';
import { logger } from '../../utils/logger';
import { saveSetting } from './saveSetting';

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
            if (reloadSelf(plugin.app, plugin.manifest.id, failed, () => { reloading = false; }, settingsPageReopener(plugin, button)).ok) return;
            reloading = false;
            new Notice(formatGuidance(describeError(t, 'features-reload-unsupported')), 8000);
        });
    };
    if (plugin.featureReloadPending) showReload();
    let drawingBack = false;
    setting.addToggle((tg) => tg.setValue(plugin.settings.weeklyRhythm).onChange(async (value) => {
        // Drawing the switch back below can call this again: nothing to do then.
        if (drawingBack) return;
        const saved = await saveSetting(plugin, 'weeklyRhythm', value);
        if (saved === 'failed') {
            // Not saved: the running plugin goes back to what is on disk, and the switch is drawn as it was.
            drawingBack = true;
            tg.setValue(plugin.settings.weeklyRhythm);
            drawingBack = false;
            new Notice(formatGuidance(describeError(t, 'setting-not-saved')), 8000);
        }
        if (saved !== 'saved') return;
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
    // Also while the switch is off but a folder is still set: notes may be waiting in it, and the way to bring them back is here.
    if (plugin.settings.weeklyRhythm || plugin.settings.laterFolder.trim() !== '') renderLaterFolderSetting(el, plugin);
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
                if (await saveSetting(plugin, 'peopleNotesFolder', checked.value) !== 'failed') return;
                text.setValue(plugin.settings.peopleNotesFolder);
                new Notice(formatGuidance(describeError(t, 'setting-not-saved')), 8000);
            });
            text.inputEl.addEventListener('blur', () => {
                const checked = validatePeopleFolder(text.getValue(), plugin.settings, exists);
                if (checked.ok) return;
                new Notice(formatGuidance(describeError(t, checked.error)), 6000);
                text.setValue(plugin.settings.peopleNotesFolder);
            });
        });
}

/** Make this computer the one that brings notes back; a failed save says so (the folder itself is already saved). */
async function claimWithNotice(plugin: AIOrganiserPlugin): Promise<void> {
    const r = await claimLaterDevice(plugin);
    if (!r.ok) new Notice(formatGuidance(describeError(plugin.t, r.error)), 8000);
}

/**
 * The Later folder, with what it is doing: why it is not used (the switch is off, or the check that fails), which computer brings notes back
 * (with Use this computer), and, while notes wait in it, the button that brings them all back whatever the switch says.
 */
function renderLaterFolderSetting(el: HTMLElement, plugin: AIOrganiserPlugin): void {
    const t = plugin.t;
    const status = el.createDiv({ cls: 'ai-organiser-later-folder-status' });
    const draw = (): void => {
        status.empty();
        const state = laterFolderState(plugin.settings);
        if ('off' in state) return;
        if (!state.ok) status.createDiv({ cls: 'setting-item-description', text: formatGuidance(describeError(t, state.code)), attr: { role: 'status' } });
        else if (!weeklyRhythmOn(plugin.settings)) status.createDiv({ cls: 'setting-item-description', text: t.rhythm.laterFolderOff, attr: { role: 'status' } });
        if (plugin.laterReturn?.isSyncUnsure()) status.createDiv({ cls: 'setting-item-description', text: t.rhythm.laterSyncUnsure, attr: { role: 'status' } });
        const owner = laterOwnership(plugin);
        if (state.ok) {
            const row = new Setting(status).setDesc(owner === 'this' ? t.rhythm.laterOwnerThis : owner === 'other' ? t.rhythm.laterOwnerOther : t.rhythm.laterOwnerNone);
            if (owner !== 'this') row.addButton((b) => b.setButtonText(t.rhythm.useThisComputer).onClick(() => {
                void claimWithNotice(plugin).then(draw);
            }));
        }
        const rescueState = laterRescueState(plugin);
        if (rescueState.count > 0) {
            if (rescueState.kind === 'blocked') status.createDiv({ cls: 'setting-item-description', text: formatGuidance(describeError(t, rescueState.code)), attr: { role: 'status' } });
            else if (rescueState.kind === 'ready') {
                const rescue = new Setting(status).setDesc(plural(t.rhythm.laterCount, rescueState.count));
                rescue.addButton((b) => b.setButtonText(t.rhythm.bringAllBack).onClick(() => {
                    b.setDisabled(true);
                    void emptyLaterFolder(plugin).then((out) => {
                        new Notice(plural(t.rhythm.emptiedDone, out.items.length) + (out.errors.length > 0 ? ` ${plural(t.rhythm.emptiedLeft, out.errors.length)} ${formatGuidance(describeError(t, out.errors[0].error))}` : ''), 10000);
                        plugin.waitingStore?.request({ immediate: true });
                        draw();
                    }).catch((e: unknown) => {
                        logger.error('Filing', 'The Later folder could not be emptied', e);
                        b.setDisabled(false);
                        new Notice(formatGuidance(describeError(t, 'filing-failed')), 8000);
                    });
                }));
            }
        }
    };
    new Setting(el)
        .setName(t.rhythm.laterFolderName)
        .setDesc(t.rhythm.laterFolderDesc)
        .addText((text) => {
            text.setPlaceholder(t.rhythm.laterFolderPlaceholder).setValue(plugin.settings.laterFolder);
            // Saved when the person is done (leaves the field or presses Enter), not on every keystroke.
            const commit = async (): Promise<void> => {
                const out = await changeLaterFolder(plugin, text.getValue(), (v) => saveSetting(plugin, 'laterFolder', v));
                if (out.kind === 'not-empty') new Notice(plural(t.rhythm.laterFolderNotEmpty, out.count).replace('{folder}', out.folder), 8000);
                else if (out.kind === 'invalid') new Notice(formatGuidance(describeError(t, out.code)), 6000);
                else if (out.kind === 'failed') new Notice(formatGuidance(describeError(t, 'setting-not-saved')), 8000);
                else if (out.kind === 'saved' && out.claimFailed) new Notice(formatGuidance(describeError(t, 'later-claim-failed')), 8000);
                if (out.kind !== 'saved' && out.kind !== 'unchanged') text.setValue(plugin.settings.laterFolder);
                draw();
            };
            text.inputEl.addEventListener('blur', () => { void commit(); });
            text.inputEl.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Enter') text.inputEl.blur(); });
        });
    el.appendChild(status);
    draw();
}
