/**
 * The layout seam of meeting notes: the note's own `aio-layout` property decides which heading holds its actions (`## Actions`, or
 * `## Next steps` in a brief note), and every reader of the actions section asks the seam. A note without the property reads exactly
 * as before; a person's own `## Next steps` in it stays plain text. Writing and sending refuse a note that does not say clearly which
 * layout it is in. The meeting is invented.
 */
import { describe, expect, it } from 'vitest';
import { GUIDANCE_CODES } from '../src/core/friendlyErrors';
import { DEFAULT_SETTINGS, migrateOldSettings } from '../src/core/settings';
import { en } from '../src/i18n/en';
import {
    actionsForWrite, actionsHeadingFor, actionsHeadingLine, actionsHeadingOf, actionsSection, layoutGuard, layoutOf, moveActions, parseMeetingActions,
} from '../src/services/meetingPipeline/meetingActions';
import { putOwned } from '../src/services/meetingPipeline/meetingDocs/ownedBlock';
import { TASKS_BLOCK } from '../src/services/meetingPipeline/meetingDocs/taskBlock';
import { execLayoutOn } from '../src/services/meetingPipeline/meetingFunctions';
import { ACTIONS_GUIDANCE, ACTIONS_HEADING, NEXT_STEPS_HEADING, lintMeetingNote, renderActions, type MeetingAction } from '../src/services/meetingPipeline/meetingNoteFormat';
import { swapActions, untouchedActions, withoutGuidance } from '../src/services/meetingPipeline/remakeActions';
import { linesAsWritten } from '../src/services/meetingPipeline/writtenActions';
import { reviewButtonLine } from '../src/ui/meetingActionsButton';

const FM = (extra = ''): string => `---
source: plaud
aio-meeting-id: 00000001-1111-4111-8111-111111111111
aio-note-type: meeting
aio-actions: pending${extra}
cssclasses:
  - ai-organiser-meeting
---
`;
const BODY = (heading: string, marker = '<!-- aio:meeting-glance write=w1 -->'): string => `
# Garden party

${marker}
## At a glance

The party is in the garden.
<!-- /aio:meeting-glance -->

${heading}

### Anna
- [ ] Order the hedge plants [due:: 2026-12-18] [at:: 00:20] ^aio-faxkqv
- [ ] Share the photos [at:: 01:30] ^aio-w1dcnx

### Ben
- [ ] Call the neighbour ^aio-29kif6

<!-- aio:meeting-minutes -->
## Detailed minutes

- The party is in the garden (00:40)
<!-- /aio:meeting-minutes -->
`;
/** The same note in each layout; the brief one has its property line in place of `source:`, so line numbers match. */
const CLASSIC = FM() + BODY(ACTIONS_HEADING);
const BRIEF = FM().replace('source: plaud', 'aio-layout: brief') + BODY(NEXT_STEPS_HEADING, '<!-- aio:meeting-glance layout=brief write=w1 -->');
const ACTIONS: MeetingAction[] = [
    { text: 'Order the hedge plants', owner: 'Anna', due: '2026-12-18', at: '00:20', evidence: { state: 'agreed', ownerGround: 'promised' } as never },
    { text: 'Share the photos', owner: 'Anna', at: '01:30', evidence: { state: 'agreed', ownerGround: 'promised' } as never },
    { text: 'Call the neighbour', owner: 'Ben', evidence: { state: 'agreed', ownerGround: 'asked' } as never },
];
const WRITTEN = [
    { person: 'Anna', line: '- [ ] Order the hedge plants [due:: 2026-12-18] [at:: 00:20] ^aio-faxkqv' },
    { person: 'Anna', line: '- [ ] Share the photos [at:: 01:30] ^aio-w1dcnx' },
    { person: 'Ben', line: '- [ ] Call the neighbour ^aio-29kif6' },
];

