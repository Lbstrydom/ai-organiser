// @vitest-environment happy-dom
/** The list of favourites in the settings: the same rules as the stars in the full window. */
import { beforeEach, expect, it, vi } from 'vitest';
const saves = vi.hoisted(() => ({ fail: false, written: [] as string[][] }));
vi.mock('../src/core/pluginDataStore', async (orig) => ({
    ...await orig<typeof import('../src/core/pluginDataStore')>(),
    saveSettingsData: async (_p: unknown, s: { pickerPinnedCommandIds: string[] }) => { if (saves.fail) throw new Error('disk full'); saves.written.push([...s.pickerPinnedCommandIds]); },
}));
import { en } from '../src/i18n/en';
import { changeFavourites, toggleFavourite } from '../src/ui/changeFavourites';

const plugin = (ids: string[]) => ({ t: en, settings: { pickerPinnedCommandIds: ids } }) as never as Parameters<typeof toggleFavourite>[0];
beforeEach(() => { saves.fail = false; saves.written.length = 0; });

it('is shown at once and saved in turn', async () => {
    const p = plugin(['a']), draw = vi.fn();
    const all = [toggleFavourite(p, 'b', draw), toggleFavourite(p, 'a', draw)];
    expect(p.settings.pickerPinnedCommandIds).toEqual(['b']);
    expect(draw).toHaveBeenCalledTimes(2);
    await Promise.all(all);
    expect(saves.written.at(-1)).toEqual(['b']);
});
it('a change that cannot be saved is taken back alone, and drawn again', async () => {
    const p = plugin(['a', 'b', 'c']), draw = vi.fn();
    saves.fail = true;
    await toggleFavourite(p, 'b', draw);
    expect(p.settings.pickerPinnedCommandIds).toEqual(['a', 'b', 'c']);
    expect(draw).toHaveBeenCalledTimes(2);
});
it('what was changed after it stays, also when all of them are removed meanwhile', async () => {
    const p = plugin(['a', 'b']);
    saves.fail = true;
    const removed = toggleFavourite(p, 'a', vi.fn()), reset = changeFavourites(p, () => [], vi.fn());
    await removed;
    expect(p.settings.pickerPinnedCommandIds).toEqual([]);
    saves.fail = false;
    await reset;
    expect(p.settings.pickerPinnedCommandIds).toEqual([]);
    expect(saves.written).toEqual([[]]);
});
it('the same star twice, with neither saved, ends as it began', async () => {
    const p = plugin([]);
    saves.fail = true;
    await Promise.all([toggleFavourite(p, 'a', vi.fn()), toggleFavourite(p, 'a', vi.fn())]);
    expect(p.settings.pickerPinnedCommandIds).toEqual([]);
});
it('a save takes the changes along that were made before it, and says nothing when a later one would fail', async () => {
    const p = plugin([]);
    const all = ['a', 'b', 'c'].map((id) => toggleFavourite(p, id, vi.fn()));
    await all[0];
    saves.fail = true;
    await Promise.all(all);
    expect(saves.written).toEqual([['a', 'b', 'c']]);
    expect(p.settings.pickerPinnedCommandIds).toEqual(['a', 'b', 'c']);
});
