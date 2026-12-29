/**
 * Generic frontmatter helpers for plugin-owned keys, as pure INSERTIONS: nothing the user wrote is re-serialised,
 * re-ordered or re-quoted (the same discipline as `captureInbox/frontmatterKey.ts`, which is specific to the capture keys).
 * Judged by what the YAML MEANS: scalar, list, flow-style, null-like and unparseable frontmatter cannot take more keys.
 */
import * as yaml from 'js-yaml';
import { Result, ok, err } from '../core/result';
import { eolOf } from './smallHelpers';

const OPENER = /^---[ \t]*\r?\n/;
const CLOSER_LINE = /^(?:---|\.\.\.)[ \t]*\r?$/;

interface Region { bodyStart: number; closerStart: number; end: number }

function findFrontmatter(text: string): Region | 'unclosed' | null {
    const open = OPENER.exec(text);
    if (!open) return null;
    let at = open[0].length;
    while (at <= text.length) {
        const nl = text.indexOf('\n', at);
        const lineEnd = nl === -1 ? text.length : nl;
        if (CLOSER_LINE.test(text.slice(at, lineEnd))) return { bodyStart: open[0].length, closerStart: at, end: nl === -1 ? text.length : nl + 1 };
        if (nl === -1) break;
        at = nl + 1;
    }
    return 'unclosed';
}


/** A YAML-safe scalar: anything YAML would type as a non-string, or that holds `:`/`#`, is quoted. */
export function yamlScalar(value: string): string {
    const plain = /^[A-Za-z0-9_][A-Za-z0-9_./ -]*$/.test(value) && !/\s$/.test(value)
        && !/^(?:true|false|null|yes|no|on|off|y|n|~)$/i.test(value)
        && !/^[+-]?(?:\d[\d_]*)(?:\.[\d_]*)?(?:e[+-]?\d+)?$/i.test(value)
        && !/^0[xob]/i.test(value)
        && !/^\d{4}-\d{1,2}-\d{1,2}/.test(value);
    return plain ? value : JSON.stringify(value);
}

/** The raw text between the frontmatter fences. Empty when the note has none; the whole note when the fence never closes (nothing is excluded then). */
export function frontmatterText(text: string): string {
    const region = findFrontmatter(text);
    if (region === null) return '';
    return region === 'unclosed' ? text : text.slice(region.bodyStart, region.closerStart);
}

/** The frontmatter as a plain record, or null when the note has none, it is unreadable, or it is not a mapping. */
export function readFrontmatterRecord(text: string): Record<string, unknown> | null {
    const region = findFrontmatter(text);
    if (region === null || region === 'unclosed') return null;
    try {
        const parsed: unknown = yaml.load(text.slice(region.bodyStart, region.closerStart));
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
    } catch {
        return null;
    }
}

export interface InsertKeysResult {
    text: string;
    /** The frontmatter pair was created by this insertion */
    frontmatterCreated: boolean;
}

/**
 * Append `key: value` lines (string values) at the end of the frontmatter, creating the pair when the note has none.
 * Refuses, writing nothing, when a frontmatter block never closes or cannot take more keys (`frontmatter-unreadable`), or
 * when any of the keys is already there in any spelling (`frontmatter-key-exists`).
 */
