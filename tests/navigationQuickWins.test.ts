/**
 * The actions follow the registration gates of their commands, take their names from one place, and "Tag selected" works on a real multi-selection.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { TFile, TFolder } from 'obsidian';
import { listedActions, windowOf } from './helpers/windowFixtures';
import { en } from '../src/i18n/en';
import type { FeatureId } from '../src/core/features';
import { selectedMarkdownFiles, registerGenerateCommands } from '../src/commands/generateCommands';
import { filesTarget, menuProviders, type MenuTarget } from '../src/ui/pluginMenu';

const current = listedActions(windowOf());

describe('actions of the computer only', () => {
    it('are the canvas boards, the OneDrive actions, Resume offload, the live pack, Import from Claude and what reads the Plaud program or a computer folder', () => {
        // An action behind its own setting is listed only as that setting starts out (all off).
        expect(current.filter((c) => c.platform === 'desktop').map((c) => c.id).sort()).toEqual([
            'build-cluster-canvas', 'build-context-canvas', 'build-investigation-canvas', 'check-plaud-recordings', 'import-from-claude', 'import-meeting-transcript', 'import-plaud-meetings',
            'insert-onedrive-link', 'name-meeting-speakers', 'refresh-ai-live-pack', 'refresh-onedrive-embed', 'regenerate-meeting-summary', 'resume-offload',
        ]);
    });
});

describe('actions follow the registration gates of their commands', () => {
    const visibleIds = (on: FeatureId[]): string[] => listedActions(windowOf({ isEnabled: (f) => on.includes(f) })).filter((c) => !c.featureOff).map((c) => c.id);

    it('Open Process shows when any feature that feeds the Process view is on', () => {
        for (const f of ['capture-inbox', 'inbox-sweep', 'ai-workspaces'] as FeatureId[]) {
            expect(visibleIds([f]), f).toContain('open-process');
        }
        expect(visibleIds(['chat'])).not.toContain('open-process');
    });

    it('the AI-workspace leaves show with ai-workspaces on', () => {
        const ids = visibleIds(['ai-workspaces']);
        for (const id of ['edit-ai-workspace', 'copy-ai-instructions', 'create-ai-context-pack']) expect(ids).toContain(id);
    });

    it('Review AI hand-back needs the capture inbox too, as its command does', () => {
        expect(visibleIds(['ai-workspaces'])).not.toContain('review-ai-handback');
        expect(visibleIds(['capture-inbox'])).not.toContain('review-ai-handback');
        expect(visibleIds(['ai-workspaces', 'capture-inbox'])).toContain('review-ai-handback');
    });

    it('Edit AI workspace is found by searching "workspace"', () => {
        const leaf = current.find((r) => r.id === 'edit-ai-workspace')!;
        expect(leaf.words!.join(' ')).toContain('workspace');
    });
});

describe('one label per action on Ctrl+P and the picker', () => {
    // Since Phase 2 every command takes its name from the action registry (actionName), and
    // tests/actionRegistry.test.ts checks every registered name against it. Here: the five
    // commands that used to disagree.
    const SOURCES: Array<[string, string]> = [
        ['src/commands/summarizeCommands.ts', 'smart-summarize'],
        ['src/commands/generateCommands.ts', 'smart-tag'],
        ['src/commands/smartNoteCommands.ts', 'enhance-note'],
        ['src/commands/semanticSearchCommands.ts', 'find-related'],
        ['src/commands/quickPeekCommands.ts', 'quick-peek'],
    ];
    it.each(SOURCES)('%s names %s through the registry', (file, id) => {
        const src = readFileSync(file, 'utf8');
        const at = src.indexOf(`id: '${id}'`);
        expect(at, `${id} registration`).toBeGreaterThan(-1);
        const nameLine = src.slice(at, at + 200).split('\n').find((l) => l.trim().startsWith('name:'))!;
        expect(nameLine.trim(), nameLine).toBe(`name: actionName(plugin.t, '${id}'),`);
    });

    it('the window shows the same strings', () => {
        const name = (id: string): string => current.find((r) => r.id === id)!.name;
        expect(name('smart-summarize')).toBe(en.commands.summarize);
        expect(name('smart-tag')).toBe(en.commands.tag);
        expect(name('enhance-note')).toBe(en.commands.improveNote);
        expect(name('find-related')).toBe(en.commands.showRelatedNotes);
        expect(name('quick-peek')).toBe(en.commands.quickPeek);
    });

    it('the look at links has one name in the palette, the window and the right-click menu', () => {
        expect(en.contextMenu.quickPeek).toBe(en.commands.quickPeek);
    });
});

describe('Tag selected (files-menu)', () => {
    const file = (path: string, extension: string): TFile => Object.assign(new TFile(), { path, extension });

    it('keeps only the Markdown notes of a multi-selection', () => {
        const picked = selectedMarkdownFiles([file('a.md', 'md'), file('b.pdf', 'pdf'), new TFolder(), file('c.md', 'md')]);
        expect(picked.map((f) => f.path)).toEqual(['a.md', 'c.md']);
    });

    /** A fake plugin; registerGenerateCommands now contributes to the one menu section. */
    function harness(confirm: boolean) {
        const tagged: TFile[][] = [];
        const plugin = {
            t: en,
            settings: {},
            addCommand: () => {},
            registerEvent: () => {},
            app: { workspace: { on: () => ({}) } },
            showConfirmationDialog: async () => confirm,
            analyzeAndTagFiles: async (files: TFile[]) => { tagged.push(files); },
        };
        registerGenerateCommands(plugin as never);
        const contribute = (target: MenuTarget) => menuProviders(plugin).flatMap((p) => p(target));
        return { tagged, contribute };
    }

    it('a multi-selection gets one item that tags exactly its Markdown notes', async () => {
        const h = harness(true);
        const items = h.contribute({ kind: 'files', files: [file('a.md', 'md'), file('b.pdf', 'pdf'), file('c.md', 'md')] });
        expect(items).toHaveLength(1);
        expect(items[0].title).toBe(en.commands.aiTagSelectedNotes.replace('{count}', '2'));
        items[0].run();
        await new Promise((r) => setTimeout(r, 0));
        expect(h.tagged.map((batch) => batch.map((f) => f.path))).toEqual([['a.md', 'c.md']]);
    });

    it('cancelling the confirmation tags nothing', async () => {
        const h = harness(false);
        h.contribute({ kind: 'files', files: [file('a.md', 'md'), file('c.md', 'md')] })[0].run();
        await new Promise((r) => setTimeout(r, 0));
        expect(h.tagged).toEqual([]);
    });

    it('a selection with no Markdown notes adds no item', () => {
        expect(harness(true).contribute({ kind: 'files', files: [file('b.pdf', 'pdf')] })).toHaveLength(0);
    });

    it('a single note still gets Tag this note', () => {
        expect(harness(true).contribute({ kind: 'file', file: file('a.md', 'md') }).map((i) => i.title)).toEqual([en.commands.aiTagThisNote]);
    });

    it('the multi-selection target comes from files-menu, the event Obsidian fires for it', () => {
        expect(filesTarget([file('a.md', 'md'), file('c.md', 'md')])?.kind).toBe('files');
        expect(filesTarget([file('a.md', 'md')])).toBeNull();
    });
});

describe('wording Louis found unclear', () => {
    it('a project with no Drive link shows no pairing text', () => {
        expect(en.projects.pairing.none).toBe('');
        expect(en.projects.pairing.paired).toMatch(/drive folder/i);
    });

    it('Google Tasks has one set of lists: the script "accepts" them, nothing else is "approved"', () => {
        const gt = en.googleTasks;
        expect(gt.repairListsTitle).not.toMatch(/approved lists/i);
        expect(gt.autoListsDesc).toMatch(/only lists/i);
        expect(gt.approveLists).toBe('Send these lists');
    });
});
