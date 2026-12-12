/**
 * Saving back through the connector: the server run for real against a synthetic vault and a save folder outside it,
 * plus the pure approval functions it exports. Nothing here touches a real vault, account or Drive folder.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { CONNECTOR_SERVER_SOURCE } from '../src/services/agentConnectors/connectorServerSource';
import { makeVault, ServerClient, type TestVault } from './helpers/connectorServerHarness';

interface ServerExports {
	signState(key: Buffer, payload: Record<string, unknown>): string;
	verifyState(key: Buffer, token: unknown, now: number): { ok: boolean; reason?: string; payload?: Record<string, unknown> };
	ApprovalBook: new (asked: number, total: number) => { reserve(n: string, exp: number, now: number): boolean; consume(n: string, now: number): boolean };
	createInMailbox(folder: string, stem: string, bytes: Buffer, hooks?: Record<string, (...a: unknown[]) => unknown> | null): Promise<{ ok: boolean; name?: string; reason?: string }>;
	validateMailbox(folder: string, vaultRoot: string): Promise<string>;
	safeTitle(raw: unknown): string | null;
	hasHandoffHeading(text: string): boolean;
	cleanupStaging(folder: string, deadline: number): Promise<void>;
}

let vault: TestVault;
let mailbox: string;
let server: ServerExports;
let tmpBase: string;
const clients: ServerClient[] = [];
const open = (): ServerClient => { const c = new ServerClient(vault.serverFile, vault.root); clients.push(c); return c; };
const CAPS = { 'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } } };
const HAND = '# Session\n\n## Handoff\n- Decision: ship it\n';
const files = (): string[] => fs.readdirSync(mailbox).sort();

beforeAll(() => {
	vault = makeVault();
	vault.write('Notes/Garden.md', 'Garden');
	vault.writeIndex([{ path: 'Notes/Garden.md' }]);
	tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'aio-mailbox-'));
	mailbox = path.join(tmpBase, 'From Claude');
	fs.mkdirSync(mailbox);
	const file = path.join(tmpBase, 'server.cjs');
	fs.writeFileSync(file, CONNECTOR_SERVER_SOURCE);
	server = createRequire(path.join(process.cwd(), 'package.json'))(file) as ServerExports;
});

afterAll(() => { for (const c of clients) c.kill(); vault.cleanup(); fs.rmSync(tmpBase, { recursive: true, force: true }); });

const scopeWith = (writeBack: { confirm: boolean; maxBytes?: number; folder?: string } | undefined, revision = 'r'): void => {
	vault.writeScope({ revision, ...(writeBack ? { writeBack: { folder: writeBack.folder ?? mailbox, confirm: writeBack.confirm, maxBytes: writeBack.maxBytes ?? 4096 } } : {}) });
};

describe('off: byte-identical to a read-only connector', () => {
	it('lists no save tool and refuses a call to one', async () => {
		scopeWith(undefined);
		const c = open();
		await c.initialize();
		const list = await c.request('tools/list');
		expect((list.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name)).toEqual(['search_notes', 'read_note', 'list_folder']);
		const call = await c.call('save_note', { title: 'x', text: 'y' });
		expect(call.isError).toBe(true);
		expect(files()).toEqual([]);
	});
});

describe('on, without a question', () => {
	it('lists both save tools and creates one new file with a random suffix, no staging file left', async () => {
		scopeWith({ confirm: false });
		const c = open();
		await c.initialize();
		const list = await c.request('tools/list');
		expect((list.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name)).toEqual(['search_notes', 'read_note', 'list_folder', 'hand_back', 'save_note']);
		const saved = await c.call('save_note', { title: 'Plan: Q1/Q2?', text: 'Some text\n' });
		expect(saved.isError).toBe(false);
		const made = files();
		expect(made).toHaveLength(1);
		expect(made[0]).toMatch(/^Plan Q1 Q2 - \d{4}-\d{2}-\d{2} - [0-9a-f]{12}\.md$/);
		expect(fs.readFileSync(path.join(mailbox, made[0]), 'utf8')).toBe('Some text\n');
		fs.rmSync(path.join(mailbox, made[0]));
	});

	it('names a hand-back, and refuses one without a real Handoff heading', async () => {
		scopeWith({ confirm: false });
		const c = open();
		await c.initialize();
		const bad = await c.call('hand_back', { title: 'Notes', text: '```\n## Handoff\n```\n' });
		expect(bad.isError).toBe(true);
		expect(files()).toEqual([]);
		const good = await c.call('hand_back', { title: 'Notes', text: HAND });
		expect(good.isError).toBe(false);
		expect(files()[0]).toMatch(/^Notes - \d{4}-\d{2}-\d{2} - hand-back - [0-9a-f]{12}\.md$/);
		for (const f of files()) fs.rmSync(path.join(mailbox, f));
	});

	it('refuses an empty note, a bad title, an oversize note and wrong types, writing nothing', async () => {
		scopeWith({ confirm: false, maxBytes: 64 });
		const c = open();
		await c.initialize();
		for (const args of [{ title: 'x', text: '   ' }, { title: '..', text: 'a' }, { title: 'x', text: 'a'.repeat(65) }, { title: 3, text: 'a' }, { title: 'x', text: 'a\u0000b' }]) {
			expect((await c.call('save_note', args as Record<string, unknown>)).isError).toBe(true);
		}
		expect(files()).toEqual([]);
	});

	it('refuses a save folder inside the vault or one that does not exist', async () => {
		const inside = path.join(vault.root, 'Inbox');
		fs.mkdirSync(inside, { recursive: true });
		for (const folder of [inside, path.dirname(vault.root), path.join(tmpBase, 'missing')]) {
			scopeWith({ confirm: false, folder });
			const c = open();
			await c.initialize();
			expect((await c.call('save_note', { title: 'x', text: 'y' })).isError).toBe(true);
		}
		expect(fs.readdirSync(inside)).toEqual([]);
		expect(files()).toEqual([]);
	});

	it('treats a relative save folder in the scope as an invalid scope, so every tool fails closed', async () => {
		scopeWith({ confirm: false, folder: 'relative/folder' });
		const c = open();
		await c.initialize();
		expect((await c.call('read_note', { path: 'Notes/Garden.md' })).isError).toBe(true);
	});
});

describe('on, with a question (modern protocol only)', () => {
	const args = { title: 'Weekly', text: 'Body\n' };

	it('refuses on the older protocol and when the client cannot ask, writing nothing', async () => {
		scopeWith({ confirm: true });
		const legacy = open();
		await legacy.initialize();
		const a = await legacy.call('save_note', args);
		expect(a.isError).toBe(true);
		expect(a.text.join(' ')).toMatch(/turn off the confirmation/);
		const modern = open();
		const b = await modern.callWith('save_note', args);
		expect((b.result as { isError?: boolean }).isError).toBe(true);
		expect(files()).toEqual([]);
	});

	it('asks, then saves once on accept; a replayed approval and a different request are refused', async () => {
		scopeWith({ confirm: true });
		const c = open();
		const first = await c.callWith('save_note', args, {}, CAPS);
		const ask = first.result as { resultType: string; requestState: string; inputRequests: Record<string, unknown> };
		expect(ask.resultType).toBe('input_required');
		expect(Object.keys(ask.inputRequests)).toEqual(['confirm']);
		expect(files()).toEqual([]);
		const accept = { confirm: { action: 'accept', content: { confirm: true } } };
		const other = await c.callWith('save_note', { title: 'Weekly', text: 'Different\n' }, { inputResponses: accept, requestState: ask.requestState }, CAPS);
		expect((other.result as { isError?: boolean }).isError).toBe(true);
		expect(files()).toEqual([]);
		// The wrong-request attempt used no approval of its own, but a mismatch is checked before the nonce is spent.
		const done = await c.callWith('save_note', args, { inputResponses: accept, requestState: ask.requestState }, CAPS);
		expect((done.result as { isError?: boolean }).isError).toBe(false);
		expect(files()).toHaveLength(1);
		const replay = await c.callWith('save_note', args, { inputResponses: accept, requestState: ask.requestState }, CAPS);
		expect((replay.result as { isError?: boolean }).isError).toBe(true);
		expect(files()).toHaveLength(1);
		for (const f of files()) fs.rmSync(path.join(mailbox, f));
	});

	it('saves nothing on decline, and a settings change in between voids the approval', async () => {
		scopeWith({ confirm: true });
		const c = open();
		const ask = (await c.callWith('save_note', args, {}, CAPS)).result as { requestState: string };
		const declined = await c.callWith('save_note', args, { inputResponses: { confirm: { action: 'decline' } }, requestState: ask.requestState }, CAPS);
		expect((declined.result as { isError?: boolean }).isError).toBe(true);
		const ask2 = (await c.callWith('save_note', args, {}, CAPS)).result as { requestState: string };
		scopeWith({ confirm: true }, 'r2');
		const changed = await c.callWith('save_note', args, { inputResponses: { confirm: { action: 'accept', content: { confirm: true } } }, requestState: ask2.requestState }, CAPS);
		expect((changed.result as { isError?: boolean }).isError).toBe(true);
		expect(files()).toEqual([]);
	});

	it('refuses a forged or garbled request state', async () => {
		scopeWith({ confirm: true });
		const c = open();
		for (const requestState of ['', 'x.y', 'a'.repeat(5000), 'e30.e30']) {
			const r = await c.callWith('save_note', args, { inputResponses: { confirm: { action: 'accept', content: { confirm: true } } }, requestState }, CAPS);
			expect((r.result as { isError?: boolean }).isError).toBe(true);
		}
		expect(files()).toEqual([]);
	});
});

describe('approval functions', () => {
	const key = Buffer.alloc(32, 7);
	const payload = { v: 1, nonce: 'n', exp: 1000, tool: 't' };

	it('signs, verifies, and rejects tampering, another key and expiry', () => {
		const token = server.signState(key, payload);
		expect(server.verifyState(key, token, 500)).toMatchObject({ ok: true, payload });
		expect(server.verifyState(key, token, 1001)).toEqual({ ok: false, reason: 'expired' });
		expect(server.verifyState(Buffer.alloc(32, 8), token, 500).ok).toBe(false);
		const [body, mac] = token.split('.');
		const forged = Buffer.from(JSON.stringify({ ...payload, exp: 9999 })).toString('base64url');
		expect(server.verifyState(key, `${forged}.${mac}`, 500).ok).toBe(false);
		expect(server.verifyState(key, `${body}.${mac.slice(1)}`, 500).ok).toBe(false);
		expect(server.verifyState(key, 42, 500).ok).toBe(false);
	});

	it('uses a nonce once, never evicts a live question and refuses when full', () => {
		const book = new server.ApprovalBook(2, 3);
		expect(book.reserve('a', 100, 0)).toBe(true);
		expect(book.reserve('b', 100, 0)).toBe(true);
		expect(book.reserve('c', 100, 0)).toBe(false);
		expect(book.consume('a', 1)).toBe(true);
		expect(book.consume('a', 1)).toBe(false);
		expect(book.reserve('c', 100, 1)).toBe(true);
		expect(book.consume('missing', 1)).toBe(false);
		expect(book.consume('b', 101)).toBe(false);
	});
});

describe('the writer', () => {
	it('retries a name that is taken and never replaces an existing file', async () => {
		const folder = await server.validateMailbox(mailbox, vault.root);
		fs.writeFileSync(path.join(folder, 'Same - aaaaaaaaaaaa.md'), 'mine');
		const picks = ['aaaaaaaaaaaa', 'bbbbbbbbbbbb'];
		const made = await server.createInMailbox(folder, 'Same', Buffer.from('new'), { random: (n: unknown) => picks[n as number] });
		expect(made).toEqual({ ok: true, name: 'Same - bbbbbbbbbbbb.md' });
		expect(fs.readFileSync(path.join(folder, 'Same - aaaaaaaaaaaa.md'), 'utf8')).toBe('mine');
		for (const f of files()) fs.rmSync(path.join(mailbox, f));
	});

	it('hides its staging file until the move, and removes it when the folder changed', async () => {
		const folder = await server.validateMailbox(mailbox, vault.root);
		let during: string[] = [];
		const made = await server.createInMailbox(folder, 'Seen', Buffer.from('x'), { beforeRename: () => { during = files(); } });
		expect(made.ok).toBe(true);
		expect(during).toHaveLength(1);
		expect(during[0]).toMatch(/^[.]aio-staging-[0-9a-f]{24}[.]md$/);
		for (const f of files()) fs.rmSync(path.join(mailbox, f));
		expect(await server.createInMailbox(folder, 'Gone', Buffer.from('x'), { random: () => 'cccccccccccc', beforeRename: () => { throw new Error('boom'); } })).toEqual({ ok: false, reason: 'publish' });
		expect(files()).toEqual([]);
	});

	it('cleans a title down to a safe file name part, and reads a heading outside code only', () => {
		expect(server.safeTitle('  a/b:c  ')).toBe('a b c');
		expect(server.safeTitle('CON')).toBeNull();
		expect(server.safeTitle('...')).toBeNull();
		expect(server.hasHandoffHeading('## Handoff\n')).toBe(true);
		expect(server.hasHandoffHeading('~~~\n## Handoff\n~~~\n')).toBe(false);
		expect(server.hasHandoffHeading('### Handoff\n')).toBe(false);
	});
});

describe('pack policy keys', () => {
	it('rejects a document that carries both packs and confirmedPacks, and lists the pack tool for confirmedPacks', async () => {
		const policy = { folder: 'Packs', revision: 'p' };
		vault.writeScope({ shareFolders: ['Notes'], requireOptIn: true, packs: policy, confirmedPacks: policy });
		const a = open();
		await a.initialize();
		expect((await a.call('read_note', { path: 'Notes/Garden.md' })).isError).toBe(true);
		vault.writeScope({ shareFolders: ['Notes'], requireOptIn: true, confirmedPacks: policy });
		const b = open();
		await b.initialize();
		const names = ((await b.request('tools/list')).result as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
		expect(names).toContain('get_workspace_pack');
	});
});

describe('the writer under a race', () => {
	it('never replaces a file that appears under the chosen name just before publication', async () => {
		const folder = await server.validateMailbox(mailbox, vault.root);
		const picks = ['aaaaaaaaaaaa', 'bbbbbbbbbbbb'];
		const made = await server.createInMailbox(folder, 'Race', Buffer.from('mine'), {
			random: (n: unknown) => picks[n as number],
			beforeRename: (finalPath: unknown) => { if ((finalPath as string).endsWith('aaaaaaaaaaaa.md')) fs.writeFileSync(finalPath as string, 'theirs'); },
		});
		expect(made).toEqual({ ok: true, name: 'Race - bbbbbbbbbbbb.md' });
		expect(fs.readFileSync(path.join(folder, 'Race - aaaaaaaaaaaa.md'), 'utf8')).toBe('theirs');
		expect(files().filter((f) => f.startsWith('.'))).toEqual([]);
		for (const f of files()) fs.rmSync(path.join(mailbox, f));
	});

	it('writes nothing into the vault when the save folder is swapped for a link into it before the file is made', async () => {
		const decoy = path.join(tmpBase, 'decoy');
		fs.mkdirSync(decoy);
		const folder = await server.validateMailbox(decoy, vault.root);
		const inside = path.join(vault.root, 'Inbox');
		fs.mkdirSync(inside, { recursive: true });
		const result = await server.createInMailbox(folder, 'Swap', Buffer.from('x'), {
			beforeOpen: () => { fs.rmdirSync(decoy); fs.symlinkSync(inside, decoy, 'junction'); },
		});
		expect(result.ok).toBe(false);
		expect(fs.readdirSync(inside)).toEqual([]);
		fs.rmSync(decoy, { recursive: true, force: true });
		fs.rmSync(inside, { recursive: true, force: true });
	});

	it('refuses and cleans up when the folder is swapped after the file is staged', async () => {
		const decoy = path.join(tmpBase, 'decoy2');
		const elsewhere = path.join(tmpBase, 'elsewhere');
		fs.mkdirSync(decoy);
		fs.mkdirSync(elsewhere);
		const folder = await server.validateMailbox(decoy, vault.root);
		const result = await server.createInMailbox(folder, 'Late', Buffer.from('x'), {
			afterStage: () => { fs.renameSync(decoy, `${decoy}-moved`); fs.symlinkSync(elsewhere, decoy, 'junction'); },
		});
		expect(result.ok).toBe(false);
		expect(fs.readdirSync(elsewhere)).toEqual([]);
		fs.rmSync(decoy, { recursive: true, force: true });
		fs.rmSync(`${decoy}-moved`, { recursive: true, force: true });
		fs.rmSync(elsewhere, { recursive: true, force: true });
	});
});

describe('stale staging after an interrupted publish', () => {
	it('removes an old staging name that is still linked to a published file, and keeps the published file', async () => {
		const staging = path.join(mailbox, '.aio-staging-aaaaaaaaaaaaaaaaaaaaaaaa.md');
		const published = path.join(mailbox, 'Kept - bbbbbbbbbbbb.md');
		fs.writeFileSync(staging, 'data');
		fs.linkSync(staging, published);
		const old = new Date(Date.now() - 48 * 3600 * 1000);
		fs.utimesSync(staging, old, old);
		await server.cleanupStaging(mailbox, Date.now() + 5000);
		expect(fs.existsSync(staging)).toBe(false);
		expect(fs.readFileSync(published, 'utf8')).toBe('data');
		fs.rmSync(published);
	});
});

describe('asking before a pack, and an older connector', () => {
	const ID = '11111111-1111-4111-8111-111111111111';
	const policy = { folder: 'Packs', revision: 'p' };
	it('lists the pack tool under confirmedPacks, asks nothing about a pack that does not exist, and refuses a legacy client', async () => {
		vault.writeScope({ shareFolders: ['Notes'], requireOptIn: true, confirmedPacks: policy });
		const modern = open();
		await modern.initialize();
		const none = (await modern.callWith('get_workspace_pack', { id: ID }, {}, CAPS)).result as { resultType?: string; isError?: boolean };
		expect(none.resultType).toBe('complete');
		expect(none.isError).toBe(true);
		const legacy = open();
		await legacy.initialize();
		expect((await legacy.call('get_workspace_pack', { id: ID })).isError).toBe(true);
	});
	it('the pinned v1 server (before this change) serves no pack when the policy is under confirmedPacks', async () => {
		vault.writeScope({ shareFolders: ['Notes'], requireOptIn: true, confirmedPacks: policy });
		const old = new ServerClient(path.join(process.cwd(), 'tests', 'fixtures', 'connector-server-v1.cjs'), vault.root);
		clients.push(old);
		await old.initialize();
		const names = ((await old.request('tools/list')).result as { tools: Array<{ name: string }> }).tools.map((x) => x.name);
		expect(names).not.toContain('get_workspace_pack');
		expect((await old.call('get_workspace_pack', { id: ID })).isError).toBe(true);
	});
});

describe('a real pack under confirmedPacks', () => {
	const ID = '22222222-2222-4222-8222-222222222222';
	const PACK = 'pack-20260101-000000-abcdef012345';
	const SECRET = 'PACK-BODY-ONLY-AFTER-A-YES';
	const accept = { confirm: { action: 'accept', content: { confirm: true } } };
	const asked = (r: { [k: string]: unknown }) => (r.result as { resultType?: string; requestState?: string });
	const makePack = (): void => {
		const body = `# Context pack\n${SECRET}\n`;
		vault.write(`Packs/${ID}/${PACK}.md`, body);
		vault.write(`Packs/${ID}/latest.json`, JSON.stringify({ packId: PACK, digest: createHash('sha256').update(body, 'utf8').digest('hex'), path: `Packs/${ID}/${PACK}.md`, sharePolicyRevision: 'p', sources: [{ path: 'Notes/Garden.md' }] }));
		vault.writeScope({ shareFolders: ['Notes'], confirmedPacks: { folder: 'Packs', revision: 'p' } });
	};

	it('serves nothing before a yes, serves after a yes, and serves nothing after a no or without an answer', async () => {
		makePack();
		const c = open();
		await c.initialize();
		// Before any answer: a question, and the pack text appears nowhere in the reply.
		const first = await c.callWith('get_workspace_pack', { id: ID }, {}, CAPS);
		expect(asked(first).resultType).toBe('input_required');
		expect(JSON.stringify(first)).not.toContain(SECRET);
		// Asking again with no answer (a timeout, or a client that never replied) is still only a question.
		const again = await c.callWith('get_workspace_pack', { id: ID }, {}, CAPS);
		expect(asked(again).resultType).toBe('input_required');
		expect(JSON.stringify(again)).not.toContain(SECRET);
		// A no serves nothing.
		const no = await c.callWith('get_workspace_pack', { id: ID }, { inputResponses: { confirm: { action: 'decline' } }, requestState: asked(first).requestState }, CAPS);
		expect(JSON.stringify(no)).not.toContain(SECRET);
		// An answer carrying a state the server did not issue serves nothing.
		const forged = await c.callWith('get_workspace_pack', { id: ID }, { inputResponses: accept, requestState: 'not-a-state' }, CAPS);
		expect(JSON.stringify(forged)).not.toContain(SECRET);
		// A yes to a fresh question serves the pack; the same yes cannot be used twice.
		const fresh = asked(await c.callWith('get_workspace_pack', { id: ID }, {}, CAPS));
		const yes = await c.callWith('get_workspace_pack', { id: ID }, { inputResponses: accept, requestState: fresh.requestState }, CAPS);
		expect(JSON.stringify(yes)).toContain(SECRET);
		const replay = await c.callWith('get_workspace_pack', { id: ID }, { inputResponses: accept, requestState: fresh.requestState }, CAPS);
		expect(JSON.stringify(replay)).not.toContain(SECRET);
	});

	it('serves nothing when the pack changes between the question and the yes', async () => {
		makePack();
		const c = open();
		await c.initialize();
		const q = asked(await c.callWith('get_workspace_pack', { id: ID }, {}, CAPS));
		const changed = '# Context pack\nCHANGED-AFTER-THE-QUESTION\n';
		vault.write(`Packs/${ID}/${PACK}.md`, changed);
		vault.write(`Packs/${ID}/latest.json`, JSON.stringify({ packId: PACK, digest: createHash('sha256').update(changed, 'utf8').digest('hex'), path: `Packs/${ID}/${PACK}.md`, sharePolicyRevision: 'p', sources: [{ path: 'Notes/Garden.md' }] }));
		const yes = await c.callWith('get_workspace_pack', { id: ID }, { inputResponses: accept, requestState: q.requestState }, CAPS);
		expect(JSON.stringify(yes)).not.toContain('CHANGED-AFTER-THE-QUESTION');
	});

	it('a legacy client, which cannot be asked, is never served the pack', async () => {
		makePack();
		const c = open();
		await c.initialize();
		const r = await c.call('get_workspace_pack', { id: ID });
		expect(r.isError).toBe(true);
		expect(JSON.stringify(r)).not.toContain(SECRET);
	});
});

describe('title length at the tool', () => {
	it('refuses an over-long title instead of sanitising all of it', async () => {
		scopeWith({ confirm: false });
		const c = open();
		await c.initialize();
		const r = await c.call('save_note', { title: 'x'.repeat(5000), text: 'y' });
		expect(r.isError).toBe(true);
		expect(files()).toEqual([]);
	});
});

describe('file names and fences', () => {
	it('refuses a Windows device name even with an extension, and keeps a longer fence open until a matching close', () => {
		expect(server.safeTitle('CON.notes')).toBeNull();
		expect(server.safeTitle('nul')).toBeNull();
		expect(server.safeTitle('Console')).toBe('Console');
		const T = String.fromCharCode(96);
		expect(server.hasHandoffHeading(`${T.repeat(4)}\n${T.repeat(3)}\n## Handoff\n${T.repeat(4)}\n`)).toBe(false);
		expect(server.hasHandoffHeading(`${T.repeat(3)}\ncode\n${T.repeat(3)}\n## Handoff\n`)).toBe(true);
	});
});

describe('file name length', () => {
	it('keeps a title of wide characters within a safe file name once the date and random part are added', () => {
		const title = server.safeTitle('漢'.repeat(100)) as string;
		expect(Buffer.byteLength(title, 'utf8')).toBeLessThanOrEqual(120);
		expect(Buffer.byteLength(`${title} - 2026-12-12 - hand-back - abcdef012345.md`, 'utf8')).toBeLessThan(255);
	});
});
