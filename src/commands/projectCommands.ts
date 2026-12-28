/**
 * Project commands: adopt a note as a project (one reviewed edit) and open a project through the shared picker.
 * Registered only while a project consumer is enabled (see `projectServiceActive`), so with none enabled nothing is added.
 */
import { actionIcon, actionName } from '../core/actionRegistry';
import { Notice, TFile } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { getProjectService } from '../services/projects/projectService';
import { ProjectPickerModal } from '../ui/components/ProjectPicker';
import { showGuidance } from '../ui/utils/guidanceNotice';

/** Make this note a project, by the one reviewed insertion of the project service. */
export function adoptAsProject(plugin: AIOrganiserPlugin, file: TFile): Promise<void> {
    const service = getProjectService(plugin);
    if (!service) { showGuidance(plugin, 'unknown'); return Promise.resolve(); }
    return service.adoptProject(file.path).then((res) => {
        if (res.ok) {
            const { notePath, replacedMark } = res.value;
            const text = replacedMark
                ? plugin.t.projects.adoptedReplacedMarkNotice.replace('{path}', notePath).replace('{mark}', replacedMark)
                : plugin.t.projects.adoptedNotice.replace('{path}', notePath);
            new Notice(text, 6000);
        }
        // A reviewer who declines the edit is not an error to shout about.
        else if (res.error !== 'rejected') showGuidance(plugin, res.error);
    });
}

export function registerProjectCommands(plugin: AIOrganiserPlugin): void {
    const t = plugin.t;
    plugin.addCommand({
        id: 'adopt-project',
        name: actionName(t, 'adopt-project'),
        icon: actionIcon('adopt-project'),
        callback: () => {
            const file = plugin.app.workspace.getActiveFile();
            if (getProjectService(plugin) && (!file || file.extension !== 'md')) { new Notice(t.projects.noActiveNote, 5000); return; }
            if (file) void adoptAsProject(plugin, file); else showGuidance(plugin, 'unknown');
        },
    });
    plugin.addCommand({
        id: 'open-project',
        name: actionName(t, 'open-project'),
        icon: actionIcon('open-project'),
        callback: () => {
            const service = getProjectService(plugin);
            if (!service) { showGuidance(plugin, 'unknown'); return; }
            const index = service.index();
            new ProjectPickerModal(plugin.app, {
                plugin,
                projects: index.projects.filter((p) => !index.duplicates.has(p.aioId)),
                duplicateCount: index.duplicates.size,
                unadoptedCount: index.unadopted.length,
                onChoose: (project) => {
                    const target = plugin.app.vault.getAbstractFileByPath(project.notePath);
                    if (target instanceof TFile) void plugin.app.workspace.getLeaf(false).openFile(target);
                },
            }).open();
        },
    });
}
