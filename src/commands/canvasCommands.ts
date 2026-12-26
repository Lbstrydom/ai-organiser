import { toModelText } from '../utils/excalidrawContent';
import { actionName } from '../core/actionRegistry';
import { Notice, Platform } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { RAGService } from '../services/ragService';
import { isFeatureEnabled } from '../services/featureService';
import { pluginContext } from '../services/llmFacade';
import { buildInvestigationBoard } from '../services/canvas/investigationBoard';
import { buildContextBoard } from '../services/canvas/contextBoard';
import { buildClusterBoard } from '../services/canvas/clusterBoard';
import { getCanvasOutputFullPath } from '../core/settings';
import { withBusyIndicator } from '../utils/busyIndicator';
import { withStoppableProgress } from '../services/progress';
import { extractTagsFromCache } from '../utils/tagUtils';
import { TagPickerModal } from '../ui/modals/TagPickerModal';
import { FolderScopePickerModal } from '../ui/modals/FolderScopePickerModal';

function resolveCanvasLanguage(plugin: AIOrganiserPlugin): string {
    return plugin.settings.summaryLanguage || 'English';
}

/** Get the folder path of the current note, or fallback to settings default */
export function getCurrentNoteFolder(plugin: AIOrganiserPlugin): string {
    const file = plugin.app.workspace.getActiveFile();
    // The vault root is not in the folder list, so it cannot be the one that is chosen beforehand.
    if (file?.parent && file.parent.path !== '/' && file.parent.path !== '') {
        return file.parent.path;
    }
    return getCanvasOutputFullPath(plugin.settings);
}

