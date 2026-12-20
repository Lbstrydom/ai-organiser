/** Back today: a due person's note carries their agenda; any other note, the off path and a missing people folder are left exactly as they were. */
import { beforeEach, describe, expect, it } from 'vitest';
import { createTFolder } from './mocks/obsidian';
import { World } from './helpers/raiseWorld';
import { backTodayItems, withAgendas } from '../src/services/rhythm/backToday';

let w: World;
const plug = (over: Record<string, unknown> = {}) => {
    const p = w.plugin({ weeklyRhythm: true, featureFlags: { 'inbox-sweep': true }, ...over }) as { settings: Record<string, unknown> };
    return p as never;
};
const due = (path: string) => backTodayItems([{ path, title: path, day: '2026-12-18', protected: false }], new Set(), Date.parse('2026-12-20'));

beforeEach(() => {
    w = new World();
    w.files.set('5 People', createTFolder('5 People'));
    w.add('5 People/Anna Berg.md', '# Anna\n\n## Agenda\n\n- [ ] Budget\n- [ ] Venue\n');
    w.add('5 People/Cara Dale.md', '# Cara\n');
    w.add('0 Inbox/Plan.md', '# Plan\n');
});

describe('Back today agendas', () => {
    it('a due person note gets the one text; a note with nothing to say and a note that is no person\'s are unchanged', async () => {
        const items = [...due('5 People/Anna Berg.md'), ...due('5 People/Cara Dale.md'), ...due('0 Inbox/Plan.md')];
        const out = await withAgendas(plug(), items);
        expect(out[0].agenda?.text).toBe('Anna Berg: 2 topics to raise');
        expect(out[1]).toEqual(items[1]);
        expect(out[2]).toEqual(items[2]);
    });
    it('no people folder: the items come back as they were', async () => {
        const items = due('5 People/Anna Berg.md');
        expect(await withAgendas(plug({ peopleNotesFolder: '' }), items)).toBe(items);
    });
});
