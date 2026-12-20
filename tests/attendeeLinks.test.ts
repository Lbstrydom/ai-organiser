/** `aio-attendees`: only confirmed attendees, only one exact note, one byte-exact write, and a failure that harms nothing else. */
import { beforeEach, describe, expect, it } from 'vitest';
import { createTFolder } from './mocks/obsidian';
import { World } from './helpers/raiseWorld';
import { ATTENDEES_KEY, applyPlan, attendeeLink, linkAttendees, planAttendees } from '../src/services/rhythm/attendeeLinks';
import { buildPersonIndex, type PersonEntry } from '../src/services/rhythm/personNotes';
import { addListItem, removeListItem } from '../src/utils/frontmatterBlock';

const ID = '11111111-2222-4333-8444-555555555555';
const NOTE = `---\naio-meeting-id: ${ID}\naio-note-type: meeting\nrecorded: 2026-12-16\n---\n# Budget\n\nBody\n`;
const person = (name: string, aliases: string[] = []): PersonEntry => ({ path: `5 People/${name}.md`, name, aliases, folder: '5 People' });
const index = buildPersonIndex([person('Anna Berg', ['Anna']), person('Ben Olsen'), person('Cara Dale'), person('Cara Dale 2', ['Cara Dale'])]);

describe('who is linked', () => {
    it('confirmed names only: one exact note each, never the person\'s own name, an alias counts, a double and a stranger are left out', () => {
        const plan = planAttendees(index, ['Louis Strydom'], { add: ['Anna', 'Ben Olsen', 'Louis Strydom', 'Cara Dale', 'Dan Smith'] });
        expect(plan.add.map((p) => p.name)).toEqual(['Anna Berg', 'Ben Olsen']);
        expect(plan.remove).toEqual([]);
    });
    it('a name added and removed at once is only added', () => {
        const plan = planAttendees(index, [], { add: ['Anna'], remove: ['Anna Berg', 'Ben'] });
        expect(plan.add).toHaveLength(1);
        expect(plan.remove).toHaveLength(0);
    });
});

describe('the property', () => {
    it('is written as quoted links, the rest of the note byte for byte, and again changes nothing', () => {
        const a = addListItem(NOTE, ATTENDEES_KEY, attendeeLink('5 People/Anna Berg.md'));
        expect(a.ok && a.value).toBe(NOTE.replace('recorded: 2026-12-16\n', 'recorded: 2026-12-16\naio-attendees:\n  - "[[5 People/Anna Berg]]"\n'));
        const again = addListItem((a as { value: string }).value, ATTENDEES_KEY, attendeeLink('5 People/Anna Berg.md'));
        expect(again.ok && again.value).toBe((a as { value: string }).value);
    });
    it('a removed link leaves the others and the property goes with the last one', () => {
        let t = NOTE;
        for (const n of ['Anna Berg', 'Ben Olsen']) t = (addListItem(t, ATTENDEES_KEY, attendeeLink(`5 People/${n}.md`)) as { value: string }).value;
        const one = removeListItem(t, ATTENDEES_KEY, attendeeLink('5 People/Anna Berg.md'));
        expect(one.ok && one.value).toContain('"[[5 People/Ben Olsen]]"');
        expect(one.ok && one.value).not.toContain('Anna');
        const none = removeListItem((one as { value: string }).value, ATTENDEES_KEY, attendeeLink('5 People/Ben Olsen.md'));
        expect(none.ok && none.value).toBe(NOTE);
    });
});

describe('audit fixes', () => {
    it('a link written by hand with the file name only is taken away too', () => {
        const hand = NOTE.replace('recorded: 2026-12-16\n', 'recorded: 2026-12-16\naio-attendees:\n  - "[[Anna Berg]]"\n');
        const plan = planAttendees(index, [], { remove: ['Anna Berg'] });
        const r = applyPlanForTest(hand, plan);
        expect(r).toBe(NOTE);
    });
    it('a hash inside a quoted item is text, not a comment', () => {
        const t = NOTE.replace('recorded: 2026-12-16\n', 'recorded: 2026-12-16\naio-attendees:\n  - "Anna #2"\n');
        expect(addListItem(t, ATTENDEES_KEY, '[[x]]').ok).toBe(true);
    });
});

