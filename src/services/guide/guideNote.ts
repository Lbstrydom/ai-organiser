/**
 * The note "What AI Organiser can do", written only when the person asks for it. Its text is one owned block: what the person
 * writes outside it is never touched. No AI call, no network, no key or setting value, nothing about the person's notes.
 */
import { TFile, type Vault } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { assertWritable } from '../../core/protectedPaths';
import { err, ok, type Result } from '../../core/result';
import { getEffectiveOutputRoot } from '../../core/settings';
import { toFolderSet } from '../../core/setupState';
import type { Translations } from '../../i18n/types';
import { logger } from '../../utils/logger';
import { findMarkedBlock, replaceMarkedBlock, type BlockMarkers } from '../../utils/ownedBlock';
import { readAiFacts } from '../aiJobFacts';
import { applyNoteEdit } from '../noteEdit/applyNoteEdit';
import { featureGuide, guideStatus, GUIDE_FLOW, GUIDE_STEPS, type GuideEntry } from './featureGuide';

export const GUIDE_MARKERS: BlockMarkers = { start: '<!-- aio:guide -->', end: '<!-- /aio:guide -->', nestedPrefixes: ['<!-- aio:guide', '<!-- /aio:guide'] };

export const guideNotePath = (plugin: AIOrganiserPlugin): string => `${getEffectiveOutputRoot(plugin.settings)}/${plugin.t.guide.title}.md`;

/** Whether a folder exists, as the guide asks it. The list is made at the first question: with no folder chosen in the settings, never. */
export function foldersOf(vault: Vault): Pick<ReadonlySet<string>, 'has'> {
    let known: ReadonlySet<string> | null = null;
    return { has: (path) => (known ??= toFolderSet(vault.getAllFolders(true).map((f) => f.path))).has(path) };
}

/** The block's text: a short intro, the flow, then one line per thing under each step. */
export function renderGuideBlock(t: Translations, entries: readonly GuideEntry[], command: string): string {
    const g = t.guide;
    const flow = GUIDE_FLOW.map((step, i) => `    s${i}["${g.steps[step]}"]`);
    const arrows = GUIDE_FLOW.slice(1).map((_step, i) => `    s${i} --> s${i + 1}`);
    const lines = [
        GUIDE_MARKERS.start,
        g.introAsWritten.replace('{command}', command),
        g.introSwitchOn,
        '',
        '```mermaid',
        'flowchart TD',
        ...flow,
        ...arrows,
        '```',
    ];
    for (const step of GUIDE_STEPS) {
        lines.push('', `## ${g.steps[step]}`, '');
        for (const e of entries.filter((x) => x.step === step)) lines.push(`- **${e.name}**: ${e.sentence} *${guideStatus(t, e)}*`);
    }
    lines.push(GUIDE_MARKERS.end);
    return lines.join('\n');
}

export type GuideWrite = 'created' | 'updated' | 'unchanged';

async function updateNote(plugin: AIOrganiserPlugin, file: TFile, block: string): Promise<Result<GuideWrite>> {
    const baseline = await plugin.app.vault.read(file);
    const planned = replaceMarkedBlock(baseline, block, GUIDE_MARKERS);
    if (!planned.ok) return err('guide-block-conflict');
    if (planned.value === baseline) return ok('unchanged');
    const res = await applyNoteEdit(plugin, {
        kind: 'composite',
        filePath: file.path,
        baseline,
        // Splice into the latest text, so an edit made meanwhile is kept.
        recompute: (latest) => {
            if (!findMarkedBlock(latest, GUIDE_MARKERS).ok) return err('guide-block-conflict');
            const next = replaceMarkedBlock(latest, block, GUIDE_MARKERS);
            return next.ok ? ok({ content: next.value }) : err('guide-block-conflict');
        },
    }, { review: false });
    return res.ok ? ok('updated') : err(res.error);
}

/** Write or refresh the note. Never throws. */
export async function writeGuideNote(plugin: AIOrganiserPlugin, command: string): Promise<Result<{ path: string; write: GuideWrite }>> {
    const { vault } = plugin.app;
    const path = guideNotePath(plugin);
    try {
        const facts = await readAiFacts(plugin);
        const entries = featureGuide(plugin.t, { settings: plugin.settings, facts: facts.ok ? facts.value : null, existingFolders: foldersOf(vault) });
        const block = renderGuideBlock(plugin.t, entries, command);

        let file = vault.getAbstractFileByPath(path);
        if (!file) {
            const mayCreate = (): Result<void> => assertWritable(plugin.settings.protectedFolders, 'create', path);
            let writable = mayCreate();
            if (!writable.ok) return err(writable.error);
            const folder = path.slice(0, path.lastIndexOf('/'));
            if (!vault.getAbstractFileByPath(folder)) {
                try {
                    await vault.createFolder(folder);
                } catch (e) {
                    if (!vault.getAbstractFileByPath(folder)) throw e; // not simply made meanwhile
                }
                // The person may have protected the folder while it was made.
                writable = mayCreate();
                if (!writable.ok) return err(writable.error);
            }
            try {
                await vault.create(path, `${block}\n`);
                return ok({ path, write: 'created' });
            } catch (e) {
                file = vault.getAbstractFileByPath(path); // it appeared meanwhile: go on as for a note that was there
                if (!file) throw e;
            }
        }
        if (!(file instanceof TFile)) return err('write-failed');
        const writable = assertWritable(plugin.settings.protectedFolders, 'modify', path);
        if (!writable.ok) return err(writable.error);
        const res = await updateNote(plugin, file, block);
        return res.ok ? ok({ path, write: res.value }) : err(res.error);
    } catch (e) {
        logger.error('Guide', 'Could not write the guide note', e);
        return err('write-failed');
    }
}