describe('the setting', () => {
    it('is off by default and after a migration of anything but true', () => {
        expect(DEFAULT_SETTINGS.meetingExecLayout).toBe(false);
        for (const v of [undefined, 'true', 1, null]) {
            const o: Record<string, unknown> = { meetingExecLayout: v };
            migrateOldSettings(o as never);
            expect(o.meetingExecLayout).toBe(false);
        }
        const on: Record<string, unknown> = { meetingExecLayout: true };
        migrateOldSettings(on as never);
        expect(on.meetingExecLayout).toBe(true);
    });
    it('is wanted only with the whole reading and the functions', () => {
        const all = { meetingReadWhole: true, meetingNoteFunctions: true, meetingExecLayout: true };
        expect(execLayoutOn(all)).toBe(true);
        expect(execLayoutOn({ ...all, meetingExecLayout: false })).toBe(false);
        expect(execLayoutOn({ ...all, meetingNoteFunctions: false })).toBe(false);
        expect(execLayoutOn({ ...all, meetingReadWhole: false })).toBe(false);
        expect(execLayoutOn({ ...all, minutesStyle: 'smart-brevity' })).toBe(false);
    });
    it('has a sentence-case name and a description in the settings', () => {
        expect(en.meetingPipeline.execLayoutName).toBe('Brief layout for meeting notes');
        expect(en.meetingPipeline.execLayoutDesc).toContain('Needs Read the whole meeting at once and Minutes by what the meeting did.');
    });
});

describe('the note says its layout', () => {
    it('is brief only with aio-layout: brief in the opening frontmatter', () => {
        expect(layoutOf(CLASSIC)).toBe('classic');
        expect(layoutOf(BRIEF)).toBe('brief');
        expect(layoutOf(BRIEF.replace('aio-layout: brief', 'aio-layout: "brief"'))).toBe('brief');
        expect(layoutOf(BRIEF.replace(/\n/g, '\r\n'))).toBe('brief');
        // In the body, or in frontmatter that cannot be read, it says nothing
        expect(layoutOf(`${CLASSIC}\naio-layout: brief\n`)).toBe('classic');
        expect(layoutOf(BRIEF.replace(/^---\n/, '--\n'))).toBe('classic');
        expect(layoutOf(BRIEF.replace('aio-layout: brief', 'aio-layout: Brief'))).toBe('classic');
        expect(actionsHeadingOf(CLASSIC)).toBe(ACTIONS_HEADING);
        expect(actionsHeadingOf(BRIEF)).toBe(NEXT_STEPS_HEADING);
        expect(actionsHeadingFor('brief')).toBe('## Next steps');
    });
});

const strip = (t: string) => parseMeetingActions(t, ['Anna'], false).lines;

