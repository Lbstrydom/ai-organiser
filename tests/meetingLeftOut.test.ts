// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { addLeftOut, afterRemake, itemsOf, pruned, stillMissing, type LeftOutItem } from '../src/services/meetingPipeline/leftOut';
import { onceEach, sameSaying } from '../src/services/meetingPipeline/sameSaying';
import { parseMeetingActions } from '../src/services/meetingPipeline/meetingActions';

const NAMES = ['Anna'];
const note = (actions: string, decided = '- The party is in the garden (0:40)\n'): string => `---
aio-meeting-id: m1
aio-actions: pending
aio-layout: levels
---
# Garden

<!-- aio:meeting-glance write=w1 -->
## In short

- A plan for the party.

## Decided

${decided}
<!-- /aio:meeting-glance -->

## Actions

${actions}
<!-- aio:meeting-minutes -->
<!-- /aio:meeting-minutes -->
`;
const HEDGE = '- [ ] **Order the hedge plants from the nursery.** [due:: 2026-12-18] [at:: 00:20] ^aio-hedge1\n  - Why: The hedge is planted in spring.';
const PHOTOS = '- [ ] **Share the photos of last summer with the group.** [at:: 01:30] ^aio-photo1\n  - Why: They help choose the flowers.';
const OLD = `### Anna\n${HEDGE}\n`;
const NEW_BODY = note(`### Anna\n${HEDGE}\n\n### Ben\n${PHOTOS}\n`, '- The party is in the garden (0:40)\n- Music stops at ten in the evening (1:00)\n');
let n = 0;
const id = (): string => `aio-newid${++n}`;
const run = (before: string, stored: LeftOutItem[] = [], over: Partial<{ fresh: boolean; written: { line: string }[]; rendered: string }> = {}): LeftOutItem[] =>
    afterRemake(stored, { before, rendered: NEW_BODY, written: null, fresh: false, ...over }, NAMES, id);
const texts = (items: Array<{ text: string }>): string[] => items.map((i) => i.text);

