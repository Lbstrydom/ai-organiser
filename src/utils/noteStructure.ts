/**
 * What stands in the two sections the plugin keeps at the end of a note (References, "Kept for later"): how a source is written there and read
 * again. Where the sections are is the business of `keptSection.ts`.
 */

import { asEntryBody, entriesOf, mainEnd, type KeptEntry } from './keptSection';
import { oneLine } from './smallHelpers';

/**
 * Source types for the References section
 */
export type NoteSourceType =
    | 'audio'
    | 'video'
    | 'youtube'
    | 'web'
    | 'pdf'
    | 'document'
    | 'transcript'
    | 'image'
    | 'note'
    | 'manual';

/** @deprecated Use NoteSourceType */
export type SourceType = NoteSourceType;

export interface SourceReference {
    type: NoteSourceType;
    title: string;
    link: string;           // URL or [[wikilink]]
    date?: string;          // ISO date string
    author?: string;
    duration?: string;      // For audio/video
    isInternal: boolean;    // true for vault files, false for URLs
}

/**
 * Format a source reference for the References section
 */
export function formatSourceReference(source: SourceReference): string {
    const dateStr = source.date ? ` (${source.date})` : '';
    const authorStr = source.author ? ` by ${source.author}` : '';
    const durationStr = source.duration ? ` [${source.duration}]` : '';

    const typeLabels: Record<NoteSourceType, string> = {
        audio: 'Audio',
        video: 'Video',
        youtube: 'YouTube',
        web: 'Web',
        pdf: 'PDF',
        document: 'Document',
        transcript: 'Transcript',
        image: 'Image',
        note: 'Note',
        manual: 'Source'
    };

    const label = typeLabels[source.type];

    // Format link based on whether it's internal or external
    const formattedLink = source.isInternal
        ? `[[${source.link}]]`
        : `[${source.title}](${source.link})`;

    return `> **${label}:** ${formattedLink}${authorStr}${durationStr}${dateStr}`;
}

/**
 * Detect source type from a link string
 */
function detectSourceTypeFromLink(link: string): NoteSourceType {
    const lower = link.toLowerCase();
    if (lower.includes('youtube.com') || lower.includes('youtu.be')) return 'youtube';
    if (lower.endsWith('.pdf')) return 'pdf';
    if (/\.(mp3|wav|m4a|webm|ogg|aac)$/.test(lower)) return 'audio';
    if (/\.(mp4|mov|avi)$/.test(lower)) return 'video';
    if (/\.(docx|xlsx|pptx|doc|xls|ppt|rtf|txt)$/.test(lower)) return 'document';
    if (!link.startsWith('http')) return 'note';
    return 'web';
}

