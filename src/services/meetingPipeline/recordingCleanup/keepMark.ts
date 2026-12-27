/** `aio-keep-recording` on a meeting note: the person's own "not this one". */
import type { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../../main';
import { err, ok } from '../../../core/result';
import { insertFrontmatterKeys, readFrontmatterRecord } from '../../../utils/frontmatterKeys';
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
                // Whatever the property said before is replaced
                const bare = readFrontmatterRecord(current)?.[KEEP_PROPERTY] === undefined ? ok(current) : removePropertyChecked(current, KEEP_PROPERTY);
                if (!bare.ok) return err(bare.error);
                if (!keep) return ok({ content: bare.value });
                const r = insertFrontmatterKeys(bare.value, [[KEEP_PROPERTY, 'true']]);
                return r.ok ? ok({ content: r.value.text }) : err(r.error);
            },
        }, { review: false });
        return done.ok;
    } catch {
        return false;
    }
}
