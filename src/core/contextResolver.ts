/**
 * What a target IS, by path, extension, the frontmatter the plugin itself writes, and the plugin's own settings. Never from a file
 * name's wording, never from a model. Pure: the caller passes the frontmatter it read from metadataCache. What follows from it (the
 * kind of note and its rows) is in `noteKind.ts`.
 */
/** In a fixed order, most specific first. */
export const CONTEXT_ROLES = [
    'selection',
    'project', 'minutes', 'sweep-report', 'inbox',
    'pdf', 'audio', 'image', 'canvas',
    'markdown', 'folder', 'multi',
] as const;
export type ContextRole = typeof CONTEXT_ROLES[number];

const AUDIO = new Set(['mp3', 'm4a', 'wav', 'ogg', 'webm', 'flac', 'aac', 'mp4']);
const IMAGE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'heic', 'heif', 'tif', 'tiff', 'avif']);

/** What the resolver is told about a target. */
export type RoleInput =
    | { kind: 'file'; path: string; extension: string; frontmatter?: Record<string, unknown> | null; hasSelection?: boolean }
    | { kind: 'folder'; path: string }
    | { kind: 'files'; count: number };

export interface RoleSettings {
    sweepInboxFolders: readonly string[];
    sweepReportPath: string;
}

const norm = (p: string): string => p.replace(/^\/+|\/+$/g, '');
const inFolder = (path: string, folder: string): boolean => {
    const f = norm(folder);
    return f !== '' && (path === f || path.startsWith(f + '/'));
};

export function resolveRoles(target: RoleInput, settings: RoleSettings): ContextRole[] {
    if (target.kind === 'folder') return ['folder'];
    if (target.kind === 'files') return target.count > 1 ? ['multi'] : [];
    const roles = new Set<ContextRole>();
    const ext = target.extension.toLowerCase();
    const path = norm(target.path);
    if (target.hasSelection) roles.add('selection');
    if (ext === 'md') {
        const fm = target.frontmatter ?? {};
        if (fm['aio-role'] === 'project') roles.add('project');
        // The plugin's own minutes frontmatter: both keys, never one alone.
        if (fm['type'] === 'meeting' && typeof fm['meeting_title'] === 'string') roles.add('minutes');
        if (norm(settings.sweepReportPath) === path) roles.add('sweep-report');
        if (settings.sweepInboxFolders.some((f) => inFolder(path, f))) roles.add('inbox');
        roles.add('markdown');
    } else if (ext === 'pdf') roles.add('pdf');
    else if (AUDIO.has(ext)) roles.add('audio');
    else if (IMAGE.has(ext)) roles.add('image');
    else if (ext === 'canvas') roles.add('canvas');
    return CONTEXT_ROLES.filter((r) => roles.has(r));
}