const ADDRESS = /https?:\/\/[^\s<>"\]]+/g;

/** An address as it stands in a sentence or a link: a closing bracket belongs to it only when it was opened in it. */
function trimAddress(url: string): string {
    for (;;) {
        const next = url.replace(/[.,;:!?']+$/, '');
        const open = (next.match(/\(/g) ?? []).length, close = (next.match(/\)/g) ?? []).length;
        if (close > open) {
            url = next.slice(0, next.lastIndexOf(')'));
            continue;
        }
        return next;
    }
}

const isAddress = (link: string): boolean => /^https?:\/\//i.test(link);

/** What makes two links the same source. In an address only the part up to the first slash can be written in capitals or not; a link to a file finds it either way. */
export const sourceKey = (link: string): string => (isAddress(link) ? link.replace(/^[^/]+\/\/[^/?#]+/, (host) => host.toLowerCase()) : link.toLowerCase());

/** The sources a kept thing names: where it is from, and every address and file link in it, each once. */
export function sourcesOfEntry(entry: KeptEntry): SourceReference[] {
    const sources: SourceReference[] = [];
    const seen = new Set<string>();
    const add = (link: string, title: string, isInternal: boolean, date?: string): void => {
        if (!link || seen.has(sourceKey(link))) return;
        seen.add(sourceKey(link));
        sources.push({ type: detectSourceTypeFromLink(link), title, link, isInternal, ...(date ? { date } : {}) });
    };
    // Written before with and without brackets around a file: what is no address is a file
    if (entry.link) add(entry.link, entry.title || entry.link, !isAddress(entry.link), entry.date ?? undefined);
    // A heading the person wrote can be the link itself
    const words = entry.link ? entry.text : `${entry.title ?? ''}\n${entry.text}`;
    // The person's words for a link are its title
    const titled = new Map<string, string>();
    for (const m of words.matchAll(/\[([^\]\n]*)\]\(<?(https?:\/\/[^\s<>]+)/g)) titled.set(sourceKey(trimAddress(m[2])), m[1].trim());
    for (const m of words.matchAll(ADDRESS)) {
        const url = trimAddress(m[0]);
        add(url, titled.get(sourceKey(url)) || extractTitleFromUrl(url), false);
    }
    for (const m of words.matchAll(/(!?)\[\[([^\]\n]+)\]\]/g)) {
        const target = m[2].split('|')[0].split('#')[0].trim();
        // A link to another note in running text is no source; a file is
        if (m[1] || /\.(?!md$)[a-z0-9]{2,5}$/i.test(target)) add(target, target, true);
    }
    return sources;
}

/** Every source named in kept text, each once. */
export function extractSourcesFromPending(kept: string): SourceReference[] {
    const seen = new Set<string>();
    return entriesOf(`## Kept for later\n${kept}`).flatMap(sourcesOfEntry).filter((s) => !seen.has(sourceKey(s.link)) && !!seen.add(sourceKey(s.link)));
}

/**
 * Extract a readable title from a URL.
 * Uses the last meaningful path segment, falling back to hostname.
 */
function extractTitleFromUrl(url: string): string {
    try {
        const parsed = new URL(url);
        const hostname = parsed.hostname.replace(/^www\./, '');

        // Try to get a meaningful title from the URL path
        const pathSegments = parsed.pathname
            .split('/')
            .filter(s => s.length > 0)
            .map(s => decodeURIComponent(s));

        // Use the last meaningful segment (skip short IDs, file extensions)
        for (let i = pathSegments.length - 1; i >= 0; i--) {
            const segment = pathSegments[i]
                .replace(/\.[a-z]{2,4}$/i, '') // strip file extension
                .replaceAll(/[-_]/g, ' ')       // convert separators to spaces
                .trim();
            if (segment.length >= 3) {
                // Capitalize first letter of each word
                const title = segment.replaceAll(/\b\w/g, c => c.toUpperCase());
                return `${title} — ${hostname}`;
            }
        }

        return hostname;
    } catch {
        return url.slice(0, 50);
    }
}

/**
 * A thing to keep for later
 */
export interface PendingSource {
    type: NoteSourceType;
    title: string;
    date: string;
    content: string;
    link?: string;
}

/** An address on its own, as a thing to keep. */
export const addressSource = (url: string): PendingSource => ({ type: detectSourceTypeFromLink(url), title: extractTitleFromUrl(url), date: getTodayDate(), content: '', link: url });

/** What a person typed, marked or pasted, as a thing to keep. One address, titled link or file on its own is a source with a name; everything else is a text. */
export function sourceOfTyped(typed: string, title: string): PendingSource {
    const text = typed.trim();
    const address = /^<?(https?:\/\/[^\s<>]+)>?$/i.exec(text)?.[1];
    if (address) return addressSource(address);
    const named = /^\[([^\]\n]+)\]\(<?(https?:\/\/[^\s<>]+?)>?\)$/i.exec(text);
    if (named) return { ...addressSource(named[2]), title: named[1].trim() };
    const file = /^!?\[\[([^\]\n|]+)(?:\|([^\]\n]+))?\]\]$/.exec(text);
    if (file) return { type: detectSourceTypeFromLink(file[1]), title: (file[2] ?? file[1]).trim(), date: getTodayDate(), content: '', link: file[1].trim() };
    return { type: 'manual', title, date: getTodayDate(), content: text };
}

/** The one way a kept thing is written; its own headings go below the entry's. */
export function formatPendingContent(source: PendingSource): string {
    const dateStr = source.date ? ` (${source.date})` : '';
    const linkStr = source.link ? `\n> From: ${isAddress(source.link) ? source.link : `[[${source.link}]]`}` : '';

    const body = asEntryBody(source.content);
    return `### Source: ${oneLine(source.title)}${dateStr}${linkStr}${body ? `\n\n${body}` : ''}`;
}

/**
 * The note without its own sections at the end, dividers and blank lines included: what an AI is given of a note, and what `replaceMainContentText`
 * replaces, are the same span.
 */
export function stripTrailingSections(content: string): string {
    const end = mainEnd(content);
    return end ? content.slice(0, end.at).replace(/(?:\r?\n[ \t]*)+$/, '') : content;
}

/**
 * Get today's date in YYYY-MM-DD format
 */
export function getTodayDate(): string {
    return new Date().toISOString().split('T')[0];
}

/**
 * Format duration in seconds to MM:SS or HH:MM:SS
 */
export function formatDuration(seconds: number): string {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = Math.round(seconds % 60);

    if (hours > 0) {
        return `${hours}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
    }
    return `${minutes}:${secs.toString().padStart(2, '0')}`;
}
