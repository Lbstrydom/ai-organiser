import { describe, it, expect } from 'vitest';
import { readAgenda, openTopics, insertTopic, removeOpenTopic, topicsEqual } from '../src/services/rhythm/agendaSection';

const NOTE = '---\ntitle: Anna\n---\n# Anna\n\nSome text.\n\n## Agenda\n\n- [ ] First\n- [x] Done one\n- [ ] Second\n  - [ ] nested\n\n## Other\n\n- [ ] not a topic\n';

describe('readAgenda', () => {
    it('finds the section and its top-level checkbox lines', () => {
        const r = readAgenda(NOTE);
        expect(r.found && r.topics.map((t) => [t.text, t.open])).toEqual([['First', true], ['Done one', false], ['Second', true]]);
    });
    it('ends at a heading of the same or a higher level, not a lower one', () => {
        const r = readAgenda('# Agenda\n- [ ] a\n## Sub\n- [ ] b\n# End\n- [ ] c\n');
        expect(r.found && r.topics.map((t) => t.text)).toEqual(['a', 'b']);
    });
    it('any level, any case, trailing hashes ignored', () => {
        expect(readAgenda('### agenda ###\n- [ ] a\n').found).toBe(true);
        expect(readAgenda('## Agenda items\n- [ ] a\n').found).toBe(false);
    });
    it('a heading inside a code block or the properties is not the section', () => {
        expect(readAgenda('---\nx: 1\n---\n```\n## Agenda\n- [ ] a\n```\n').found).toBe(false);
    });
    it('a ticked topic is not open', () => {
        expect(openTopics('## Agenda\n- [X] a\n- [ ] b\n').map((t) => t.text)).toEqual(['b']);
    });
    it('no section: no topics', () => {
        expect(openTopics('- [ ] loose\n')).toEqual([]);
    });
    it('reads a CRLF note', () => {
        expect(openTopics('## Agenda\r\n\r\n- [ ] a\r\n').map((t) => t.raw)).toEqual(['- [ ] a']);
    });
});

describe('insertTopic', () => {
    it('adds after the last topic and the lines indented under it, keeping every other byte', () => {
        const r = insertTopic(NOTE, '- [ ] New');
        expect(r.text).toBe(NOTE.replace('  - [ ] nested\n', '  - [ ] nested\n- [ ] New\n'));
        expect(r.text.split('\n')[r.line]).toBe('- [ ] New');
    });
    it('adds under the heading of a section with no topic', () => {
        const r = insertTopic('## Agenda\n\nText\n', '- [ ] New');
        expect(r.text).toBe('## Agenda\n\n- [ ] New\nText\n');
    });
    it('adds a heading at the end when there is none', () => {
        const r = insertTopic('Body\n', '- [ ] New');
        expect(r.text).toBe('Body\n\n## Agenda\n\n- [ ] New\n');
        expect(r.text.split('\n')[r.line]).toBe('- [ ] New');
    });
    it('a false heading in a code block does not take the topic', () => {
        const r = insertTopic('```\n## Agenda\n```\n', '- [ ] New');
        expect(r.text).toBe('```\n## Agenda\n```\n\n## Agenda\n\n- [ ] New\n');
    });
    it('keeps CRLF', () => {
        const r = insertTopic('## Agenda\r\n\r\n- [ ] a\r\n', '- [ ] b');
        expect(r.text).toBe('## Agenda\r\n\r\n- [ ] a\r\n- [ ] b\r\n');
    });
    it('a note that ends without a line end keeps ending that way', () => {
        expect(insertTopic('## Agenda\n- [ ] a', '- [ ] b').text).toBe('## Agenda\n- [ ] a\n- [ ] b');
    });
    it('an empty note gets the heading and the topic', () => {
        expect(insertTopic('', '- [ ] a').text).toBe('## Agenda\n\n- [ ] a\n');
    });
});

describe('insertTopic after a topic with an indented code block', () => {
    it('goes after the whole block, never inside it, even where the block has a blank line', () => {
        const note = '## Agenda\n\n- [ ] First\n  ```\n  one\n\n  two\n  ```\n\n## Notes\n';
        const r = insertTopic(note, '- [ ] New');
        expect(r.text).toBe('## Agenda\n\n- [ ] First\n  ```\n  one\n\n  two\n  ```\n- [ ] New\n\n## Notes\n');
        expect(openTopics(r.text).map((t) => t.raw)).toEqual(['- [ ] First', '- [ ] New']);
    });
    it('a blank line between two indented paragraphs of the topic stays inside the topic', () => {
        const note = '## Agenda\n- [ ] Existing\n    First paragraph\n\n    Second paragraph\n\n## Notes\n';
        expect(insertTopic(note, '- [ ] New').text).toBe('## Agenda\n- [ ] Existing\n    First paragraph\n\n    Second paragraph\n- [ ] New\n\n## Notes\n');
    });
    it('a code block that is not under the topic does not move the new line', () => {
        const note = '## Agenda\n\n- [ ] First\n```\ncode\n```\n';
        expect(insertTopic(note, '- [ ] New').text).toBe('## Agenda\n\n- [ ] First\n- [ ] New\n```\ncode\n```\n');
    });
});

describe('removeOpenTopic', () => {
    it('removes the one open line that reads exactly the same', () => {
        expect(removeOpenTopic(NOTE, '- [ ] First')).toBe(NOTE.replace('- [ ] First\n', ''));
    });
    it('refuses a line that is gone, edited, ticked or doubled', () => {
        expect(removeOpenTopic(NOTE, '- [ ] Missing')).toBeNull();
        expect(removeOpenTopic(NOTE, '- [ ] Done one')).toBeNull();
        expect(removeOpenTopic('## Agenda\n- [ ] a\n- [ ] a\n', '- [ ] a')).toBeNull();
        expect(removeOpenTopic('## Agenda\n- [x] a\n', '- [ ] a')).toBeNull();
    });
    it('topicsEqual counts open and ticked alike', () => {
        expect(topicsEqual('## Agenda\n- [ ] a\n- [x] a\n', '- [ ] a')).toHaveLength(1);
    });
});
