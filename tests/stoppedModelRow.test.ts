/** A search model that its company has stopped: said, and changed only by the button, because the present one needs every note again. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { settingRows } from './helpers/settingRowFake';

const notices = vi.hoisted(() => [] as string[]);
vi.mock('obsidian', async () => ({
    ...await import('./mocks/obsidian'), Setting: (await import('./helpers/settingRowFake')).FakeSetting,
    Notice: class { constructor(text: string) { notices.push(text); } },
}));

import { en } from '../src/i18n/en';
import { EMBEDDING_DEFAULT_MODEL, EMBEDDING_MODELS } from '../src/services/embeddings/embeddingRegistry';
import { renderStoppedModelRow } from '../src/ui/settings/stoppedModelRow';

const t = en.modals.manageIndex;
const OLD = 'text-embedding-004';
function draw(over: { model?: string; provider?: string; here?: boolean; save?: () => Promise<void>; run?: () => Promise<object> } = {}) {
    settingRows.length = 0;
    const order: string[] = [];
    const settings = { embeddingProvider: over.provider ?? 'gemini', embeddingModel: over.model ?? OLD };
    const plugin = {
        t: en, settings,
        saveSettings: async () => { order.push(`save ${settings.embeddingModel}`); await over.save?.(); },
        vectorStoreService: { canIndexHere: over.here ?? true, notesToIndex: () => Array(312), rebuildVault: async () => { order.push('build'); return over.run ? over.run() : { indexed: 7, failed: 0 }; } },
    };
    renderStoppedModelRow({ createDiv: () => ({}) } as never, plugin as never, () => { order.push('drawn'); });
    return { row: settingRows[0], settings, order };
}
beforeEach(() => { notices.length = 0; });

describe('the row for a stopped search model', () => {
    it('is there only for a stopped model', () => {
        for (const model of EMBEDDING_MODELS.gemini.filter((m) => m !== OLD)) expect(draw({ model }).row).toBeUndefined();
        expect(draw({ provider: 'openai', model: EMBEDDING_DEFAULT_MODEL.openai }).row).toBeUndefined();
        expect(draw({ provider: 'ollama', model: OLD }).row).toBeUndefined(); // a model of that name on an own server
    });

    it('says what is sent and where before the click, and changes nothing by itself', () => {
        const { row, settings, order } = draw();
        expect(row.desc).toContain(`${EMBEDDING_DEFAULT_MODEL.gemini} takes its place`);
        expect(row.desc).toContain('all your notes is sent to');
        expect(row.desc).toContain('312 notes');
        expect(row.desc).not.toMatch(/[{}]/);
        expect([settings.embeddingModel, order]).toEqual([OLD, []]);
    });

    it('the button stores the present model, then builds', async () => {
        const { row, settings, order } = draw();
        await row.button?.press();
        expect(settings.embeddingModel).toBe(EMBEDDING_DEFAULT_MODEL.gemini);
        expect(order).toEqual([`save ${EMBEDDING_DEFAULT_MODEL.gemini}`, 'build', 'drawn']);
        expect(notices).toEqual(['Indexed 7 notes. Failed: 0']);
    });

    it('a failed save puts the old model back and sends nothing', async () => {
        const { row, settings, order } = draw({ save: () => Promise.reject(new Error('disk')) });
        await row.button?.press();
        expect(settings.embeddingModel).toBe(OLD);
        expect(order).not.toContain('build');
        expect(row.desc).toContain(en.guidance['settings-unsaved'].message);
        expect(row.button).toMatchObject({ disabled: false, text: t.stoppedButton });
    });

    it.each([
        [() => Promise.reject(new Error('x')), en.guidance['index-rebuild-failed'].message],
        [() => Promise.resolve({ indexed: 1, failed: 0, stopped: true }), en.messages.indexBuildStopped],
        [() => Promise.resolve({ indexed: 1, failed: 2 }), '2 notes could not be indexed'],
    ])('a build that does not finish keeps the model and says so', async (run, said) => {
        const { row, settings } = draw({ run });
        await row.button?.press();
        expect(settings.embeddingModel).toBe(EMBEDDING_DEFAULT_MODEL.gemini);
        expect(notices.join()).toContain(said);
    });

    it('a device that does not build the index says where to do it', () => {
        const { row } = draw({ here: false });
        expect(row.desc).toContain(t.stoppedElsewhere);
        expect(row.button).toBeUndefined();
    });
});
