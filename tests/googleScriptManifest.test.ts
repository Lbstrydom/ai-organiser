import { describe, it, expect } from 'vitest';
import { ALLOWED_SCRIPT_CALLS, DRIVE_METADATA_SCOPE, TASKS_SCOPE, buildScriptManifest } from '../src/services/googleScript/manifest';
import { buildInventoryScript } from '../src/services/cloudInventory/scriptTemplate';
import { buildCombinedScript } from '../src/services/googleScript/combinedScript';

const ROOTS = ['FolderRoot_A1'];
const parse = (text: string) => JSON.parse(text) as { oauthScopes: string[]; dependencies: { enabledAdvancedServices: Array<{ userSymbol: string; version: string; serviceId: string }> }; webapp: Record<string, string> };

/** JavaScript's own names; every other capitalised name a script uses must be a Google service this list knows. */
const LANGUAGE = new Set(['JSON', 'Date', 'Math', 'Object', 'Array', 'Number', 'String']);
const SERVICE_FREE = new Set<string>(ALLOWED_SCRIPT_CALLS.free);

/** Every Google call in a script, comments and strings left out. Configuration blocks are ALL_CAPS and skipped. */
function googleCalls(script: string): string[] {
	const code = script.replace(/\/\/[^\n]*|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\/(?:[^/\\\n]|\\.)+\/[a-z]*/g, ' ');
	// JavaScript allows space around '.' and before '['; closed up first, so it cannot hide an access.
	const tight = code.replace(/\s*\.\s*/g, '.').replace(/\b(Drive|Tasks)\s+\[/g, '$1[');
	return [...tight.matchAll(/(?<![.\w])([A-Z][a-z][A-Za-z]*)\b((?:\.[A-Za-z_]+)*)(\[)?/g)]
		.filter((m) => !LANGUAGE.has(m[1]) && (m[2] !== '' || m[3] === '['))
		.map((m) => (SERVICE_FREE.has(m[1]) ? m[1] : `${m[1]}${m[2]}${m[3] ?? ''}`));
}

/** `typeof Tasks !== "undefined" && Tasks.Tasklists` only looks whether the service is on. */
const PRESENCE_CHECKS = ['Tasks.Tasklists'];

describe('buildScriptManifest', () => {
	it('gives a Drive-only script exactly one permission: file information', () => {
		const m = parse(buildScriptManifest({ drive: true }));
		expect(m.oauthScopes).toEqual([DRIVE_METADATA_SCOPE]);
		expect(DRIVE_METADATA_SCOPE).toBe('https://www.googleapis.com/auth/drive.metadata.readonly');
		expect(m.dependencies.enabledAdvancedServices).toEqual([{ userSymbol: 'Drive', version: 'v3', serviceId: 'drive' }]);
		expect(m.webapp).toEqual({ executeAs: 'USER_DEPLOYING', access: 'ANYONE_ANONYMOUS' });
	});

	it('gives the combined script Tasks and file information, nothing more', () => {
		const m = parse(buildScriptManifest({ tasks: true, drive: true }));
		expect(m.oauthScopes).toEqual([TASKS_SCOPE, DRIVE_METADATA_SCOPE]);
		expect(m.dependencies.enabledAdvancedServices.map((s) => s.userSymbol)).toEqual(['Tasks', 'Drive']);
	});

	const scripts = {
		drive: buildInventoryScript({ secret: 's', rootFolderIds: ROOTS }),
		combined: buildCombinedScript({ secret: 's', tasks: { approvedListId: 'L', approvedListIds: ['L'] }, inventory: { rootFolderIds: ROOTS } }),
		automatic: buildCombinedScript({ secret: 's', tasks: { automatic: true }, inventory: { rootFolderIds: ROOTS } }),
	};
	const modules = { drive: ['drive'], combined: ['drive', 'tasks'], automatic: ['drive', 'tasks'] } as const;
	for (const [name, script] of Object.entries(scripts)) {
		it(`the ${name} script makes no call its permissions were not chosen for`, () => {
			const own = modules[name as keyof typeof modules];
			const allowed = new Set<string>([...ALLOWED_SCRIPT_CALLS.free, ...own.flatMap((m) => [...ALLOWED_SCRIPT_CALLS[m]]), ...(name === 'drive' ? [] : PRESENCE_CHECKS)]);
			const calls = googleCalls(script);
			expect(calls).toContain('Drive.Files.list');
			expect(calls.filter((c) => !allowed.has(c))).toEqual([]);
		});
	}

	it('the check sees a Drive write and other services', () => {
		const calls = googleCalls('var u = "https://x"; Drive.Files.update({}, id);\nBigQuery.Jobs.query(q);\nDrive ["Files"].remove(id);\nDrive .Files . remove(id);');
		expect(calls).toEqual(['Drive.Files.update', 'BigQuery.Jobs.query', 'Drive[', 'Drive.Files.remove']);
	});
});
