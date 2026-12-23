import { describe, expect, it } from 'vitest';
import { isOrderTwo, toOrderOne, toOrderTwo } from '../src/services/meetingPipeline/meetingNoteOrder';

const one = [
    '---', 'aio-layout: levels', '---', '# Garden', '', '<!-- aio:meeting-glance layout=levels write=w1 -->', '## In short', '- The beds are wet.', '', '## Decided', '- Replace the posts.', '',
    '## Still open', '- Who buys seed?', '<!-- /aio:meeting-glance -->', '', '## Actions', '', '### Kim', '- [ ] Order posts ^aio-aaaaaa', '',
    '### No owner yet', '- [ ] Fix the pump ^aio-bbbbbb', '', '### Ben', '- [x] Call the supplier ^aio-cccccc', '  - Why: it is late', '',
    '<!-- aio:meeting-minutes -->', '## Topics', '', '> [!note]- Water', '> - Water stood.', '<!-- /aio:meeting-minutes -->', '', 'Transcript: [[t|Full transcript]]', '',
].join('\n');

import { actionFingerprint, layoutGuard, moveActions, parseMeetingActions, withoutLevelsMarks } from '../src/services/meetingPipeline/meetingActions';
import { parseMeetingDocument } from '../src/services/meetingPipeline/meetingDocument';
import { buildTeamCopy } from '../src/services/meetingPipeline/teamCopy';
import { nameKeptActions } from '../src/services/meetingPipeline/keptActionNames';
import { applyActionChanges } from '../src/services/meetingPipeline/noteChanges/applyActionChanges';
import type { NewAction } from '../src/services/meetingPipeline/noteChanges/applyActionChanges';
import { planLayout, remadeNote } from '../src/services/meetingPipeline/remakeActions';

const brief = { v: 1, emphasis: 'default', bottom: [{ text: 'The beds are wet.', ids: [], by: 'code' }], sections: { decided: [], open: [], worth: [], added: [] }, aboutActions: [], detail: { header: [], byPoint: [], alsoDiscussed: [], dropped: [], small: [], checks: '', shape: '' }, levels: { kind: 'levels', topics: [], also: [] } } as never;

