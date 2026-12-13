/**
 * The "AI Organiser" Claude plugin as one ZIP: both skills and the vault connector, installed from Customize > Plugins > Upload plugin.
 * Pure: bytes in, bytes out, nothing is written here. The skills are the very files under docs/skills (one source, so no copy to drift),
 * and the connector is the same server source the extension and the Codex file carry. A top-level `bin/` folder is never made: claude.ai
 * and Cowork refuse a plugin that has one, so the server lives under `server/`.
 */
import { Result, ok, err } from '../../core/result';
import { buildZip, readZipComment, type ZipEntry } from '../../utils/zipStore';
import vaultHandbackSkill from '../../../docs/skills/vault-handback/SKILL.md';
import weeklyReviewSkill from '../../../docs/skills/weekly-review/SKILL.md';
import { CONNECTOR_SERVER_SOURCE } from './connectorServerSource';
import { CONNECTOR_ENTRY_NAME, validateVaultPath } from './connectorGuides';
import { utf8Bytes } from '../../utils/typeGuards';

export const CLAUDE_PLUGIN_FILE = 'ai-organiser-claude-plugin.zip';
/** Written into the ZIP's end record so a later save replaces only a package that is ours. */
export const CLAUDE_PLUGIN_COMMENT = 'ai-organiser/claude-plugin v1';
export const CLAUDE_PLUGIN_NAME = 'ai-organiser';

export interface ClaudePluginInput {
    pluginVersion: string;
    /** Absolute vault folder the connector reads; it is written into the generated file, so the package is the person's own */
    vaultPath: string;
}

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const lf = (text: string): string => text.replace(/\r\n/g, '\n');

/** The skill texts shipped, by folder name. */
export const PLUGIN_SKILLS: ReadonlyArray<readonly [string, string]> = [
    ['vault-handback', vaultHandbackSkill],
    ['weekly-review', weeklyReviewSkill],
];

/** The package bytes, deterministic for a version and a vault path. `err` for a path the connector could not be started with. */
export function buildClaudePluginPackage(input: ClaudePluginInput): Result<Uint8Array> {
    const vault = validateVaultPath(input.vaultPath);
    if (!vault.ok) return err(vault.error);
    const entries: ZipEntry[] = [
        {
            name: '.claude-plugin/plugin.json',
            data: utf8Bytes(json({
                name: CLAUDE_PLUGIN_NAME,
                version: input.pluginVersion,
                description: 'Connects Claude to your Obsidian vault through AI Organiser: reads only the notes you chose, and hands work back for your review.',
                author: { name: 'AI Organiser' },
            })),
        },
        ...PLUGIN_SKILLS.map(([name, text]): ZipEntry => ({ name: `skills/${name}/SKILL.md`, data: utf8Bytes(lf(text)) })),
        {
            name: '.mcp.json',
            data: utf8Bytes(json({ mcpServers: { [CONNECTOR_ENTRY_NAME]: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/server/index.cjs', vault.value] } } })),
        },
        { name: 'server/package.json', data: utf8Bytes('{"type":"commonjs"}\n') },
        { name: 'server/index.cjs', data: utf8Bytes(CONNECTOR_SERVER_SOURCE) },
    ];
    return ok(buildZip(entries, CLAUDE_PLUGIN_COMMENT));
}

/** Any version of our package counts as ours, so a newer plugin can replace an older one. */
export const isOwnPluginPackage = (bytes: Uint8Array): boolean => (readZipComment(bytes) ?? '').startsWith('ai-organiser/claude-plugin');