describe('what a remake found and the note does not have', () => {
    const edited = note(`### Anna\n- [x] **Order the hedge plants from the nursery.** [at:: 00:20] ^aio-hedge1\n- [ ] Buy candles ^aio-candle1\n`);

    it('lists each new action and decision with owner, time and reason', () => {
        const missing = stillMissing(run(edited), edited, NAMES);
        expect(texts(missing)).toEqual(['Share the photos of last summer with the group.', 'Music stops at ten in the evening (1:00)']);
        expect(missing[0]).toMatchObject({ person: 'Ben', kind: 'action' });
        expect(missing[0].lines).toEqual(['- [ ] **Share the photos of last summer with the group.** [at:: 01:30]', '  - Why: They help choose the flowers.']);
    });

    it('adds them without changing a line that stands, under the owner', () => {
        const missing = stillMissing(run(edited), edited, NAMES);
        const out = addLeftOut(edited, missing, ['aio-zzzz11'], NAMES);
        expect(out.ok).toBe(true);
        if (!out.ok) return;
        for (const line of edited.split('\n').filter((l) => l !== '')) expect(out.value.split('\n')).toContain(line);
        const added = parseMeetingActions(out.value, NAMES, false).lines.find((l) => l.blockId === 'aio-zzzz11');
        expect(added).toMatchObject({ heading: 'Ben', at: '01:30', why: 'They help choose the flowers.' });
        expect(out.value).toContain('- Music stops at ten in the evening (1:00)');
        expect(stillMissing(run(edited), out.value, NAMES)).toEqual([]);
    });

    it('does not offer a reworded action of the same owner, and marks a likely one', () => {
        const held = note(`${OLD}\n### Ben\n- [ ] Share the photos of last summer with the whole group. ^aio-photo9\n`);
        expect(texts(stillMissing(run(held), held, NAMES))).not.toContain('Share the photos of last summer with the group.');
        const near = note(`${OLD}\n### Ben\n- [ ] Send last summer's photos to the group. ^aio-photo9\n`);
        const shown = stillMissing(run(near), near, NAMES).find((i) => i.kind === 'action');
        expect(shown?.similar).toBe("Send last summer's photos to the group.");
    });

    it('does not offer again what the person took out or declined', () => {
        const without = note(OLD);
        const took = run(without, [], { written: [{ line: PHOTOS.split('\n')[0] }] });
        expect(texts(stillMissing(took, without, NAMES))).not.toContain('Share the photos of last summer with the group.');
        const declined = run(without).map((i): LeftOutItem => ({ ...i, state: 'declined' }));
        expect(stillMissing(run(without, declined), without, NAMES)).toEqual([]);
    });

    it('keeps an added item out once the person removes it, and offers it again when a remake drops it', () => {
        const without = note(OLD);
        const added = run(without).map((i): LeftOutItem => ({ ...i, state: 'added' }));
        expect(stillMissing(run(without, added), without, NAMES)).toEqual([]);
        const holds = note(`${OLD}\n### Ben\n${PHOTOS}\n`);
        expect(texts(stillMissing(run(holds, added, { rendered: note(OLD) }), note(OLD), NAMES))).toContain('Share the photos of last summer with the group.');
    });

    it('remembers an added item through a remake that keeps it', () => {
        const holds = note(`${OLD}\n### Ben\n${PHOTOS}\n`);
        const added = run(note(OLD)).map((i): LeftOutItem => ({ ...i, state: 'added' }));
        const after = pruned(run(holds, added), holds, NAMES);
        expect(stillMissing(run(note(OLD), after), note(OLD), NAMES).filter((i) => i.kind === 'action')).toEqual([]);
    });

    it('adds a task with no owner above the owner headings, and keeps a reversed line apart', () => {
        const before = note(OLD);
        const out = addLeftOut(before, [{ kind: 'action', text: 'Fetch the chairs', person: '', lines: ['- [ ] Fetch the chairs'] }], ['aio-free01'], NAMES);
        expect(out.ok && parseMeetingActions(out.value, NAMES, false).lines.find((l) => l.blockId === 'aio-free01')?.heading).toBe('');
        expect(sameSaying('Move the review meeting from Monday to Friday', 'Move the review meeting from Friday to Monday')).toBe(false);
        expect(sameSaying('Turn on the garden heating system tomorrow', 'Turn off the garden heating system tomorrow')).toBe(false);
        expect(sameSaying('Transfer the remaining garden budget to Ben', 'Transfer the remaining garden budget from Ben')).toBe(false);
    });

    it('on start fresh offers what only the old list had, with its due date', () => {
        const before = note(`${OLD}\n### Carla\n- [ ] Book the accordion player for the evening. [due:: 2026-12-20] ^aio-accord1\n`);
        const items = pruned(run(before, [], { fresh: true }), NEW_BODY, NAMES);
        expect(stillMissing(items, NEW_BODY, NAMES)).toMatchObject([{ text: 'Book the accordion player for the evening.', person: 'Carla', due: '2026-12-20' }]);
    });

    it('works on a note with the actions in three places', () => {
        expect(itemsOf(NEW_BODY, NAMES).filter((i) => i.kind === 'action')).toHaveLength(2);
    });
});

describe('one saying', () => {
    it('tells a negation written short, and one task for two people apart', () => {
        expect(sameSaying('Send the final budget report to Ben', "Don't send the final budget report to Ben")).toBe(false);
        const mine = note(`${OLD}\n### Carla\n- [ ] Share the photos of last summer with the group. ^aio-photo9\n`);
        expect(stillMissing(run(mine), mine, NAMES).find((i) => i.kind === 'action')).toMatchObject({ person: 'Ben', similar: 'Share the photos of last summer with the group.' });
    });

    it('is one only when the longer line holds all of the shorter', () => {
        expect(sameSaying('Column colour by role is set in the front end.', 'Column colour by role is set in the front end rather than in the store.')).toBe(true);
        expect(sameSaying('Anna approved the final party budget for release', 'Anna rejected the final party budget for release')).toBe(false);
        expect(sameSaying('Plan what can be fed from the garden list with Ben', 'Plan what can be fed from the garden list with Carla')).toBe(false);
        expect(onceEach(['Music stops at ten in the evening', 'Music stops at ten in the evening.'], (t) => t)).toHaveLength(1);
    });
});

describe('one line, listed once', () => {
    it('does not append a short line again at a remake', async () => {
        const { keepLevelsSections } = await import('../src/services/meetingPipeline/levelsKeep');
        const topics = '## Topics\n\n> [!note]- Also said\n> ### Check these\n> - Budget approved\n';
        const note = `# Garden\n\n${topics}`;
        const kept = { prior: { sections: { decided: [], open: [], added: [], worth: [] } }, changed: [] } as never;
        const out = keepLevelsSections(note, topics, kept);
        expect(out.split('Budget approved')).toHaveLength(2);
        expect(out.split('Check these')).toHaveLength(2);
    });
});
