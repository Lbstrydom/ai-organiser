// @vitest-environment happy-dom
/**
 * The invite in the two "who was there" windows, and what it changes for one recording: pasted names are checked before anything is kept,
 * invited is not present, a picture leaves only on the button, and the speaker cap is for this recording alone. All names are invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sent = vi.hoisted(() => ({ pictures: [] as unknown[], audio: [] as Array<Record<string, unknown>>, answer: '{"lines":["Accepted: 2","Berg, Anna","Nordic Room 2","Dora Falk (External)"]}' }));
vi.mock('obsidian', async (orig) => ({ ...(await import('./helpers/domObsidian')).domObsidian(await orig()), requestUrl: vi.fn() }));
vi.mock('../src/ui/modals/ConfirmationModal', () => ({ confirmWithModal: vi.fn(async () => true) }));
vi.mock('../src/services/llmFacade', async () => ({
    ...(await import('./helpers/meetingNamesWorld')).llmFacadeMock,
    isMultimodalService: () => true,
    sendMultimodal: async (_c: unknown, parts: unknown[]) => { sent.pictures.push(parts); return { success: true, content: sent.answer }; },
}));
vi.mock('../src/services/meetingPipeline/meetingDocs/picturePieces', () => ({ drawPieces: async () => [{ base64: 'aW1hZ2U=', mediaType: 'image/jpeg' }] }));
vi.mock('../src/services/speakerNames/speakerNameSuggester', async () => (await import('./helpers/meetingNamesWorld')).suggesterMock);
vi.mock('../src/services/minutesService', async () => (await import('./helpers/meetingNamesWorld')).minutesMock);
vi.mock('../src/ui/modals/ReviewEditsModal', async () => (await import('./helpers/meetingNamesWorld')).reviewMock);
vi.mock('../src/services/meetingPipeline/meetingEgress', async (orig) => {
    const { WHO } = await import('./helpers/meetingNamesWorld');
    return { ...(await orig<object>()), diarizationRecipient: () => WHO, resolveMeetingEgress: async () => ({ transcription: WHO, diarization: WHO, llm: WHO }) };
});
vi.mock('../src/services/diarization/diarizationSelection', async (orig) => ({
    ...(await orig<object>()),
    resolveDiarizationFor: async () => ({ kind: 'available', providerName: 'azure-speech' }),
    createDiarizationProviderFor: () => ({
        transcribeWithDiarization: async (_app: unknown, _bytes: unknown, options: Record<string, unknown>) => {
            sent.audio.push(options);
            return { ok: true, value: { provider: 'azure-speech', labelled: { segments: [{ startMs: 0, endMs: 900, speaker: 'Speaker 1', text: 'hello' }] } } };
        },
    }),
}));

import { describeError, formatGuidance } from '../src/core/friendlyErrors';
import { getTranslations } from '../src/i18n';
import type { PlaudRuntime } from '../src/services/plaudImport/plaudRuntime';
import { readInvite } from '../src/services/meetingPipeline/people/inviteList';
import { speakerCap, loadInvite, INVITE_KEY } from '../src/services/meetingPipeline/people/inviteStore';
import type { TranscribePorts } from '../src/services/meetingPipeline/transcribeRecording';
import { MeetingNamesModal } from '../src/ui/modals/MeetingNamesModal';
import { MeetingPresentModal } from '../src/ui/modals/MeetingPresentModal';
import type { Choice } from '../src/ui/components/PeopleChips';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { CONSENT, WHO, computer, importer, launcher, rest, resetModel, seedMeeting, type Computer, know } from './helpers/meetingNamesWorld';
import { idOf } from './helpers/testUtils';

installObsidianDomShims();
vi.setConfig({ testTimeout: 30_000 });

const running: PlaudRuntime[] = [];
const windows: Array<{ close(): void }> = [];
const go = launcher(running);
const settle = async (r: PlaudRuntime): Promise<void> => { await new Promise((res) => setTimeout(res, 320)); await rest(r); };
const show = async (c: Computer, r: PlaudRuntime): Promise<MeetingNamesModal> => { const w = new MeetingNamesModal(c.plugin.app, c.plugin, r.names, null); windows.push(w); w.open(); document.body.append(w.modalEl); await settle(r); return w; };
const buttons = (el: ParentNode): HTMLButtonElement[] => Array.from(el.querySelectorAll('button'));
const button = (el: ParentNode, name: string): HTMLButtonElement => {
    const found = buttons(el).find((b) => b.textContent === name);
    if (!found) throw new Error(`no button ${name} in: ${buttons(el).map((b) => b.textContent).join(' | ')}`);
    return found;
};
const control = <T extends HTMLElement = HTMLButtonElement>(el: ParentNode, name: string): T => {
    const found = el.querySelector<T>(`[data-control="${name}"]`);
    if (!found) throw new Error(`no control ${name}`);
    return found;
};
const paste = (target: HTMLElement, data: { text?: string; files?: File[] }): void => {
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: { getData: () => data.text ?? '', files: data.files ?? [] } });
    target.dispatchEvent(event);
};
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 100, 0, 0, 0, 80, 8, 6]);
const screenshot = (): File => new File([PNG], 'invite.png', { type: 'image/png' });
const group = (el: ParentNode, name: string): Element[] => Array.from(el.querySelectorAll('[role="group"][aria-labelledby]')).filter((g) => el.querySelector(`#${g.getAttribute('aria-labelledby')}`)?.textContent === name);
const chips = (el: ParentNode, name: string): string[] => group(el, name).flatMap((g) => Array.from(g.querySelectorAll('.ai-organiser-names-person'))).map((b) => b.textContent ?? '');
/** One meeting with names already kept, and one waiting. */
async function world(kept: string[]): Promise<{ c: Computer; r: PlaudRuntime }> {
    const c = importer();
    await seedMeeting(c, 9);
    const r = await go(c);
    await know(r, 9, kept);
    await seedMeeting(c, 1);
    (c.plugin as unknown as { llmService: object }).llmService = { getMultimodalCapability: () => 'image' };
    r.stop();
    const again = await go(c);
    (c.plugin as unknown as { plaudImport: PlaudRuntime }).plaudImport = again;
    return { c, r: again };
}