describe('order two of a note in levels', () => {
    const two = toOrderTwo(one, ['Kim']);
    it('puts the parts in the approved order', () => {
        const at = ['## In short', '## Your actions', '## Decided', '## Still open', '## Needs an owner', '## Topics', "## Other people's actions", 'Transcript:'].map((h) => two.indexOf(h));
        expect(at.every((x, i) => x >= 0 && (i === 0 || x > at[i - 1]))).toBe(true);
        expect(two).not.toContain('## Actions');
        expect(two).not.toContain('### Kim');
        expect(two).not.toContain('### No owner yet');
    });
    it('is undone exactly, both ways', () => {
        expect(toOrderOne(two, ['Kim'])).toBe(one);
        expect(toOrderTwo(toOrderOne(two, ['Kim']), ['Kim'])).toBe(two);
    });
    it('leaves out what is empty', () => {
        const bare = toOrderTwo(one.replace(/## Decided[\s\S]*?(?=<!-- \/aio:meeting-glance)/, '').replace(/### Kim[\s\S]*?(?=### No owner)/, ''), ['Kim']);
        expect(bare).not.toContain('## Your actions');
        expect(bare).not.toContain('meeting-decisions');
        expect(bare).toContain('## Needs an owner');
    });
    it('guesses no owner when the app has no name of the reader', () => {
        const out = toOrderTwo(one, []);
        expect(out).not.toContain('## Your actions');
        expect(out.slice(out.indexOf("## Other people's actions"))).toContain('### Kim');
    });
});

describe('every reader and writer of actions, on a note in order two', () => {
    const me = ['Kim'];
    const two = toOrderTwo(one, me);
    const ids = (md: string): string[] => parseMeetingActions(md, me, false).lines.map((l) => l.blockId!).sort();
    const all = ['aio-aaaaaa', 'aio-bbbbbb', 'aio-cccccc'];
    it('reads each action once, with whose it is', () => {
        expect(ids(two)).toEqual(all);
        expect(parseMeetingActions(two, me, false).lines.map((l) => [l.heading, l.ownerKind])).toEqual([['Kim', 'mine'], ['No owner yet', 'unassigned'], ['Ben', 'other']]);
        expect(parseMeetingActions(two, [], false).lines[0].ownerKind).toBe('mine');
        expect(layoutGuard(two)).toEqual({ ok: true, value: 'levels' });
    });
    it('refuses to write with both the one section and the areas, and still reads each once', () => {
        const both = `${two}\n## Actions\n\n- [ ] x ^aio-dddddd\n`;
        expect(layoutGuard(both).ok).toBe(false);
        expect(ids(both)).toEqual([...all, 'aio-dddddd']);
    });
    it('moves an action to the area of its new owner, with its tick', () => {
        const moved = moveActions(two, new Map([['aio-cccccc', 'Kim']]), 'Kim')!;
        const mine = moved.slice(moved.indexOf('## Your actions'), moved.indexOf('## Decided'));
        expect(mine).toContain('- [x] Call the supplier ^aio-cccccc\n  - Why: it is late');
        expect(moved).not.toContain("## Other people's actions");
        expect(ids(moved)).toEqual(all);
    });
    it('takes a quick change in the right area', () => {
        const out = applyActionChanges(two, [], [{ blockId: 'aio-eeeeee', text: 'Buy a spade', owner: 'Ben' } as NewAction], me);
        expect(out.ok && ids(out.value)).toEqual([...all, 'aio-eeeeee']);
        expect(out.ok && out.value.indexOf('Buy a spade') > out.value.indexOf('## Topics')).toBe(true);
    });
    it('gives names after the fact', () => {
        const unnamed = toOrderTwo(one.replace('### Ben', '### Speaker 2'), me);
        const out = nameKeptActions(unnamed, [{ label: 'Speaker 2', name: 'Kim' }], me, new Set()).text;
        expect(out.slice(out.indexOf('## Your actions'), out.indexOf('## Decided'))).toContain('Call the supplier');
        expect(ids(out)).toEqual(all);
    });
    it('is read for the team copy and the export', () => {
        const doc = parseMeetingDocument(two, { kind: 'meeting', basename: 'x', myNames: me });
        expect(doc.ok && doc.value.sections.flatMap((s) => (s.id === 'actions' ? s.actions.map((a) => a.owner) : []))).toEqual(['Kim', 'No owner yet', 'Ben']);
        expect(buildTeamCopy(two, me, false).plain).toContain('Call the supplier');
    });
    it('keeps its order through a remake, the list kept or written anew', () => {
        const plan = planLayout(two, 'levels');
        const kept = remadeNote(two, one, { layout: { plan, wanted: 'levels', brief }, lean: true, untouched: null }, me);
        const places = (md: string): string => md.slice(md.indexOf('## Your actions'));
        expect(kept.ok && places(kept.value)).toBe(places(two));
        const old = remadeNote(one, one, { layout: { plan: planLayout(one, 'levels'), wanted: 'levels', brief }, lean: true, untouched: null }, me);
        // A list someone acted on comes into order two as well
        expect(old.ok && old.value).toContain('## Your actions');
        expect(old.ok && ids(old.value)).toEqual(all);
    });
});

describe('whose area a line goes to', () => {
    it('takes every own name of the reader, and keeps the name it stands under', () => {
        const note = one.replace('### Ben', '### Kim Alder');
        const two = toOrderTwo(note, ['Kim', 'Kim Alder']);
        expect(two.slice(two.indexOf('## Your actions'), two.indexOf('## Decided'))).toContain('### Kim Alder\n- [x] Call the supplier');
        expect(two).not.toContain("## Other people's actions");
    });
    it('puts a line under no name with those that need an owner', () => {
        const two = toOrderTwo(one.replace('## Actions\n\n', '## Actions\n\n- [ ] Water the beds ^aio-ffffff\n\n'), ['Kim']);
        const unowned = two.slice(two.indexOf('## Needs an owner'), two.indexOf('## Topics'));
        expect(unowned).toContain('Water the beds');
    });
    it('keeps the transcript link last when the note has no minutes block', () => {
        const two = toOrderTwo(one.replace(/<!-- aio:meeting-minutes -->[\s\S]*<!-- \/aio:meeting-minutes -->\n\n/, ''), ['Kim']);
        expect(two.indexOf('Transcript:')).toBeGreaterThan(two.indexOf('## Needs an owner'));
        expect(two.indexOf('Transcript:')).toBeGreaterThan(two.indexOf('## Your actions'));
    });
    it('writes nothing to a note with an area twice', () => {
        const two = toOrderTwo(one, ['Kim']);
        const twice = `${two}\n## Needs an owner\n\n- [ ] x ^aio-gggggg\n`;
        expect(applyActionChanges(twice, [], [{ blockId: 'aio-hhhhhh', text: 'Buy a spade', owner: 'Ben' } as NewAction], ['Kim']).ok).toBe(false);
        expect(planLayout(twice, 'levels').refused).toBe('layout-unknown');
    });
});

describe('what the conversion leaves alone', () => {
    it('a heading of the person\'s own above the app\'s block', () => {
        const mine = one.replace('<!-- aio:meeting-glance', '## Decided\n\nMy own words.\n\n<!-- aio:meeting-glance');
        const two = toOrderTwo(mine, ['Kim']);
        expect(two.split('<!-- aio:meeting-decisions -->')[1]).not.toContain('My own words.');
        expect(two).toContain('My own words.\n\n<!-- aio:meeting-glance');
        expect(two.indexOf('## In short')).toBeLessThan(two.indexOf('<!-- /aio:meeting-glance'));
        expect(toOrderOne(two, ['Kim'])).toBe(mine);
    });
    it('the transcript link, when the reader\'s actions stand last and there are no minutes', () => {
        const note = one.replace(/### No owner yet[\s\S]*?(?=<!-- aio:meeting-minutes)/, '').replace(/<!-- aio:meeting-minutes -->[\s\S]*<!-- \/aio:meeting-minutes -->\n\n/, '');
        const two = toOrderTwo(note, ['Kim']);
        expect(two.indexOf('Transcript:')).toBeGreaterThan(two.indexOf('## Still open'));
    });
    it('the reader\'s second name, and its place, when another action moves', () => {
        const names = ['Kim', 'Kim Alder'];
        const two = toOrderTwo(one.replace('### Kim\n', '### Kim Alder\n- [ ] Rake ^aio-iiiiii\n\n### Kim\n'), names);
        const moved = moveActions(two, new Map([['aio-cccccc', 'No owner yet']]), 'Kim', names)!;
        const area = (md: string): string => md.slice(md.indexOf('## Your actions'), md.indexOf('## Decided'));
        expect(area(moved)).toBe(area(two));
    });
});

describe('text in a code block, and a layout only mentioned', () => {
    const fence = (text: string): string => ['```', text, '```'].join('\n');
    it('is no transcript link', () => {
        const note = one.replace(/<!-- aio:meeting-minutes -->[\s\S]*<!-- \/aio:meeting-minutes -->\n\n/, '').replace('# Garden', `# Garden\n\n${fence('Transcript: [[example]]')}`);
        const two = toOrderTwo(note, ['Kim']);
        expect(two).toContain(fence('Transcript: [[example]]'));
        expect(two.indexOf('## Your actions')).toBeGreaterThan(two.indexOf('## In short'));
    });
    it('keeps every line of a code block among the actions', () => {
        const note = one.replace('## Actions\n\n', `## Actions\n\n${fence('No actions.')}\n\n`);
        expect(toOrderTwo(note, ['Kim'])).toContain(fence('No actions.'));
    });
    it('is in no other order because its text names the layout', () => {
        const classic = `---\ntitle: x\n---\n# Garden\n\n${fence('aio-layout: levels')}\n`;
        expect(isOrderTwo(classic)).toBe(false);
    });
});

describe('a line with no name under the others', () => {
    it('takes no name from the line above it at an edit', () => {
        // No action needs an owner, so nothing stands between the reader's and the others'
        const two = toOrderTwo(one.replace(/### No owner yet[\s\S]*?(?=### Ben|<!-- aio:meeting-minutes)/, ''), ['Kim']).replace("## Other people's actions\n\n", "## Other people's actions\n\n- [ ] Mend the fence ^aio-jjjjjj\n\n");
        const owner = (md: string): unknown => parseMeetingActions(md, ['Kim'], false).lines.find((l) => l.blockId === 'aio-jjjjjj')?.ownerKind;
        expect(owner(two)).toBe('unassigned');
        expect(owner(toOrderOne(two, ['Kim']))).toBe('unassigned');
    });
});

describe('the marks of the layouts in levels', () => {
    it('are taken off in every area', () => {
        const two = toOrderTwo(one.replace('- [ ] Order posts', '- [ ] **Order posts**').replace('- [ ] Fix the pump', '- [ ] **Fix the pump**'), ['Kim']);
        expect(two).toContain('**Order posts**');
        expect(withoutLevelsMarks(two)).not.toContain('**Order posts**');
        expect(withoutLevelsMarks(two)).not.toContain('**Fix the pump**');
    });
});

describe('the name a line under "Your actions" stands under', () => {
    it('is the note\'s own, not the setting\'s: a change of the first own name leaves the fingerprint alone', async () => {
        const two = toOrderTwo(one, ['Kim']);
        const print = async (names: string[]): Promise<string> => actionFingerprint(parseMeetingActions(two, names, false).lines.find((l) => l.blockId === 'aio-aaaaaa')!, 'next_action', false);
        expect(await print(['Kim Alder', 'Kim'])).toBe(await print(['Kim']));
        expect(await print(['Sam'])).toBe(await print(['Kim']));
        expect(await print([])).toBe(await print(['Kim']));
        expect(two).not.toMatch(/^### Kim$/m);
        // Back in order one it is under that name again, whatever the setting says now
        expect(toOrderOne(two, ['Sam'])).toContain('### Kim\n- [ ] Order posts');
    });
});

describe('a line that only looks like the name the app keeps', () => {
    it('stays, under an action or in a code block', () => {
        const two = toOrderTwo(one.replace('- [ ] Order posts ^aio-aaaaaa', '- [ ] Order posts ^aio-aaaaaa\n    <!-- aio-own-name Example -->'), ['Kim']);
        const back = toOrderOne(two, ['Kim']);
        expect(back).toContain('    <!-- aio-own-name Example -->');
        expect(back).toContain('### Kim\n');
        expect(toOrderTwo(back, ['Kim'])).toBe(two);
    });
});

describe('an edit after the own name in the setting changed', () => {
    it.each([[['Sam']], [[]]])('leaves the reader\'s actions under "Your actions": %j', (names: string[]) => {
        const two = toOrderTwo(one, ['Kim']);
        const area = (md: string): string => md.slice(md.indexOf('## Your actions'), md.indexOf('## Decided'));
        const edited = moveActions(two, new Map([['aio-cccccc', 'No owner yet']]), names[0] ?? '', names)!;
        expect(edited).not.toBe(two);
        expect(area(edited)).toBe(area(two));
        const remade = remadeNote(two, one, { layout: { plan: planLayout(two, 'levels'), wanted: 'levels', brief }, lean: true, untouched: null }, names);
        expect(remade.ok && area(remade.value)).toBe(area(two));
    });
});

describe('the kept name, with another of the reader\'s lines above its own', () => {
    it('stays through an edit and the one after it', () => {
        const two = toOrderTwo(one, ['Kim']);
        const added = applyActionChanges(two, [], [{ blockId: 'aio-kkkkkk', text: 'Buy a rake', owner: 'Sam' } as NewAction], ['Sam']);
        if (!added.ok) throw new Error(added.error);
        const mine = (md: string): unknown => parseMeetingActions(md, ['Sam'], false).lines.filter((l) => l.ownerKind === 'mine').map((l) => [l.blockId, l.heading]).sort();
        const both = [['aio-aaaaaa', 'Kim'], ['aio-kkkkkk', 'Sam']];
        expect(mine(added.value)).toEqual(both);
        const later = moveActions(added.value, new Map([['aio-cccccc', 'No owner yet']]), 'Sam', ['Sam'])!;
        expect(mine(later)).toEqual(both);
    });
    it('is kept also when its own line stays', () => {
        const two = toOrderTwo(one.replace('### Kim\n', '### Kim Alder\n- [ ] Rake ^aio-iiiiii\n\n### Kim\n'), ['Kim', 'Kim Alder']);
        const edited = moveActions(two, new Map([['aio-cccccc', 'No owner yet']]), 'Sam', ['Sam'])!;
        const own = parseMeetingActions(edited, ['Sam'], false).lines.find((l) => l.blockId === 'aio-aaaaaa')!;
        expect([own.ownerKind, own.heading]).toEqual(['mine', 'Kim']);
    });
});
