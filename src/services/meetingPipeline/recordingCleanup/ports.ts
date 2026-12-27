/** The vault and plugin behind `CleanupPorts`. */
import { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../../main';
import { assertWritable, isInsideOrEqual, normalisePath } from '../../../core/protectedPaths';
import { createAppVaultPort, EMPTY_CHANGES, revalidate } from '../../attachmentEligibility';
import { sha256Hex } from '../../attachmentDuplicateService';
import { probeAudioDurationSec } from '../../audioSplitService';
import { readLive } from '../../filing/liveText';
import { pathExclusion } from '../../captureInbox/capturePolicy';
import { sweepPolicy } from '../../inboxSweep/sweepCommit';
import { applyNoteEdit } from '../../noteEdit/applyNoteEdit';
import { answerState, missingAnswers, nameNow } from '../people/meetingPeople';
import { speakersKey, speakersToName } from '../people/namesForMeeting';
import { fencedLines } from '../meetingNoteFormat';
import { isGenericSpeaker } from '../speakerLabels';
import { distinctSpeakers, type TranscriptLine } from '../transcriptFile';
import type { CleanupPorts } from './cleanup';

const EMBED_LINE = /^[ \t]*!\[\[([^\]|#]+)(?:\|[^\]]*)?\]\][ \t]*$/;

async function speakersSettled(plugin: AIOrganiserPlugin, meetingId: string, lines: readonly TranscriptLine[]): Promise<boolean> {
    // Without speaker labels nobody can say whether everyone was named
    if (distinctSpeakers(lines).length === 0) return false;
    const unnamed = speakersToName(lines);
    if (unnamed.length === 0) return true;
    const names = plugin.plaudImport?.names;
    if (!names) return false;
    await names.store.refresh();
    const c = names.store.get();
    if (missingAnswers(c, meetingId).length > 0) return false;
    const speakers = await sha256Hex(new TextEncoder().encode(speakersKey(lines)).buffer);
    const state = answerState(c, meetingId, speakers);
    if (state.state !== 'one') return false;
    // Confirm and Skip are the person's word, also for those left without a name; suggestions taken must cover everyone
    const { kind, labels } = state.answer;
    return kind !== 'suggested' || unnamed.every((u) => labels.some((l) => l.label === u && !isGenericSpeaker(nameNow(c, l))));
}

/** The folders a note lies in while it is not filed yet */
function waitingFolders(plugin: AIOrganiserPlugin): string[] {
    const s = plugin.settings;
    return [...(s.sweepInboxFolders ?? []), s.meetingInboxFolder, s.plaudImportFolder, s.laterFolder]
        .map((f) => normalisePath(f ?? '')).filter(Boolean);
}

export function cleanupPorts(plugin: AIOrganiserPlugin): CleanupPorts {
    const { app } = plugin;
    const { vault, metadataCache, fileManager } = app;
    const fileAt = (path: string): TFile | null => { const f = vault.getAbstractFileByPath(path); return f instanceof TFile ? f : null; };
    const readText = async (path: string): Promise<string | null> => {
        const file = fileAt(path);
        if (!file) return null;
        try { return await readLive(plugin, file); } catch { return null; }
    };
    const mayRemove = (path: string): boolean =>
        assertWritable(plugin.settings, 'delete', path).ok && pathExclusion(normalisePath(path), sweepPolicy(plugin)) === null;
    return {
        noteText: readText,
        readText,
        entries: () => plugin.plaudImport?.processing.entries() ?? [],
        notYetFiled: (path) => waitingFolders(plugin).some((f) => isInsideOrEqual(path, f)),
        speakersSettled: (id, lines) => speakersSettled(plugin, id, lines),
        stat: (path) => { const f = fileAt(path); return f ? { size: f.stat.size, mtime: f.stat.mtime, handle: f } : null; },
        readBytes: async (path) => {
            const file = fileAt(path);
            if (!file) return null;
            try { return new Uint8Array(await vault.readBinary(file)); } catch { return null; }
        },
        durationSec: async (bytes, ext) => { const r = await probeAudioDurationSec(bytes, ext); return r.ok ? r.value : null; },
        mayRemove,
        deletesForGood: () => {
            const config = vault as unknown as { getConfig?: (key: string) => unknown };
            if (typeof config.getConfig !== 'function') return true;
            // Unset is Obsidian's own default, the system bin; anything else that is not a bin counts as for good
            const option = config.getConfig('trashOption');
            return option !== undefined && option !== 'system' && option !== 'local';
        },
        onlyThisNoteUses: async (path, notePath) => {
            const file = fileAt(path);
            if (!file) return false;
            const done = await revalidate(createAppVaultPort(app), {
                files: [{ path, size: file.stat.size, mtime: file.stat.mtime }], scanStartedAt: 0,
                occurrences: [], changes: EMPTY_CHANGES, protectedFolders: plugin.settings.protectedFolders,
            });
            const found = done.ok ? done.value.get(path) : undefined;
            return found !== undefined && found.referenceCount === 1 && found.reasons.every((r) => r === 'still-referenced')
                && found.blockers?.referrers[0]?.path === notePath;
        },
        replaceEmbed: (text, notePath, audioPath, line) => {
            const parts = text.split('\n');
            // An embed written out as an example is not the player
            const fenced = fencedLines(parts.map((l) => l.replace(/\r$/, '')));
            const at = parts.findIndex((raw, line) => {
                if (fenced[line]) return false;
                const target = EMBED_LINE.exec(raw.replace(/\r$/, ''))?.[1];
                return target !== undefined && metadataCache.getFirstLinkpathDest(target, notePath)?.path === audioPath;
            });
            if (at < 0) return null;
            const cr = parts[at].endsWith('\r') ? '\r' : '';
            const embed = parts[at].slice(0, parts[at].length - cr.length);
            parts[at] = line + cr;
            return { next: parts.join('\n'), embed };
        },
        trash: async (path) => {
            const file = fileAt(path);
            if (!file || !assertWritable(plugin.settings, 'delete', path).ok || !mayRemove(path)) return false;
            try { await fileManager.trashFile(file); } catch { /* what is there now says what happened */ }
            return fileAt(path) === null && !(await vault.adapter.exists(path).catch(() => true));
        },
        editNote: async (path, baseline, next) =>
            (await applyNoteEdit(plugin, { kind: 'full-replace', filePath: path, baseline, nextContent: next }, { review: false })).ok,
        restore: async (path, bytes) => {
            if (!assertWritable(plugin.settings, 'create', path).ok) return false;
            try {
                if (await vault.adapter.exists(path)) return false;
                await vault.createBinary(path, bytes.slice().buffer);
                return true;
            } catch { return false; }
        },
    };
}