beforeEach(() => { resetModel(); sent.pictures = []; sent.audio = []; });
afterEach(() => { for (const w of windows.splice(0)) w.close(); for (const r of running.splice(0)) r.stop(); document.body.replaceChildren(); vi.restoreAllMocks(); });

describe('pasting the invite into the naming window', () => {
    it('checks the names first, offers a surname, ticks nobody, and keeps no address', async () => {
        const { c, r } = await world(['Anna', 'Bo Lund', 'Cleo Ray']);
        const w = await show(c, r);
        const el = w.contentEl;
        // From the top: the invite, who was there, the speakers.
        const order = [control<HTMLElement>(el, 'invite-text'), el.querySelector<HTMLElement>('.ai-organiser-names-people')!, control<HTMLElement>(el, 'speaker-Speaker 1')];
        expect(order[0].compareDocumentPosition(order[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(order[1].compareDocumentPosition(order[2]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

        paste(control<HTMLElement>(el, 'invite-text'), { text: 'Berg, Anna <anna.berg@example.com>; Lund, Bo <bo@example.com>; Nordic Room <room@example.com>' });
        paste(control<HTMLElement>(el, 'invite-text'), { text: 'Dora Falk' });
        expect(el.textContent).toContain('Kept as “Anna”.');
        expect(el.textContent).toContain('Kept person: Bo Lund');
        expect(el.textContent).not.toContain('Nordic');
        // Nothing is kept before the person confirms.
        expect(r.names.people(null).map((p) => p.name).sort()).toEqual(['Anna', 'Bo Lund', 'Cleo Ray']);

        button(el, 'Add the surname').click();
        control(el, 'invite-use').click();
        await settle(r);
        const anna = r.names.people(null).find((p) => p.name === 'Anna Berg')!;
        expect(anna.aliases).toEqual(['Anna']);
        // A new invitee is not a kept person yet, and nobody is there just for being invited.
        expect(r.names.people(null).map((p) => p.name)).not.toContain('Dora Falk');
        expect(chips(el, 'On the invite')).toEqual(['Anna Berg', 'Bo Lund', 'Dora Falk']);
        expect(buttons(el).filter((b) => b.getAttribute('aria-pressed') === 'true')).toEqual([]);
        expect(JSON.stringify([...c.local], null, 0) + [...c.files.values()].join(' ') + JSON.stringify(c.data())).not.toContain('example.com');

        control(el, 'tick-all').click();
        expect(chips(el, 'On the invite')).toHaveLength(3);
        expect(group(el, 'On the invite').flatMap((g) => Array.from(g.querySelectorAll('button'))).map((b) => b.getAttribute('aria-pressed'))).toEqual(['true', 'true', 'true']);
        expect(button(el, 'Cleo Ray').getAttribute('aria-pressed')).toBe('false');
    });

    it('closing loses no names, confirmed or not', async () => {
        const { c, r } = await world(['Bo Lund']);
        const w = await show(c, r);
        paste(control<HTMLElement>(w.contentEl, 'invite-text'), { text: 'Bo Lund' });
        control(w.contentEl, 'invite-use').click();
        await settle(r);
        paste(control<HTMLElement>(w.contentEl, 'invite-text'), { text: 'Dora Falk' });
        const field = control<HTMLTextAreaElement>(w.contentEl, 'invite-text');
        field.value = 'Gus Holm <gus@example.com>';
        field.dispatchEvent(new Event('input'));
        w.close();
        expect(loadInvite(c.plugin.app, idOf(1))).toEqual({ invited: [{ id: expect.any(String), name: 'Bo Lund' }], pending: [{ name: 'Dora Falk' }, { name: 'Gus Holm' }] });
        const again = await show(c, r);
        expect(again.contentEl.textContent).toContain('Gus Holm');
        control(again.contentEl, 'speaker-none');
    });

    it('a picture is sent only by the button, which names where it goes, and is stored nowhere', async () => {
        const { c, r } = await world(['Anna Berg']);
        const w = await show(c, r);
        const before = JSON.stringify([...c.files, ...c.hidden, ...c.local]);
        paste(control<HTMLElement>(w.contentEl, 'invite-text'), { files: [screenshot()] });
        await settle(r);
        expect(sent.pictures).toEqual([]);
        expect(w.contentEl.textContent).toContain('Nothing is sent before you press the button.');
        expect(w.contentEl.textContent).toMatch(/your AI model \(.+\)/);
        control(w.contentEl, 'invite-read').click();
        await settle(r);
        expect(sent.pictures).toHaveLength(1);
        expect(w.contentEl.textContent).toContain('Kept person: Anna Berg');
        expect(w.contentEl.textContent).toContain('Dora Falk');
        expect(w.contentEl.textContent).not.toContain('Nordic');
        const after = JSON.stringify([...c.files, ...c.hidden, ...c.local]);
        expect(after).not.toContain('aW1hZ2U=');
        expect(after).not.toContain('iVBOR');
        expect(before).not.toContain(INVITE_KEY);
    });

    it('a picture is not sent without the agreement to that recipient', async () => {
        const { c, r } = await world(['Anna Berg']);
        const w = await show(c, r);
        c.settings.plaudAutoProcessConsent = null;
        paste(control<HTMLElement>(w.contentEl, 'invite-text'), { files: [screenshot()] });
        await settle(r);
        control(w.contentEl, 'invite-read').click();
        await settle(r);
        expect(sent.pictures).toEqual([]);
        expect(w.contentEl.querySelector('[role="alert"]')?.textContent).toContain(formatGuidance(describeError(getTranslations('en'), 'plaud-process-consent-needed')));
    });

    it('one person heard as several speakers takes one click each, and the count stays in the window', async () => {
        const { c, r } = await world(['Anna Berg']);
        const w = await show(c, r);
        button(w.contentEl, 'Anna Berg').click();
        control<HTMLInputElement>(w.contentEl, 'speaker-Speaker 2').dispatchEvent(new Event('change'));
        button(w.contentEl, 'Anna Berg (1 speaker)').click();
        expect(Array.from(w.contentEl.querySelectorAll('[data-slot]')).map((x) => x.textContent)).toEqual(['Anna Berg', 'Anna Berg']);
    });
});

describe('the invite panel keeps working and keeps every name', () => {
    /** Anna's surname is being saved until `finish` is called */
    async function saving(): Promise<{ c: Computer; r: PlaudRuntime; el: HTMLElement; finish: () => Promise<void> }> {
        const { c, r } = await world(['Anna']);
        const { contentEl: el } = await show(c, r);
        paste(control<HTMLElement>(el, 'invite-text'), { text: 'Anna Berg\nBo Lund\nDora Falk' });
        button(el, 'Add the surname').click();
        const rename = r.names.renamePerson.bind(r.names);
        let go = (): void => undefined;
        const held = new Promise<void>((res) => { go = res; });
        vi.spyOn(r.names, 'renamePerson').mockImplementation(async (...a) => { await held; return rename(...a); });
        control(el, 'invite-use').click();
        return { c, r, el, finish: async () => { go(); await settle(r); } };
    }
    const big = (): File => { const f = screenshot(); Object.defineProperty(f, 'size', { value: 21 * 1024 * 1024 }); return f; };
    const many = (n: number, from = 0): string => Array.from({ length: n }, (_, i) => `Zed${String.fromCharCode(97 + Math.floor((i + from) / 26))} Lind${String.fromCharCode(97 + ((i + from) % 26))}`).join('\n');

    it('a picture pasted while the names are being saved does not stop the saving', async () => {
        const { c, r, el, finish } = await saving();
        paste(control<HTMLElement>(el, 'invite-text'), { files: [screenshot()] });
        await settle(r);
        await finish();
        expect(chips(el, 'On the invite')).toEqual(['Anna Berg', 'Bo Lund', 'Dora Falk']);
        paste(control<HTMLElement>(el, 'invite-text'), { text: 'Gus Holm' });
        expect(control<HTMLButtonElement>(el, 'invite-use').disabled).toBe(false);
        expect(loadInvite(c.plugin.app, idOf(1)).pending).toEqual([{ name: 'Gus Holm' }]);
    });
    it('a name left out while the names are being saved stays out', async () => {
        const { el, finish } = await saving();
        buttons(el).find((b) => b.getAttribute('aria-label') === 'Leave out Dora Falk')!.click();
        await finish();
        expect(chips(el, 'On the invite')).toEqual(['Anna Berg', 'Bo Lund']);
    });
    it('a picture that is too large leaves the one being read alone', async () => {
        const { c, r } = await world(['Anna Berg']);
        const { contentEl: el } = await show(c, r);
        paste(control<HTMLElement>(el, 'invite-text'), { files: [screenshot()] });
        await settle(r);
        control(el, 'invite-read').click();
        paste(control<HTMLElement>(el, 'invite-text'), { files: [big()] });
        await settle(r);
        expect(loadInvite(c.plugin.app, idOf(1)).pending.map((p) => p.name)).toContain('Dora Falk');
    });
    it('names past the limit stay to check, with a reason, also after closing', async () => {
        const { c, r } = await world(['Anna Berg']);
        const w = await show(c, r);
        const el = w.contentEl;
        paste(control<HTMLElement>(el, 'invite-text'), { text: many(100) });
        const field = control<HTMLTextAreaElement>(el, 'invite-text');
        field.value = 'Gus Holm';
        field.dispatchEvent(new Event('input'));
        control(el, 'invite-add').click();
        expect(el.textContent).toContain('Gus Holm');
        control(el, 'invite-use').click();
        await settle(r);
        const kept = loadInvite(c.plugin.app, idOf(1));
        expect([kept.invited.length, kept.pending]).toEqual([100, [{ name: 'Gus Holm' }]]);
        expect(el.textContent).toContain('An invite holds 100 people');
    });
    it('reads more names than the limit in one paste, and says when a text is too long', async () => {
        expect(readInvite(many(130)).rows).toHaveLength(130);
        expect(readInvite(many(130)).cut).toBe(false);
        expect(readInvite(many(600)).cut).toBe(true);
        const { c, r } = await world(['Anna Berg']);
        const { contentEl: el } = await show(c, r);
        paste(control<HTMLElement>(el, 'invite-text'), { text: many(600) });
        expect(el.querySelector('[role="alert"]')?.textContent).toContain('too long');
        expect(loadInvite(c.plugin.app, idOf(1)).pending).toHaveLength(500);
    });
});

/** The tracking pane of an invite, as text: counted headers, `Surname, First`, the role under each, initials from the circles. */
const TRACKING = ['Accepted: 2', 'AB', 'Berg, Anna', 'Organizer', 'BL', 'Lund, Bo', 'Required', 'Tentative: 1', 'DF', 'Falk, Dora', 'Optional', 'Declined: 1', 'GH', 'Holm, Gus', 'Required', "Didn't respond: 3", 'EL', 'Lind, Eva', 'Required', 'CR', 'Ray, Cleo', 'Required'].join('\n');

describe('an invite\'s tracking list', () => {
    it('reads each row with its answer, no header, role or initials as a person, and counts the rows', () => {
        const read = readInvite(TRACKING);
        expect(read.rows.map((r) => `${r.name}: ${r.response}`)).toEqual(['Anna Berg: accepted', 'Bo Lund: accepted', 'Dora Falk: tentative', 'Gus Holm: declined', 'Eva Lind: none', 'Cleo Ray: none']);
        expect(read.stated).toBe(7);
        expect(readInvite('Accepted: 1\nAB Berg, Anna\nRequired').rows).toEqual([{ name: 'Anna Berg', response: 'accepted' }]);
        expect(readInvite('Accepted: 1\nvan der Holm Berg, Jan Willem\nRequired').rows.map((r) => r.name)).toEqual(['Jan Willem van der Holm Berg']);
    });

    it('offers everyone, says who did not get read, leaves only the declined out of Tick all, and keeps them in the speaker cap', async () => {
        const { c, r } = await world(['Anna Berg']);
        const w = await show(c, r);
        const el = w.contentEl;
        paste(control<HTMLElement>(el, 'invite-text'), { text: TRACKING });
        expect(el.textContent).toContain('The invite counts 7 people and 6 were read.');
        expect(el.textContent).toContain('New person · Did not respond');
        control(el, 'invite-use').click();
        await settle(r);
        expect(chips(el, 'On the invite')).toEqual(['Anna Berg', 'Bo Lund', 'Cleo Ray', 'Dora Falk', 'Eva Lind', 'Gus Holm']);
        expect(el.textContent).toContain('Declined: Gus Holm. Tick all leaves them out.');
        control(el, 'tick-all').click();
        expect(chips(el, 'On the invite').filter((n) => button(el, n).getAttribute('aria-pressed') === 'true')).toEqual(['Anna Berg', 'Bo Lund', 'Cleo Ray', 'Dora Falk', 'Eva Lind']);
        const invite = loadInvite(c.plugin.app, idOf(1));
        expect(speakerCap(invite.invited, [])).toBe(8);
    });

    it('is read the same from a screenshot', async () => {
        const { c, r } = await world(['Anna Berg']);
        sent.answer = JSON.stringify({ lines: TRACKING.split('\n') });
        const w = await show(c, r);
        paste(control<HTMLElement>(w.contentEl, 'invite-text'), { files: [screenshot()] });
        await settle(r);
        control(w.contentEl, 'invite-read').click();
        await settle(r);
        expect(loadInvite(c.plugin.app, idOf(1)).pending).toHaveLength(6);
        expect(w.contentEl.textContent).toContain('Kept person: Anna Berg · Accepted');
    });
});

describe('the window before an import', () => {
    it('keeps the invite apart from who was there', async () => {
        const c = computer('alpha', { meetingNamesFirst: true });
        const r = await go(c);
        let got: { present: Choice[]; invited: string[] } | null = null;
        const w = new MeetingPresentModal(c.plugin.app, c.plugin, r.names, 'Planning', [], (present, invite) => { got = { present, invited: invite.invited.map((i) => i.name) }; });
        windows.push(w);
        w.open();
        paste(control<HTMLElement>(w.contentEl, 'invite-text'), { text: 'Anna Berg\nBo Lund' });
        control(w.contentEl, 'invite-use').click();
        await settle(r);
        expect(chips(w.contentEl, 'On the invite')).toEqual(['Anna Berg', 'Bo Lund']);
        w.close();
        expect(got).toEqual({ present: [], invited: ['Anna Berg', 'Bo Lund'] });
    });
});

describe('the speaker cap of one recording', () => {
    const claim = (n: number, extra: object = {}) => ({ plaudId: `rec${n}`, kind: 'meeting' as const, kindSource: 'chosen' as const, notePath: `0 Inbox/m${n}.md`, audioPath: `Audio/rec${n}.mp3`, audioSha256: 'b'.repeat(64), ...extra });
    const names = (n: number): Array<{ name: string }> => Array.from({ length: n }, (_, i) => ({ name: `Person ${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}` }));

    it('is the people invited or there, plus two, within what Azure takes', () => {
        expect(speakerCap([], [{ name: 'Anna Berg' }])).toBeNull();
        expect(speakerCap(names(9), names(2))).toBe(11);
        expect(speakerCap([{ id: 'x', name: 'Anna' }], [{ id: 'x' }, { name: 'Bo' }])).toBe(4);
        expect(speakerCap(names(60), [])).toBe(35);
    });

    async function imported(invite: boolean) {
        const c = importer({ azureSpeechMaxSpeakers: 4 });
        c.settings.plaudAutoProcessConsent = { ...CONSENT, recipients: { ...CONSENT.recipients, diarization: WHO } } as never;
        const r = await go(c);
        const claimed = await r.processing.hooks()!.onImporting(claim(1, invite ? { invite: { invited: names(9), pending: [] } } : {}));
        expect(claimed.ok).toBe(true);
        const entry = c.journal().rec1;
        const inner = r.processing as unknown as { transcribeProvider(route: string, bytes: Uint8Array, e: unknown, s: AbortSignal): Promise<unknown>; transcribePorts(): TranscribePorts };
        await inner.transcribeProvider('diarized', new Uint8Array(10), entry, new AbortController().signal);
        const long = inner.transcribePorts().long!;
        return { c, entry, long, snapshot: await long.makeSnapshot(entry) };
    }

    it('reaches the request and a split recording, and leaves the setting alone', async () => {
        const { c, entry, long, snapshot } = await imported(true);
        expect(entry.maxSpeakers).toBe(11);
        expect(sent.audio[0].maxSpeakers).toBe(11);
        expect((sent.audio[0].phraseNames as string[]).slice(0, 2)).toEqual(['Person Aa', 'Person Ba']);
        expect(snapshot.maxSpeakers).toBe(11);
        expect(await long.snapshotAllowed(snapshot, entry)).toEqual({ ok: true, value: undefined });
        expect(c.settings.azureSpeechMaxSpeakers).toBe(4);
        expect(loadInvite(c.plugin.app, entry.meetingId).invited).toHaveLength(9);
    });
    it('without a list everything is as before', async () => {
        const { entry, snapshot } = await imported(false);
        expect('maxSpeakers' in entry).toBe(false);
        expect(sent.audio[0].maxSpeakers).toBeUndefined();
        expect(snapshot.maxSpeakers).toBe(4);
    });
});
