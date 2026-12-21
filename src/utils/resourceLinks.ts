/**
 * Pure helpers for putting "Find resources" results into a note as a
 * `## Resources` section of markdown links.
 */

import { decodeHtmlEntities } from './smallHelpers';
import { ok, type Result } from '../core/result';
import type { ApplyOutcome } from '../services/noteEdit/noteWritePort';
import { insertBeforeTrailingSectionsText } from '../services/noteEdit/noteMutation';

export interface ResourceLink {
    title: string;
    url: string;
    source: 'youtube' | 'web';
}

export const RESOURCES_HEADING = '## Resources';

function cleanTitle(title: string): string {
    return decodeHtmlEntities(title).replace(/<[^>]*>/g, '').replace(/[[\]]/g, '').replace(/\s+/g, ' ').trim();
}

/** Parentheses and spaces would end a markdown destination early, so they are percent-encoded. */
function encodeDestination(url: string): string {
    return url.trim().replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/\s/g, '%20');
}

/** `[title](url)` — what the per-row copy button puts on the clipboard. */
export function formatResourceMarkdown(r: ResourceLink): string {
    const title = cleanTitle(r.title) || r.url;
    return `[${title}](${encodeDestination(r.url)})`;
}

/** One list line. A YouTube result is a plain link line so embedded-content features pick it up. */
export function formatResourceLine(r: ResourceLink): string {
    if (r.source === 'youtube') {
        const title = cleanTitle(r.title);
        return title ? `- ${title}: ${r.url}` : `- ${r.url}`;
    }
    return `- ${formatResourceMarkdown(r)}`;
}

interface SectionRange { start: number; end: number }

/** The `## Resources` section, found outside front matter and code fences. */
function findResourcesSection(content: string): SectionRange | null {
    let offset = 0;
    let fence: { ch: string; len: number } | null = null;
    let start = -1;
    const lines = content.split('\n');
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const lineStart = offset;
        offset += line.length + 1;
        const trimmed = line.replace(/\r$/, '');
        if (i === 0 && trimmed === '---') {
            let j = 1;
            while (j < lines.length && lines[j].replace(/\r$/, '') !== '---') { offset += lines[j].length + 1; j++; }
            if (j < lines.length) { offset += lines[j].length + 1; i = j; }
            continue;
        }
        const f = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(trimmed);
        if (f) {
            if (fence === null) fence = { ch: f[1][0], len: f[1].length };
            else if (f[1][0] === fence.ch && f[1].length >= fence.len && f[2].trim() === '') fence = null;
            continue;
        }
        if (fence !== null) continue;
        if (start === -1) {
            if (/^## Resources[ \t]*$/i.test(trimmed)) start = lineStart;
        } else if (/^#{1,2} \S/.test(trimmed)) {
            return { start, end: lineStart };
        }
    }
    return start === -1 ? null : { start, end: content.length };
}

/** One key per resource: only the scheme and host are case-insensitive; path, query and fragment are kept as written. */
export function resourceKey(raw: string): string {
    const decoded = raw.trim().replace(/%28/gi, '(').replace(/%29/gi, ')').replace(/%20/g, ' ');
    try {
        const u = new URL(decoded);
        return `${u.protocol}//${u.host}${u.pathname}${u.search}${u.hash}`;
    } catch {
        return decoded;
    }
}

/** Every link address in a block of markdown: `](destination)` and bare URLs. */
function linkKeysIn(text: string): Set<string> {
    const keys = new Set<string>();
    for (const m of text.matchAll(/\]\(<?([^)\s>]+)/g)) keys.add(resourceKey(m[1]));
    const bare = text.replace(/\]\(<?[^)\s>]+>?\)/g, '');
    for (const m of bare.matchAll(/https?:\/\/[^\s)<>\]]+/g)) keys.add(resourceKey(m[0].replace(/[.,;:!?]+$/, '')));
    return keys;
}

/** The results not already linked in the note's Resources section. */
export function newResourceLinks(content: string, items: ResourceLink[]): ResourceLink[] {
    const section = findResourcesSection(content);
    const seen = section ? linkKeysIn(content.slice(section.start, section.end)) : new Set<string>();
    const out: ResourceLink[] = [];
    for (const item of items) {
        const key = resourceKey(item.url);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(item);
    }
    return out;
}

/** Add the results under `## Resources` (created when missing), without duplicates. */
export function addResourcesToContent(content: string, items: ResourceLink[]): Result<ApplyOutcome> {
    const fresh = newResourceLinks(content, items);
    if (fresh.length === 0) return ok({ content });
    const lines = fresh.map(formatResourceLine).join('\n');
    const section = findResourcesSection(content);
    if (!section) {
        const lead = content.length === 0 ? '' : content.endsWith('\n') ? '\n' : '\n\n';
        return ok({ content: insertBeforeTrailingSectionsText(content, `${lead}${RESOURCES_HEADING}\n\n${lines}\n`) });
    }
    const text = content.slice(section.start, section.end);
    // The note's closing rule (`---` before References) ends the list: new links go above it.
    const rule = /\n+---[ \t]*\n*$/.exec(text);
    const bodyTrim = (rule ? text.slice(0, rule.index) : text).replace(/\s+$/, '');
    let trailing = text.slice(bodyTrim.length);
    const rest = content.slice(section.end);
    if (rest.length > 0 && !trailing.endsWith('\n\n')) trailing = trailing.replace(/\n*$/, '') + '\n\n';
    if (rest.length === 0 && !trailing.endsWith('\n')) trailing += '\n';
    return ok({ content: `${content.slice(0, section.start)}${bodyTrim}\n${lines}${trailing}${rest}` });
}