describe('every reader of the actions section reads a brief note as it reads the classic one', () => {
    it('parses the same actions, at the same lines', () => {
        expect(strip(BRIEF)).toHaveLength(3);
        expect(strip(BRIEF)).toEqual(strip(CLASSIC));
        expect(actionsSection(BRIEF)?.first).toBe(actionsSection(CLASSIC)?.first);
    });
    it('puts the review button on the Next steps heading', () => {
        const n = actionsHeadingLine(BRIEF)!;
        expect(BRIEF.split('\n')[n - 1]).toBe(NEXT_STEPS_HEADING);
        expect(reviewButtonLine(BRIEF)).toBe(n);
        expect(reviewButtonLine(CLASSIC)).toBe(n);
    });
    it('tells an untouched list, swaps it on a remake and leaves the guidance line only where the app put it', () => {
        const section = untouchedActions(BRIEF, ['Anna'], new Set(), WRITTEN);
        expect(section?.startsWith(NEXT_STEPS_HEADING)).toBe(true);
        expect(section!.slice(NEXT_STEPS_HEADING.length)).toBe(untouchedActions(CLASSIC, ['Anna'], new Set(), WRITTEN)!.slice(ACTIONS_HEADING.length));
        const fresh = renderActions([{ text: 'Plant the hedge', owner: 'Ben' }], { writeId: 'w2', myNames: ['Anna'], grouped: true, lean: true, heading: NEXT_STEPS_HEADING, actionIds: ['aaaaaa'] });
        expect(fresh.startsWith(`${NEXT_STEPS_HEADING}\n`)).toBe(true);
        const swapped = swapActions(BRIEF, section!, `<!-- x -->\n\n${fresh}\n<!-- aio:meeting-minutes -->\n`);
        expect(swapped).not.toBeNull();
        expect(strip(swapped!).map((l) => l.text)).toEqual(['Plant the hedge']);
        const guided = BRIEF.replace(`${NEXT_STEPS_HEADING}\n\n`, `${NEXT_STEPS_HEADING}\n\n${ACTIONS_GUIDANCE}\n\n`);
        expect(withoutGuidance(guided)).toBe(BRIEF);
    });
    it('keeps the record of the lines as written', () => {
        expect(linesAsWritten(BRIEF, ACTIONS, ['Anna'])).toEqual(linesAsWritten(CLASSIC, ACTIONS, ['Anna']));
        expect(linesAsWritten(BRIEF, ACTIONS, ['Anna'])).toHaveLength(3);
    });
    it('moves an action to another owner', () => {
        const moved = moveActions(BRIEF, new Map([['aio-29kif6', 'Anna']]), 'Anna');
        expect(moved).not.toBeNull();
        expect(strip(moved!).find((l) => l.blockId === 'aio-29kif6')?.heading).toBe('Anna');
    });
    it('lints a body under the heading of its layout', () => {
        const body = BRIEF.slice(BRIEF.indexOf('<!-- aio:meeting-glance'));
        expect(lintMeetingNote(body, NEXT_STEPS_HEADING)).toEqual([]);
        expect(lintMeetingNote(body.replace('^aio-29kif6', ''), NEXT_STEPS_HEADING).map((p) => p.code)).toEqual(['action-id']);
    });
    it('places an owned block before the actions of a note without a glance block', () => {
        const bare = (fm: string, h: string): string => `${fm}\n# Garden party\n\n${h}\n\n- [ ] Call the neighbour ^aio-29kif6\n`;
        const block = `${TASKS_BLOCK.open}\n${TASKS_BLOCK.heading}\n${TASKS_BLOCK.close}`;
        const brief = putOwned(TASKS_BLOCK, bare(FM('\naio-layout: brief'), NEXT_STEPS_HEADING), block);
        expect(brief.indexOf(TASKS_BLOCK.open)).toBeLessThan(brief.indexOf(NEXT_STEPS_HEADING));
        expect(brief.indexOf(TASKS_BLOCK.open)).toBeGreaterThan(brief.indexOf('# Garden party'));
        // The same note without the property: Next steps is plain text, so the block goes at the end, as before
        const own = putOwned(TASKS_BLOCK, bare(FM(), NEXT_STEPS_HEADING), block);
        expect(own.indexOf(TASKS_BLOCK.open)).toBeGreaterThan(own.indexOf(NEXT_STEPS_HEADING));
    });
});

describe('every consumer finds the same actions section', () => {
    const example = (t: string, h: string): string => t.replace('# Garden party\n', `# Garden party\n\n\`\`\`\n${h}\n- [ ] Example ^aio-eeeeee\n\`\`\`\n\n## Example\n\nText.\n`);
    for (const [name, base, h] of [['brief', BRIEF, NEXT_STEPS_HEADING], ['classic', CLASSIC, ACTIONS_HEADING]] as const) {
        for (const crlf of [false, true]) {
            it(`skips a fenced example heading and takes a heading with trailing spaces (${name}${crlf ? ', CRLF' : ''})`, () => {
                let t = example(base, h).replace(`\n${h}\n\n### Anna`, `\n${h}  \n\n### Anna`);
                if (crlf) t = t.replace(/\n/g, '\r\n');
                expect(strip(t).map((l) => l.blockId)).toEqual(['aio-faxkqv', 'aio-w1dcnx', 'aio-29kif6']);
                const section = untouchedActions(t, ['Anna'], new Set(), WRITTEN);
                expect(section?.startsWith(`${h}  `)).toBe(true);
                expect(linesAsWritten(t, ACTIONS, ['Anna']).map((l) => l.id)).toEqual(['aio-faxkqv', 'aio-w1dcnx', 'aio-29kif6']);
                const bare = t.slice(0, t.indexOf('<!-- aio:meeting-glance')) + t.slice(t.indexOf(`${h}  `));
                const block = `${TASKS_BLOCK.open}\n${TASKS_BLOCK.heading}\n${TASKS_BLOCK.close}`;
                const placed = putOwned(TASKS_BLOCK, bare.replace(/<!-- \/?aio:meeting-minutes -->/g, ''), block);
                expect(placed.indexOf(TASKS_BLOCK.open)).toBeGreaterThan(placed.indexOf('## Example'));
                expect(placed.indexOf(TASKS_BLOCK.open)).toBeLessThan(placed.indexOf(`${h}  `));
            });
        }
    }
});

