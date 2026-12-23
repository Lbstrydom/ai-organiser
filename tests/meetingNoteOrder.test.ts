import { describe, expect, it } from 'vitest';
import { toOrderOne, toOrderTwo } from '../src/services/meetingPipeline/meetingNoteOrder';

const one = [
    '# Garden', '', '<!-- aio:meeting-glance layout=levels write=w1 -->', '## In short', '- The beds are wet.', '', '## Decided', '- Replace the posts.', '',
    '## Still open', '- Who buys seed?', '<!-- /aio:meeting-glance -->', '', '## Actions', '', '### Kim', '- [ ] Order posts ^aio-aaaaaa', '',
    '### No owner yet', '- [ ] Fix the pump ^aio-bbbbbb', '', '### Ben', '- [x] Call the supplier ^aio-cccccc', '  - Why: it is late', '',
    '<!-- aio:meeting-minutes -->', '## Topics', '', '> [!note]- Water', '> - Water stood.', '<!-- /aio:meeting-minutes -->', '', 'Transcript: [[t|Full transcript]]', '',
].join('\n');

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