describe('writing into the note', () => {
    let w: World;
    const plug = (over: Record<string, unknown> = {}) => w.plugin({ weeklyRhythm: true, featureFlags: { 'inbox-sweep': true }, meetingMyNames: ['Louis Strydom'], ...over }) as never;
    beforeEach(() => {
        w = new World();
        w.files.set('5 People', createTFolder('5 People'));
        w.files.set('0 Inbox', createTFolder('0 Inbox'));
        w.add('5 People/Anna Berg.md', '# Anna\n');
        w.add('5 People/Ben Olsen.md', '# Ben\n');
        w.add('0 Inbox/Meeting.md', NOTE);
    });
    it('adds, then removes, in one edit each', async () => {
        const r = await linkAttendees(plug(), '0 Inbox/Meeting.md', { add: ['Anna Berg', 'Ben Olsen'] });
        expect(r.ok).toBe(true);
        expect(w.disk.get('0 Inbox/Meeting.md')).toContain('  - "[[5 People/Ben Olsen]]"');
        await linkAttendees(plug(), '0 Inbox/Meeting.md', { remove: ['Ben Olsen'] });
        expect(w.disk.get('0 Inbox/Meeting.md')).not.toContain('Ben Olsen');
        expect(w.disk.get('0 Inbox/Meeting.md')).toContain('Anna Berg');
    });
    it('a note that is no meeting note, a failed write and an off switch change nothing and throw nothing', async () => {
        w.add('0 Inbox/Plain.md', '# Plain\n');
        expect((await linkAttendees(plug(), '0 Inbox/Plain.md', { add: ['Anna Berg'] })).ok).toBe(false);
        expect(w.disk.get('0 Inbox/Plain.md')).toBe('# Plain\n');
        w.failProcess = true;
        expect((await linkAttendees(plug(), '0 Inbox/Meeting.md', { add: ['Anna Berg'] })).ok).toBe(false);
        w.failProcess = false;
        expect(w.disk.get('0 Inbox/Meeting.md')).toBe(NOTE);
        expect((await linkAttendees(plug({ weeklyRhythm: false }), '0 Inbox/Meeting.md', { add: ['Anna Berg'] })).ok).toBe(false);
        expect((await linkAttendees(plug({ peopleNotesFolder: '' }), '0 Inbox/Meeting.md', { add: ['Anna Berg'] })).ok).toBe(false);
        expect(w.disk.get('0 Inbox/Meeting.md')).toBe(NOTE);
    });
    it('a note in a protected folder is refused', async () => {
        w.add('0 Inbox/Meeting.md', NOTE);
        const r = await linkAttendees(plug({ protectedFolders: ['0 Inbox'] }), '0 Inbox/Meeting.md', { add: ['Anna Berg'] });
        expect(r.ok).toBe(false);
        expect(w.disk.get('0 Inbox/Meeting.md')).toBe(NOTE);
    });
});

const applyPlanForTest = (text: string, plan: ReturnType<typeof planAttendees>): string | null => { const r = applyPlan(text, plan); return r.ok ? r.value : null; };

describe('a person just made or given an alias, with a cache that does not know yet', () => {
    const known = (name: string) => new Map([[name.toLowerCase().replace(/\s+/g, ''), person('Cara Dale', ['Cara'])]]);
    it('is linked through the known person; never the user\'s own name, never a name that now answers to several notes', () => {
        const stale = buildPersonIndex([person('Ben Olsen')]);
        const key = [...known('Cara')][0][0];
        const plan = planAttendees(stale, ['Louis Strydom'], { add: ['Cara'], known: new Map([[key, person('Cara Dale')]]) });
        expect(plan.add.map((p) => p.name)).toEqual(['Cara Dale']);
        expect(planAttendees(stale, ['Cara'], { add: ['Cara'], known: new Map([[key, person('Cara Dale')]]) }).add).toEqual([]);
        const two = buildPersonIndex([person('Cara A', ['Cara']), person('Cara B', ['Cara'])]);
        expect(planAttendees(two, [], { add: ['Cara'], known: new Map([[key, person('Cara Dale')]]) }).add).toEqual([]);
    });
});