export function registerCanvasCommands(plugin: AIOrganiserPlugin) {
    plugin.addCommand({
        id: 'build-investigation-canvas',
        name: actionName(plugin.t, 'build-investigation-canvas'),
        icon: 'network',
        callback: async () => {
            if (Platform.isMobile) {
                new Notice(plugin.t.canvas.desktopOnly);
                return;
            }

            if (!isFeatureEnabled(plugin.settings, 'semantic-search') || !plugin.vectorStore) {
                new Notice(plugin.t.canvas.requiresSemanticSearch);
                return;
            }

            const file = plugin.app.workspace.getActiveFile();
            if (!file) {
                new Notice(plugin.t.messages.openNote);
                return;
            }

            const content = toModelText(await plugin.app.vault.read(file), file.path);
            if (!content.trim()) {
                new Notice(plugin.t.canvas.emptyNote);
                return;
            }

            const ragService = new RAGService(
                plugin.vectorStore,
                plugin.settings,
                plugin.embeddingService
            );

            // Show folder picker with current note's folder as default
            const defaultFolder = getCurrentNoteFolder(plugin);
            const folderPicker = new FolderScopePickerModal(plugin.app, plugin, {
                title: plugin.t.canvas.chooseFolder,
                description: plugin.t.canvas.chooseFolderDesc,
                defaultFolder,
                allowSkip: false,
                allowNewFolder: true,
                confirmButtonText: plugin.t.canvas.chooseFolder,
                onSelect: (selectedFolder) => { void (async () => {
                    const canvasFolder = selectedFolder || defaultFolder;

                    type Phase = 'gathering' | 'labeling' | 'building' | 'raw';
                    const tp = plugin.t.progress;
                    const r = await withStoppableProgress<Awaited<ReturnType<typeof buildInvestigationBoard>>, Phase>(
                        {
                            plugin,
                            initialPhase: { key: 'gathering' },
                            resolvePhase: (p) => {
                                if (p.key === 'raw' && typeof p.params?.text === 'string') return p.params.text;
                                return tp.canvas[p.key as 'gathering' | 'labeling' | 'building'];
                            },
                        },
                        async (reporter) => {
                            return buildInvestigationBoard(plugin.app, ragService, pluginContext(plugin), {
                                file,
                                content,
                                maxRelated: plugin.settings.relatedNotesCount || 15,
                                enableEdgeLabels: plugin.settings.canvasEnableEdgeLabels,
                                canvasFolder,
                                openAfterCreate: plugin.settings.canvasOpenAfterCreate,
                                language: resolveCanvasLanguage(plugin),
                                edgeLabelStrings: {
                                    closelyRelated: plugin.t.canvas.edgeCloselyRelated,
                                    related: plugin.t.canvas.edgeRelated,
                                    looselyRelated: plugin.t.canvas.edgeLooselyRelated,
                                },
                                progressStrings: {
                                    findingRelated: plugin.t.canvas.progressFindingRelated,
                                    labeling: plugin.t.canvas.progressLabelingRelationships,
                                    building: plugin.t.canvas.progressBuildingCanvas,
                                },
                                onProgress: (phase: string) => reporter.setPhase({ key: 'raw', params: { text: phase } }),
                                signal: reporter.signal,
                            });
                        },
                    );
                    if (!r.ok) return;

                    const result = r.value;
                    if (result.success) {
                        new Notice(plugin.t.canvas.created);
                        return;
                    }
                    if (result.errorCode === 'no-related-notes') {
                        new Notice(plugin.t.canvas.noRelatedNotes);
                        return;
                    }
                    new Notice(result.error || plugin.t.canvas.creationFailed);
                })(); }
            });
            folderPicker.open();
        }
    });

    plugin.addCommand({
        id: 'build-context-canvas',
        name: actionName(plugin.t, 'build-context-canvas'),
        icon: 'git-branch',
        callback: async () => {
            if (Platform.isMobile) {
                new Notice(plugin.t.canvas.desktopOnly);
                return;
            }

            const file = plugin.app.workspace.getActiveFile();
            if (!file) {
                new Notice(plugin.t.messages.openNote);
                return;
            }

            const content = await plugin.app.vault.read(file);
            if (!content.trim()) {
                new Notice(plugin.t.canvas.emptyNote);
                return;
            }

            // Show folder picker with current note's folder as default
            const defaultFolder = getCurrentNoteFolder(plugin);
            const folderPicker = new FolderScopePickerModal(plugin.app, plugin, {
                title: plugin.t.canvas.chooseFolder,
                description: plugin.t.canvas.chooseFolderDesc,
                defaultFolder,
                allowSkip: false,
                allowNewFolder: true,
                confirmButtonText: plugin.t.canvas.chooseFolder,
                onSelect: (selectedFolder) => { void (async () => {
                    const canvasFolder = selectedFolder || defaultFolder;

                    try {
                        const result = await withBusyIndicator(plugin, () =>
                            buildContextBoard(plugin.app, {
                                file,
                                content,
                                canvasFolder,
                                openAfterCreate: plugin.settings.canvasOpenAfterCreate
                            })
                        );

                        if (result.success) {
                            new Notice(plugin.t.canvas.created);
                            return;
                        }

                        if (result.errorCode === 'no-sources-detected') {
                            new Notice(plugin.t.canvas.noSourcesDetected);
                            return;
                        }

                        new Notice(result.error || plugin.t.canvas.creationFailed);
                    } catch {
                        new Notice(plugin.t.canvas.creationFailed);
                    }
                })(); }
            });
            folderPicker.open();
        }
    });

    plugin.addCommand({
        id: 'build-cluster-canvas',
        name: actionName(plugin.t, 'build-cluster-canvas'),
        icon: 'boxes',
        callback: () => {
            if (Platform.isMobile) {
                new Notice(plugin.t.canvas.desktopOnly);
                return;
            }

            const modal = new TagPickerModal(plugin.app, plugin.t, (tag) => {
                const files = getFilesWithTag(plugin, tag);

                // Show folder picker - default to current note folder or settings default
                const defaultFolder = getCurrentNoteFolder(plugin);
                const folderPicker = new FolderScopePickerModal(plugin.app, plugin, {
                    title: plugin.t.canvas.chooseFolder,
                    description: plugin.t.canvas.chooseFolderDesc,
                    defaultFolder,
                    allowSkip: false,
                    allowNewFolder: true,
                    confirmButtonText: plugin.t.canvas.chooseFolder,
                    onSelect: (selectedFolder) => { void (async () => {
                        const canvasFolder = selectedFolder || defaultFolder;

                        type Phase = 'gathering' | 'building';
                        const tp = plugin.t.progress;
                        const r = await withStoppableProgress<Awaited<ReturnType<typeof buildClusterBoard>>, Phase>(
                            {
                                plugin,
                                initialPhase: { key: 'gathering' },
                                resolvePhase: (p) => tp.canvas[p.key],
                            },
                            async (reporter) => {
                                reporter.setPhase({ key: 'building' });
                                return buildClusterBoard(plugin.app, pluginContext(plugin), {
                                    tag,
                                    files,
                                    canvasFolder,
                                    openAfterCreate: plugin.settings.canvasOpenAfterCreate,
                                    useLLMClustering: plugin.settings.canvasUseLLMClustering,
                                    language: resolveCanvasLanguage(plugin),
                                    signal: reporter.signal,
                                });
                            },
                        );
                        if (!r.ok) return;

                        const result = r.value;
                        if (result.success) {
                            new Notice(plugin.t.canvas.created);
                            return;
                        }
                        if (result.errorCode === 'no-notes-with-tag') {
                            new Notice(plugin.t.canvas.noNotesWithTag);
                            return;
                        }
                        new Notice(result.error || plugin.t.canvas.creationFailed);
                    })(); }
                });
                folderPicker.open();
            });

            modal.open();
        }
    });
}

function getFilesWithTag(plugin: AIOrganiserPlugin, tag: string) {
    const files = plugin.app.vault.getMarkdownFiles();
    const matchTag = tag.startsWith('#') ? tag.substring(1) : tag;

    return files.filter(file => {
        const cache = plugin.app.metadataCache.getFileCache(file);
        const tags = extractTagsFromCache(cache);
        return tags.some((value: string) => {
            const clean = value.startsWith('#') ? value.substring(1) : value;
            return clean === matchTag || clean.startsWith(`${matchTag}/`);
        });
    });
}
