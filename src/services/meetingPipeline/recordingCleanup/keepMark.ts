/** `aio-keep-recording` on a meeting note: the person's own "not this one". */
import type { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../../main';
import { err, ok } from '../../../core/result';
import { insertFrontmatterKeys } from '../../../utils/frontmatterKeys';
import { removePropertyChecked } from '../../../utils/frontmatterBlock';
import { readLive } from '../../filing/liveText';
import { applyNoteEdit } from '../../noteEdit/applyNoteEdit';
import { KEEP_PROPERTY } from './cleanup';

/** False when the note could not be changed. */
export async function setKeepRecording(plugin: AIOrganiserPlugin, file: TFile, keep: boolean): Promise<boolean> {
    try {
        const done = await applyNoteEdit(plugin, {
            kind: 'composite', filePath: file.path, baseline: await readLive(plugin, file),
            recompute: (current) => {
                if (!keep) { const r = removePropertyChecked(current, KEEP_PROPERTY); return r.ok ? ok({ content: r.value }) : err(r.error); }
                const r = insertFrontmatterKeys(current, [[KEEP_PROPERTY, 'true']]);
                if (r.ok) return ok({ content: r.value.text });
                return r.error === 'frontmatter-key-exists' ? ok({ content: current }) : err(r.error);
            },
        }, { review: false });
        return done.ok;
    } catch {
        return false;
    }
}