export function insertFrontmatterKeys(text: string, entries: ReadonlyArray<readonly [string, string]>): Result<InsertKeysResult> {
    const eol = eolOf(text);
    const lines = entries.map(([key, value]) => `${key}: ${yamlScalar(value)}${eol}`).join('');
    const region = findFrontmatter(text);
    if (region === 'unclosed') return err('frontmatter-unreadable');
    if (region === null) {
        const created = `---${eol}${lines}---${eol}${text}`;
        return verifyInserted(created, entries) ? ok({ text: created, frontmatterCreated: true }) : err('frontmatter-unreadable');
    }
    const body = text.slice(region.bodyStart, region.closerStart);
    let parsed: unknown;
    try {
        parsed = yaml.load(body);
    } catch {
        return err('frontmatter-unreadable');
    }
    if (parsed === null || parsed === undefined) {
        const meaningful = body.split('\n').map((l) => l.trim()).some((l) => l !== '' && !l.startsWith('#'));
        if (meaningful) return err('frontmatter-unreadable');
    } else {
        if (typeof parsed !== 'object' || Array.isArray(parsed)) return err('frontmatter-unreadable');
        const first = body.split('\n').map((l) => l.trim()).find((l) => l !== '' && !l.startsWith('#'));
        if (first !== undefined && first.startsWith('{')) return err('frontmatter-unreadable');
        const own = parsed as Record<string, unknown>;
        if (entries.some(([key]) => Object.hasOwn(own, key))) return err('frontmatter-key-exists');
    }
    const lineHas = (line: string, key: string): boolean => new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:`).test(line.replace(/\r$/, ''));
    if (body.split('\n').some((l) => entries.some(([key]) => lineHas(l, key)))) return err('frontmatter-key-exists');
    const next = text.slice(0, region.closerStart) + lines + text.slice(region.closerStart);
    return verifyInserted(next, entries) ? ok({ text: next, frontmatterCreated: false }) : err('frontmatter-unreadable');
}

/** The result must still be a mapping that holds every new key with exactly the string that was meant. */
function verifyInserted(text: string, entries: ReadonlyArray<readonly [string, string]>): boolean {
    const record = readFrontmatterRecord(text);
    return !!record && entries.every(([key, value]) => record[key] === value);
}

/**
 * Replace the value of one top-level `key: value` line in the frontmatter, only when that line is a plain or quoted
 * scalar whose value `accepts`. Every other byte is kept. Refuses (`frontmatter-key-not-replaceable`), writing nothing,
 * when the note has no readable frontmatter, the key is missing, is not written as a one-line scalar (a list, a block, a
 * flow value), appears more than once, or the value is not one `accepts` takes.
 */
export function replaceFrontmatterScalar(text: string, key: string, accepts: (value: string) => boolean, next: string): Result<string> {
    return rewriteScalarLine(text, key, accepts,
        (m) => `${m.prefix}${yamlScalar(next)}${m.trailer}`,
        (after) => after[key] === next);
}

/**
 * Rename one top-level one-line scalar key, keeping its value (written plain or quoted as needed), its position, a
 * trailing comment and every other byte. Same refusals as `replaceFrontmatterScalar`, and also when `newKey` is already there.
 */
export function renameFrontmatterScalarKey(text: string, key: string, newKey: string, accepts: (value: string) => boolean): Result<string> {
    const record = readFrontmatterRecord(text);
    if (record && Object.hasOwn(record, newKey)) return err('frontmatter-key-not-replaceable');
    const current = record?.[key];
    return rewriteScalarLine(text, key, accepts,
        (m) => `${newKey}: ${yamlScalar(m.value)}${m.trailer}`,
        (after) => after[newKey] === current && !Object.hasOwn(after, key));
}

/** Remove one top-level one-line scalar key with its line. Same refusals as `replaceFrontmatterScalar`. */
export function removeFrontmatterScalar(text: string, key: string, accepts: (value: string) => boolean): Result<string> {
    return rewriteScalarLine(text, key, accepts, () => null, (after) => !Object.hasOwn(after, key));
}

interface ScalarLine { prefix: string; value: string; trailer: string }

function rewriteScalarLine(
    text: string, key: string, accepts: (value: string) => boolean,
    build: (line: ScalarLine) => string | null, verify: (after: Record<string, unknown>) => boolean,
): Result<string> {
    const region = findFrontmatter(text);
    if (region === null || region === 'unclosed') return err('frontmatter-key-not-replaceable');
    const record = readFrontmatterRecord(text);
    const current = record?.[key];
    if (typeof current !== 'string' || !accepts(current)) return err('frontmatter-key-not-replaceable');
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const keyLine = new RegExp(`^${escaped}[ \\t]*:`);
    const scalarLine = new RegExp(`^(${escaped}[ \\t]*:[ \\t]*)(['"]?)([^'"#\\r\\n]*?)\\2([ \\t]*(?:#[^\\r\\n]*)?)(\\r?)$`);
    const body = text.slice(region.bodyStart, region.closerStart);
    const lines = body.split('\n');
    const hits = lines.map((l, i) => (keyLine.test(l) ? i : -1)).filter((i) => i !== -1);
    if (hits.length !== 1) return err('frontmatter-key-not-replaceable');
    const m = scalarLine.exec(lines[hits[0]]);
    if (!m || m[3].trim() !== current) return err('frontmatter-key-not-replaceable');
    const built = build({ prefix: m[1], value: current, trailer: `${m[4]}${m[5]}` });
    if (built === null) lines.splice(hits[0], 1);
    else lines[hits[0]] = built;
    const out = text.slice(0, region.bodyStart) + lines.join('\n') + text.slice(region.closerStart);
    const after = readFrontmatterRecord(out) ?? (built === null && frontmatterText(out).trim() === '' ? {} : null);
    if (!after || !verify(after)) return err('frontmatter-key-not-replaceable');
    return ok(out);
}
