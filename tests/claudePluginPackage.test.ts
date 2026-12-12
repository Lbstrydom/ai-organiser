import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readZipComment } from '../src/utils/zipStore';
import { buildClaudePluginPackage, CLAUDE_PLUGIN_COMMENT, isOwnPluginPackage, PLUGIN_SKILLS } from '../src/services/agentConnectors/claudePluginPackage';
import { CONNECTOR_SERVER_SOURCE } from '../src/services/agentConnectors/connectorServerSource';
import { CONNECTOR_ENTRY_NAME } from '../src/services/agentConnectors/connectorGuides';
import { readZip } from './helpers/zipReader';

const text = (d: Uint8Array): string => new TextDecoder().decode(d);
const build = (vaultPath: string) => {
	const r = buildClaudePluginPackage({ pluginVersion: '1.2.3', vaultPath });
	if (!r.ok) throw new Error(r.error);
	return r.value;
};

describe('Claude plugin package', () => {
	it('is a deterministic ZIP with our marker and every entry intact', () => {
		const a = build('/home/me/Vault');
		expect(Buffer.from(a).equals(Buffer.from(build('/home/me/Vault')))).toBe(true);
		expect(readZipComment(a)).toBe(CLAUDE_PLUGIN_COMMENT);
		expect(isOwnPluginPackage(a)).toBe(true);
		expect(isOwnPluginPackage(new Uint8Array([1, 2, 3]))).toBe(false);
		const entries = readZip(a);
		expect(entries.every((e) => e.crcOk)).toBe(true);
		expect(entries.map((e) => e.name).sort()).toEqual(['.claude-plugin/plugin.json', '.mcp.json', 'server/index.cjs', 'server/package.json', 'skills/vault-handback/SKILL.md', 'skills/weekly-review/SKILL.md']);
	});

	it('never has a top-level bin folder, which claude.ai and Cowork refuse', () => {
		expect(readZip(build('/v')).some((e) => e.name.split('/')[0] === 'bin')).toBe(false);
	});

	it('carries the skills byte for byte from docs/skills and the server source unchanged', () => {
		const entries = new Map(readZip(build('/v')).map((e) => [e.name, text(e.data)]));
		for (const [name] of PLUGIN_SKILLS) {
			const onDisk = readFileSync(join(__dirname, '..', 'docs', 'skills', name, 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
			expect(entries.get(`skills/${name}/SKILL.md`)).toBe(onDisk);
		}
		expect(entries.get('server/index.cjs')).toBe(CONNECTOR_SERVER_SOURCE);
	});

	it.each(['/home/me/My "Vault"', 'C:\\Users\\Zoë\\Notes & more', '\\\\server\\share\\vault', '/tmp/ünï cödé'])('writes a vault path that round-trips through .mcp.json: %s', (vaultPath) => {
		const mcp = JSON.parse(text(readZip(build(vaultPath)).find((e) => e.name === '.mcp.json')!.data)) as { mcpServers: Record<string, { command: string; args: string[] }> };
		expect(mcp.mcpServers[CONNECTOR_ENTRY_NAME]).toEqual({ command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/server/index.cjs', vaultPath] });
	});

	it('describes the plugin and refuses a path the connector could not start with', () => {
		const manifest = JSON.parse(text(readZip(build('/v')).find((e) => e.name === '.claude-plugin/plugin.json')!.data)) as Record<string, unknown>;
		expect(manifest).toMatchObject({ name: 'ai-organiser', version: '1.2.3' });
		for (const bad of ['', 'relative/path', 'C:', '/a\nb']) expect(buildClaudePluginPackage({ pluginVersion: '1', vaultPath: bad }).ok).toBe(false);
	});
});
