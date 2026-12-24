import { describe, expect, it } from 'vitest';
import { withTypedTasks } from '../src/services/meetingPipeline/join/placeholderText';
import { parseMeetingActions } from '../src/services/meetingPipeline/meetingActions';
import { toOrderTwo } from '../src/services/meetingPipeline/meetingNoteOrder';
import { applyActionChanges, subtreeOf } from '../src/services/meetingPipeline/noteChanges/applyActionChanges';

const ME = ['Kim'];
const one = (actions: string[]): string => [
    '---', 'aio-layout: levels', '---', '# Garden', '', '<!-- aio:meeting-glance layout=levels write=w1 -->', '## In short', '- The beds are wet.', '<!-- /aio:meeting-glance -->', '',
    '## Actions', '', ...actions, '', '<!-- aio:meeting-minutes -->', '## Topics', '', '> [!note]- Water', '> - Water stood.', '<!-- /aio:meeting-minutes -->', '',
].join('\n');

describe('a typed task in a note whose actions stand in three places', () => {
    it.each([
        ['beside actions of the person', ['### Kim', '- [ ] Order posts ^aio-aaaaaa', '', '### Ben', '- [ ] Call the supplier ^aio-cccccc']],
        ['when only others have one', ['### Ben', '- [ ] Call the supplier ^aio-cccccc']],
        ['when nobody has one', ['No actions.']],
    ])('goes among the person\'s own %s, once, and comes out again', (_n, actions) => {
        const two = toOrderTwo(one(actions), ME);
        const put = withTypedTasks(two, 'm1', [{ text: 'Buy string' }], ME);
        if (!put.ok) throw new Error(put.error);
        expect(put.value.added).toHaveLength(1);
        expect(put.value.text).not.toContain('## Actions');
        const line = parseMeetingActions(put.value.text, ME, false).lines.find((l) => l.text === 'Buy string')!;
        expect(line).toMatchObject({ ownerKind: 'mine', blockId: put.value.added[0] });
        const own = put.value.text.slice(put.value.text.indexOf('## Your actions'), put.value.text.indexOf('## Topics'));
        expect(own).toContain('Buy string');
        expect(withTypedTasks(put.value.text, 'm1', [{ text: 'Buy string' }], ME)).toMatchObject({ value: { added: [] } });
        const subtree = subtreeOf(put.value.text, line.blockId!, ME)!;
        const out = applyActionChanges(put.value.text, [{ blockId: line.blockId!, end: 'cancel', expect: { text: line.text, heading: line.heading, ticked: false }, subtree }], [], ME);
        expect(out).toMatchObject({ ok: true, value: two });
    });
    it.each([[['Robin', 'Kim']], [['Robin']]])('is the person\'s own, once, in a note that keeps another own name than the first in the settings (%j)', (names) => {
        const two = toOrderTwo(one(['### Kim', '- [ ] Order posts ^aio-aaaaaa', '', '### Ben', '- [ ] Call the supplier ^aio-cccccc']), ME);
        expect(two).toContain('<!-- aio-own-name Kim -->');
        const put = withTypedTasks(two, 'm1', [{ text: 'Buy string' }, { text: 'Order posts' }], names);
        if (!put.ok) throw new Error(put.error);
        // The one that is there under the other own name is not added again
        expect(put.value.added).toHaveLength(1);
        const kinds = parseMeetingActions(put.value.text, names, false).lines.map((l) => [l.text, l.ownerKind]);
        expect(kinds.filter(([t]) => t === 'Buy string')).toEqual([['Buy string', 'mine']]);
        expect(kinds).toContainEqual(['Order posts', 'mine']);
        expect(put.value.text.slice(put.value.text.indexOf('## Other people'))).not.toContain('Buy string');
        expect(withTypedTasks(put.value.text, 'm1', [{ text: 'Buy string' }], names)).toMatchObject({ value: { added: [] } });
    });
    it('is put into an information note that has no list of actions', () => {
        const info = one([]).replace('aio-layout: levels', 'aio-layout: info').replace('layout=levels', 'layout=info').replace('## Actions\n\n\n', '');
        const put = withTypedTasks(info, 'm1', [{ text: 'Buy string' }], ME);
        expect(put.ok && parseMeetingActions(put.value.text, ME, false).lines.map((l) => l.text)).toEqual(['Buy string']);
    });
});
