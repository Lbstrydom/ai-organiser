/**
 * Drift guard for the `weekly-review` skill (docs/skills/weekly-review/SKILL.md): its examples go through the plugin's own
 * hand-back parser, the sweep guard and the capture text-first rules exactly as the skill says they will.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { looksLikeHandback, parseHandoff } from '../src/services/aiWorkspaces/handoffParser';
import { buildSnapshot, parseSnapshotMetadata } from '../src/services/inboxSweep/noteSnapshot';
import { exclusionReason, guardSnapshot, policyRevisionOf, type SweepPolicy } from '../src/services/inboxSweep/sweepGuard';
import { usableText, wordCount } from '../src/services/captureInbox/textFirst';
import { VALID_GTD_CONTEXTS } from '../src/services/validators/constants';

const skill = readFileSync(join(__dirname, '..', 'docs', 'skills', 'weekly-review', 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
const DROP = '0 Inbox/From Claude/Website relaunch - 2026-12-14 - weekly review.md';
const policy: SweepPolicy = { excludedFolders: [], excludedTags: [], excludedProperties: [], excludedTerms: [], protectedFolders: [], maxNoteChars: 20_000 };

function blocks(kind: string): string[] {
  const re = new RegExp(`<!-- weekly-review:${kind} -->\\n\`\`\`markdown\\n([\\s\\S]*?)\\n\`\`\`\\n`, 'g');
  return [...skill.matchAll(re)].map((m) => `${m[1]}\n`);
}
const handbacks = blocks('example handback');
const overviews = blocks('example overview');

describe('weekly-review skill', () => {
  const head = /^---\n([\s\S]*?)\n---\n/.exec(skill)?.[1].split('\n') ?? [];
  const field = (k: string) => head.find((l) => l.startsWith(`${k}:`))?.slice(k.length + 1).trim() ?? '';

  it('has a valid name and a description within the upload limits', () => {
    expect(field('name')).toBe('weekly-review');
    expect(field('name')).not.toMatch(/claude|anthropic/i);
    expect(field('description').length).toBeGreaterThan(50);
    expect(field('description').length).toBeLessThanOrEqual(1024);
    expect(field('description')).not.toMatch(/[<>]/);
  });

  it('every fenced block carries a marker, so no example escapes these checks', () => {
    const fences = skill.split('\n').filter((l) => /^```\S/.test(l)).length;
    expect(fences).toBe(handbacks.length + overviews.length);
    expect(handbacks).toHaveLength(1);
    expect(overviews).toHaveLength(1);
  });

  it('the project review parses cleanly with its project id and the plugin recognises it as a hand-back', () => {
    const p = parseHandoff(handbacks[0], [...VALID_GTD_CONTEXTS]);
    expect(p.status).toBe('ok');
    expect(p.reasons).toEqual([]);
    expect(p.warnings).toEqual([]);
    expect(p.projectId).toBe('3f2b8f4e-1c2d-4e5f-8a6b-7c8d9e0f1a2b');
    expect(p.decisions.every((d) => d.claim === 'suggested')).toBe(true);
    expect(p.actions).toHaveLength(3);
    expect(p.actions[1]).toMatchObject({ waiting: 'Sam' });
    expect(looksLikeHandback(handbacks[0])).toBe(true);
  });

  it('the overview is plain text: usable by the capture inbox, not a hand-back', () => {
    expect(looksLikeHandback(overviews[0])).toBe(false);
    expect(wordCount(usableText(overviews[0], 'Weekly review 2026-12-14 (1 of 1)'))).toBeGreaterThanOrEqual(10);
  });

  it.each([...handbacks, ...overviews].map((e, i) => [i, e] as const))('example %i passes the sweep guard and writes no plugin-owned key', async (_i, text) => {
    const meta = parseSnapshotMetadata(text);
    expect(meta.frontmatterOk).toBe(true);
    expect(meta.properties['created-by']).toEqual(['claude']);
    expect(exclusionReason(DROP, text, policy)).toBeNull();
    const revision = await policyRevisionOf(policy);
    expect(guardSnapshot(await buildSnapshot(DROP, text, revision), policy, revision).allowed).toBe(true);
    expect(text).not.toMatch(/\baio-(id|role)\b/);
    expect(text).not.toMatch(/\bcapture-(id|status)\b/);
    expect(text).not.toMatch(/<!--\s*aio:/);
  });
});