describe('the section bounds follow CommonMark', () => {
    it('ends at a level-2 heading indented by up to three spaces', () => {
        const t = BRIEF.replace('### Ben\n', '   ## Later\n\n### Ben\n');
        expect(strip(t).map((l) => l.blockId)).toEqual(['aio-faxkqv', 'aio-w1dcnx']);
        // Four spaces is code, not a heading
        expect(strip(BRIEF.replace('### Ben\n', '    ## Later\n\n### Ben\n'))).toHaveLength(3);
    });
    it('takes ``` with a backtick after it for inline code, not a fence', () => {
        const t = BRIEF.replace('### Anna\n', '### Anna\n```example``` inline\n');
        expect(strip(t).map((l) => l.blockId)).toEqual(['aio-faxkqv', 'aio-w1dcnx', 'aio-29kif6']);
        // A tilde fence may carry backticks in its info string
        const tilde = BRIEF.replace('### Anna\n', '### Anna\n~~~ a`b\n- [ ] In code ^aio-cccccc\n~~~\n');
        expect(strip(tilde).map((l) => l.blockId)).toEqual(['aio-faxkqv', 'aio-w1dcnx', 'aio-29kif6']);
    });
});

describe('a note without the property reads as before', () => {
    it('takes a person\'s own Next steps for plain text, and finds no actions under it', () => {
        const own = FM() + BODY(NEXT_STEPS_HEADING);
        expect(strip(own)).toEqual([]);
        expect(actionsHeadingLine(own)).toBeNull();
        expect(untouchedActions(own, ['Anna'], new Set(), WRITTEN)).toBeNull();
        expect(linesAsWritten(own, ACTIONS, ['Anna'])).toEqual([]);
    });
    it('reads only the Actions section of a classic note that also has a Next steps heading', () => {
        const both = CLASSIC.replace('<!-- aio:meeting-minutes -->', `${NEXT_STEPS_HEADING}\n- [ ] Not an action ^aio-zzzzzz\n\n<!-- aio:meeting-minutes -->`);
        expect(strip(both).map((l) => l.text)).toEqual(strip(CLASSIC).map((l) => l.text));
    });
    it('ignores the heading inside fenced code, and reads CRLF notes', () => {
        const fenced = BRIEF.replace('# Garden party\n', '# Garden party\n\n```\n## Next steps\n- [ ] Example ^aio-eeeeee\n```\n');
        expect(strip(fenced).map((l) => l.text)).toEqual(strip(BRIEF).map((l) => l.text));
        const crlf = BRIEF.replace(/\n/g, '\r\n');
        expect(strip(crlf).map((l) => l.blockId)).toEqual(strip(BRIEF).map((l) => l.blockId));
        expect(untouchedActions(crlf, ['Anna'], new Set(), WRITTEN)).not.toBeNull();
    });
});

