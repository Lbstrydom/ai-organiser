/** The row "Files of the older index": the size before the click, the trash after it, and when there is no row. */
import { beforeEach, expect, it, vi } from 'vitest';
import { settingRows } from './helpers/settingRowFake';

vi.mock('obsidian', async () => ({ ...await import('./mocks/obsidian'), Setting: (await import('./helpers/settingRowFake')).FakeSetting }));

import { en } from '../src/i18n/en';
import { err, ok } from '../src/core/result';
import { renderOldIndexRow } from '../src/ui/settings/oldIndexRow';

const t = en.modals.manageIndex;
async function draw(size: number | Error, moved: unknown = ok(undefined), canIndexHere = true) {
    const said: string[] = [];
    const place = { empty: () => { settingRows.length = 0; }, createEl: (_tag: string, o: { text: string }) => { said.push(o.text); } };
    const trash = vi.fn(async () => moved);
    renderOldIndexRow({ createDiv: () => place } as never, { t: en, vectorStoreService: { canIndexHere, oldFiles: { size: async () => { if (size instanceof Error) throw size; return size; }, trash } } } as never);
    await new Promise((r) => setTimeout(r, 0));
    return { row: settingRows[0], said, trash };
}
beforeEach(() => { settingRows.length = 0; });

it('says the size and what depends on the files, and moves them only on the click', async () => {
    const { row, said, trash } = await draw(560 * 1024 * 1024);
    expect(row.desc).toMatch(/^560\.0 MB .*another computer/);
    expect(trash).not.toHaveBeenCalled();
    await row.button?.press();
    expect(said).toEqual([t.oldFilesDone]);
    expect(settingRows).toHaveLength(0);
});

it('says why they stay, and can be pressed again', async () => {
    const { row, said } = await draw(5, err('index-not-complete'));
    await row.button?.press();
    expect(row.desc).toContain('Update changed files');
    expect(row.button?.disabled).toBe(false);
    expect(said).toEqual([]);
});

it('is not there without such files, or on a phone that only searches', async () => {
    expect((await draw(0)).row).toBeUndefined();
    expect((await draw(5, ok(undefined), false)).row).toBeUndefined();
});

it('says so when the files cannot be looked at, and offers nothing to press', async () => {
    const { row } = await draw(new Error('locked'));
    expect(row.desc).toBe(t.oldFilesUnreadable);
    expect(row.button).toBeUndefined();
});
