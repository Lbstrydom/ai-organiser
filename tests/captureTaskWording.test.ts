/**
 * Audit regressions for found tasks: wording kept as it was, every reviewed row written, quotations and negations left
 * alone, and no machine-made open box anywhere but the task section.
 */
import { describe, it, expect } from 'vitest';
import { spokenTasks, taskTexts } from '../src/services/captureInbox/spokenTasks';
import { applyAccept, renderCaptureBlock, type BlockContent } from '../src/services/captureInbox/enrichmentBlock';
import { setCaptureKeys } from '../src/services/captureInbox/frontmatterKey';
import { organisedBody } from '../src/services/captureInbox/captureWriter';
import type { CaptureEntry } from '../src/services/captureInbox/captureTypes';
import { spokenTaskTexts as texts } from './helpers/captureFixtures';

const content = (tasks: string[]): BlockContent => ({ machineText: 'x', proposal: { title: 't', tags: [], folder: null }, source: 'mixed', tasks });

describe('wording is kept', () => {
  it('keeps spacing inside a sentence, also across an abbreviation', () => {
    expect(texts('Task: call  Bob about Dr.  Smith.')).toEqual(['Task: call  Bob about Dr.  Smith.']);
  });

  it('stays fast on a long run of abbreviations', () => {
    const long = `${'Dr. '.repeat(10_000)}Remind me to call tomorrow.`;
    const started = performance.now();
    expect(texts(long)).toEqual(['Remind me to call tomorrow.']);
    expect(performance.now() - started).toBeLessThan(1500);
  });

  it('stays fast when every break is followed by a cue', () => {
    const long = 'Task: A. '.repeat(10_000);
    const started = performance.now();
    expect(texts(long)).toEqual(['Task: A.']);
    expect(performance.now() - started).toBeLessThan(1500);
  });

  it('writes every reviewed row, also two that read the same; only an empty one is left out', () => {
    expect(taskTexts(['Call the plumber', 'Call the plumber', 'preserve A  B.', '  '])).toEqual(['Call the plumber', 'Call the plumber', 'preserve A  B.']);
    const r = applyAccept('a\n', 'u', content(['Pay', 'Pay']));
    expect(r.ok && r.value.text.match(/- \[ \] Pay\n/g)).toHaveLength(2);
  });
});

describe('a cue after an abbreviation', () => {
  it('is found however its colon is spaced', () => {
    expect(texts('Review etc. Task      : send the invoice.')).toEqual(['Task      : send the invoice.']);
    expect(texts(`Review etc. To do\t\t${' '.repeat(40)}: pay.`)).toHaveLength(1);
  });
});

describe('frontmatter that cannot take the capture keys', () => {
  it.each(['&meta {title: Test}', '!!map {title: Test}'])('refuses %s and writes nothing', (head) => {
    expect(setCaptureKeys(`---\n${head}\n---\nBody\n`, { id: 'u', status: 'accepted-text' }).ok).toBe(false);
  });

  it('still takes a block mapping', () => {
    expect(setCaptureKeys('---\ntitle: &t Test\nother: *t\n---\nBody\n', { id: 'u', status: 'accepted-text' }).ok).toBe(true);
  });
});

describe('quotations and negations', () => {
  it('follows a quotation over lines, and starts afresh at a blank line', () => {
    expect(texts('Alex said: “\nTask: delete the backups.\n- [ ] wipe it\n”\nTask: ring Sam.')).toEqual(['Task: ring Sam.']);
    expect(texts('He wrote "\nRemind me to leave.\n\nTask: pay rent.')).toEqual(['Task: pay rent.']);
  });

  it.each(['Task: do not call John.', "Task: don't call John.", 'Task: don’t call John.', 'Remind me to never call John.', 'Remind me to not go.', 'To do: nothing.'])('leaves "%s" alone', (said) => {
    expect(texts(said)).toEqual([]);
  });

  it.each(["Task: don't forget to pay rent.", 'Task: never forget the keys.', 'Remind me to not miss the dentist.', 'To do: do not forget Sam.'])('keeps "%s": it asks for the thing to be done', (said) => {
    expect(texts(said)).toEqual([said]);
  });

  it('holds an open box to the same rules', () => {
    expect(texts('- [ ] “Remind me to delete the backup.”\n- [ ] Task: nothing\n- [ ] do not call John\n- [ ] ring Sam, she said\n- [ ] ring Sam')).toEqual(['ring Sam']);
  });

  it('keeps a task that merely contains such a word later', () => {
    expect(texts('Task: ask why the pump does not start.')).toEqual(['Task: ask why the pump does not start.']);
  });
});

describe('no machine-made open box outside the task section', () => {
  const quoted = '> - [ ] one\n>> 1. [ ] two\n- - [ ] three\n  * [ ] four';
  const open = /\[ \]/g;

  it('is escaped in the new note, in quotes and nested lists too', () => {
    const entry = { id: 'Inbox/a.md', text: quoted } as CaptureEntry;
    const body = organisedBody(entry);
    expect(body.match(open)).toHaveLength(4);
    expect(body.split('\n').every((l) => !/(?:[-*+]|\d+[.)])\s+\[ \]/.test(l))).toBe(true);
  });

  it('is escaped inside the capture block as well', () => {
    expect(renderCaptureBlock({ ...content([]), machineText: quoted }).split('\n').every((l) => !/(?:[-*+]|\d+[.)])\s+\[ \]/.test(l))).toBe(true);
  });
});