describe('writing and sending refuse a note that does not say its layout clearly', () => {
    it('lets a classic note and a brief note with its property through', () => {
        expect(layoutGuard(CLASSIC)).toEqual({ ok: true, value: 'classic' });
        expect(layoutGuard(BRIEF)).toEqual({ ok: true, value: 'brief' });
        // The property wins when the marker is gone
        expect(layoutGuard(BRIEF.replace(' layout=brief', ''))).toEqual({ ok: true, value: 'brief' });
        // A brief marker shown as an example in fenced code is the person's text
        expect(layoutGuard(CLASSIC.replace('# Garden party\n', '# Garden party\n\n```\n<!-- aio:meeting-glance layout=brief write=w0 -->\n```\n'))).toEqual({ ok: true, value: 'classic' });
    });
    it('refuses when the property was deleted, the frontmatter cannot be read, or the value is unknown', () => {
        const refused = { ok: false, error: 'meeting-note-layout-unclear' };
        expect(layoutGuard(BRIEF.replace('aio-layout: brief\n', ''))).toEqual(refused);
        expect(layoutGuard(BRIEF.replace(/^---\n/, '--\n'))).toEqual(refused);
        expect(layoutGuard(BRIEF.replace('aio-layout: brief', 'aio-layout: classic'))).toEqual(refused);
        expect(layoutGuard(CLASSIC.replace('source: plaud', 'aio-layout: fancy'))).toEqual(refused);
        expect(actionsForWrite(BRIEF.replace('aio-layout: brief\n', ''), ['Anna'], false)).toEqual(refused);
    });
    it('sees the brief marker past a line of inline code that only looks like a fence (one fence rule with the actions reader)', () => {
        const refused = { ok: false, error: 'meeting-note-layout-unclear' };
        const inline = BRIEF.replace('aio-layout: brief\n', '').replace('# Garden party\n', '# Garden party\n\n```x```\n');
        expect(layoutGuard(inline)).toEqual(refused);
        // Tab-indented backticks are no fence either (CommonMark: up to three spaces)
        expect(layoutGuard(BRIEF.replace('aio-layout: brief\n', '').replace('# Garden party\n', '# Garden party\n\n\t```\n'))).toEqual(refused);
    });
    it('reads the property as YAML: a comment or quotes around brief are still brief', () => {
        for (const v of ['brief # executive layout', '"brief" # executive layout', "'brief'"]) {
            const t = BRIEF.replace('aio-layout: brief', `aio-layout: ${v}`);
            expect(layoutOf(t)).toBe('brief');
            expect(layoutGuard(t)).toEqual({ ok: true, value: 'brief' });
            expect(layoutOf(t.replace(/\n/g, '\r\n'))).toBe('brief');
        }
    });
    it('refuses malformed frontmatter or a property given twice, and reads them as classic', () => {
        const refused = { ok: false, error: 'meeting-note-layout-unclear' };
        const broken = BRIEF.replace('aio-note-type: meeting', 'aio-note-type: "meeting');
        const twice = [BRIEF.replace('aio-layout: brief', 'aio-layout: brief\naio-layout: classic'), BRIEF.replace('aio-layout: brief', 'aio-layout: classic\naio-layout: brief')];
        for (const t of [broken, broken.replace(' layout=brief', ''), ...twice, ...twice.map((x) => x.replace(' layout=brief', ''))]) {
            expect(layoutGuard(t)).toEqual(refused);
            expect(layoutOf(t)).toBe('classic');
        }
        // Frontmatter that cannot be read and names no layout, with no brief marker: classic, as every note before the layout
        const old = CLASSIC.replace('aio-note-type: meeting', 'aio-note-type: "meeting');
        expect(layoutGuard(old)).toEqual({ ok: true, value: 'classic' });
        expect(strip(old)).toEqual(strip(CLASSIC));
    });
    it('gives the parsed actions when the layout is clear', () => {
        const r = actionsForWrite(BRIEF, ['Anna'], false);
        expect(r.ok && r.value.lines).toEqual(strip(BRIEF));
    });
    it('has guidance for the refusal', () => {
        expect(GUIDANCE_CODES).toContain('meeting-note-layout-unclear');
        expect(en.guidance['meeting-note-layout-unclear'].message).toMatch(/^Nothing was changed,/);
        // For a lost property the one validated recovery is restoring it (plan D6b); a second heading is renamed. Nothing is ever removed.
        expect(en.guidance['meeting-note-layout-unclear'].nextStep).toContain('aio-layout: brief');
        expect(en.guidance['meeting-note-layout-unclear'].nextStep).not.toMatch(/remove/i);
    });
});
