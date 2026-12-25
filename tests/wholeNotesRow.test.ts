/** The row "Whole long notes": what it says before the click, where the text goes, and when there is no row. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { settingRows, type Row } from './helpers/settingRowFake';

vi.mock('obsidian', async () => ({ ...await import('./mocks/obsidian'), Setting: (await import('./helpers/settingRowFake')).FakeSetting }));

import { en } from '../src/i18n/en';
import { err, ok } from '../src/core/result';
import { renderWholeNotesRow } from '../src/ui/settings/wholeNotesRow';

const t = en.modals.manageIndex;
async function draw(over: { cut?: number | null; provider?: string; main?: string; service?: object; run?: unknown; plugin?: object; settings?: object } = {}) {
    settingRows.length = 0;
    const said: string[] = [];
    const place = { empty: () => { settingRows.length = 0; }, createEl: (_tag: string, o: { text: string }) => { said.push(o.text); } };
    const cut = over.cut === undefined ? 2 : over.cut;
    const service = {
        madeByOtherModel: false, canIndexHere: true,
        longNotesCutOff: async () => ok(cut === null ? null : new Array(cut).fill({})),
        includeWholeNotes: vi.fn(async () => over.run ?? ok({ indexed: 9, failed: 0 })),
        ...over.service,
    };
    const plugin = {
        t: en, vectorStoreService: service, settings: { embeddingProvider: 'openai', cloudServiceType: over.main ?? 'claude' },
        embeddingService: { getModelInfo: () => ({ provider: over.provider ?? 'openai', model: 'm' }) },
        ...over.plugin,
    };
    if (over.settings) plugin.settings = over.settings as never;
    renderWholeNotesRow({ createDiv: () => place } as never, plugin as never);
    await new Promise((r) => setTimeout(r, 0));
    return { row: settingRows[0] as Row | undefined, said, service };
}
beforeEach(() => { settingRows.length = 0; });

describe('the row for whole long notes', () => {
    it('says how many notes, and where their text goes, before the click', async () => {
        expect((await draw()).row?.desc).toMatch(/2 long notes.*their full text is sent again\. It goes to OpenAI\./);
        expect((await draw({ cut: 1 })).row?.desc).toMatch(/1 long note\..*its full text/);
        expect((await draw({ provider: 'voyage' })).row?.desc).toContain('It goes to Voyage AI.');
        expect((await draw({ main: 'azure-claude' })).row?.desc).toContain(t.wholeNotesAzure);
        expect((await draw({ provider: 'ollama' })).row?.desc).toContain(t.wholeNotesOllama);
        // The service in use counts, not the company in the settings.
        expect((await draw({ provider: 'local-onnx' })).row?.desc).toContain(t.wholeNotesLocal);
        expect((await draw({ cut: 0 })).row?.desc).toContain('from now on');
    });

    it('is not there when whole notes are taken in, on a phone that only searches, or with another model', async () => {
        expect((await draw({ cut: null })).row).toBeUndefined();
        expect((await draw({ service: { canIndexHere: false } })).row).toBeUndefined();
        expect((await draw({ service: { madeByOtherModel: true } })).row).toBeUndefined();
    });

    it('goes after the run and says the result; notes that failed come with the way on', async () => {
        const good = await draw();
        await good.row?.button?.press();
        expect(settingRows).toEqual([]);
        expect(good.said).toEqual(['Indexed 9 notes. Failed: 0']);
        const part = await draw({ run: ok({ indexed: 1, failed: 1 }) });
        await part.row?.button?.press();
        expect(part.said[0]).toBe('1 note could not be indexed. Run "Update changed files" to try again.');
    });

    it('the settings no longer ask once the choice is made', async () => {
        const saveSettings = vi.fn(async () => undefined);
        const settings = { askBeforeWholeNotes: true };
        const { row } = await draw({ service: { includeWholeNotes: async (agreed: () => Promise<void>) => { await agreed(); return ok({ indexed: 1, failed: 0 }); } }, plugin: { saveSettings }, settings });
        await row?.button?.press();
        expect(settings.askBeforeWholeNotes).toBe(false);
        expect(saveSettings).toHaveBeenCalledTimes(1);
    });

    it('stays, with the reason, when nothing could be agreed', async () => {
        const { row } = await draw({ run: err('index-rebuild-failed') });
        await row?.button?.press();
        expect(row?.desc).toContain(en.guidance['index-rebuild-failed'].message);
        expect(row?.button).toMatchObject({ text: t.wholeNotesButton, disabled: false });
    });
});
