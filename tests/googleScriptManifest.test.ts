import { describe, it, expect } from 'vitest';
import { ALLOWED_SCRIPT_CALLS, DRIVE_METADATA_SCOPE, TASKS_SCOPE, buildScriptManifest } from '../src/services/googleScript/manifest';
import { buildInventoryScript } from '../src/services/cloudInventory/scriptTemplate';
import { buildCombinedScript } from '../src/services/googleScript/combinedScript';

const ROOTS = ['FolderRoot_A1'];
const parse = (text: string) => JSON.parse(text) as { oauthScopes: string[]; dependencies: { enabledAdvancedServices: Array<{ userSymbol: string; version: string; serviceId: string }> }; webapp: Record<string, string> };

/** Every Google call in a script, comments and strings left out. */
function googleCalls(script: string): string[] {
	const code = script.replace(/\/\/[^\n]*|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, ' ');
	return [...code.matchAll(/\b(Drive|Tasks|Gmail|Sheets|Docs|Calendar|Slides|[A-Z][A-Za-z]*(?:App|Service)|Utilities|Session|Drive)\b((?:\.[A-Za-z_]+)*)\s*([([])?/g)]
		.filter((m) => m[2] !== '' || m[3] === '[')
		.map((m) => (m[1] === 'Drive' || m[1] === 'Tasks' ? `${m[1]}${m[2]}${m[3] === '[' ? '[' : ''}` : m[1]));
}

const ALLOWED = new Set<string>([...ALLOWED_SCRIPT_CALLS.drive, ...ALLOWED_SCRIPT_CALLS.tasks, ...ALLOWED_SCRIPT_CALLS.free]);
/** `typeof Tasks !== "undefined" && Tasks.Tasklists` only looks whether the service is on. */
const PRESENCE_CHECKS = new Set(['Tasks.Tasklists']);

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
	for (const [name, script] of Object.entries(scripts)) {
		it(`the ${name} script makes no call its permissions were not chosen for`, () => {
			const calls = googleCalls(script);
			expect(calls).toContain('Drive.Files.list');
			expect(calls.filter((c) => !ALLOWED.has(c) && !PRESENCE_CHECKS.has(c))).toEqual([]);
		});
	}

	it('the check sees a Drive write and another service', () => {
		const calls = googleCalls('Drive.Files.update({}, id);\nGmailApp.sendEmail("a");\nDrive["Files"].remove(id);');
		expect(calls).toEqual(['Drive.Files.update', 'GmailApp', 'Drive[']);
	});
});
