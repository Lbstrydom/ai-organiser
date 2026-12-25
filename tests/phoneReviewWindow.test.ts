/** @vitest-environment happy-dom */
/** The review window on a phone: what it says before and after the computer's decisions have arrived, and what its buttons do. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async (orig) => (await import('./helpers/domObsidian')).domObsidian(await orig<object>()));

import { Platform } from 'obsidian';
import { MeetingActionsReviewModal } from '../src/ui/modals/MeetingActionsReviewModal';
import { getTranslations } from '../src/i18n';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { MEETING_PATH, meetingText } from './helpers/choiceWorld';
import { Device, freshGoogle, googleTasks, sync } from './helpers/devices';
import { flush } from './helpers/testUtils';

const t = getTranslations('en').meetingPipeline;
const PC = 'aaaa0000-0000-4000-8000-000000000001', PHONE = 'bbbb0000-0000-4000-8000-000000000002';
beforeEach(() => { installObsidianDomShims(); freshGoogle(); (Platform as { isMobile: boolean }).isMobile = true; });
afterEach(() => { (Platform as { isMobile: boolean }).isMobile = false; document.body.replaceChildren(); });

const show = async (d: Device): Promise<MeetingActionsReviewModal> => { const m = new MeetingActionsReviewModal({} as never, d.plugin2, d.service, MEETING_PATH); m.open(); await flush(60); return m; };
const button = (words: string): HTMLButtonElement | undefined => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.startsWith(words));
const text = (): string => document.body.textContent ?? '';

async function pair(): Promise<{ pc: Device; ph: Device }> {
    const pc = new Device(PC, { meetingActionsDeviceId: PC }), ph = new Device(PHONE);
    (Platform as { isMobile: boolean }).isMobile = false;
    await pc.service.shareAtStart();
    (Platform as { isMobile: boolean }).isMobile = true;
    return { pc, ph };
}

describe('the review on a phone', () => {
    it('says what to do until the decisions of the computer are here; then it is the same window as there', async () => {
        const { pc, ph } = await pair();
        const first = await show(ph);
        expect(text()).toContain(t.reviewOtherDevice);
        expect(document.querySelectorAll('input[type=checkbox]')).toHaveLength(0);
        expect(button(t.reviewHere)).toBeDefined();
        first.close(); document.body.replaceChildren();
        sync(pc, ph);
        await show(ph);
        expect(text()).not.toContain(t.reviewOtherDevice);
        expect(button(t.reviewHere)).toBeUndefined();
        button('Send')!.click();
        await flush(200);
        expect(googleTasks().length).toBeGreaterThan(0);
        sync(pc, ph);
        expect(await pc.row('Run an analysis')).toBeNull();
    });

    it('without the connection to the script: says so, no Send, Dismiss works', async () => {
        const { pc, ph } = await pair();
        sync(pc, ph);
        (ph.plugin2 as { secretStorageService: { getSecret: () => Promise<null> } }).secretStorageService.getSecret = async () => null;
        await show(ph);
        expect(text()).toContain('This device is not connected to your Google script yet.');
        expect(button('Send')!.disabled).toBe(true);
        expect(button(t.dismissSelected)!.disabled).toBe(false);
    });

    it('Google has it with other words: no tick, "Send as new" and Dismiss', async () => {
        const { pc, ph } = await pair();
        sync(pc, ph);
        (Platform as { isMobile: boolean }).isMobile = false;
        await pc.send('Run an analysis');
        (Platform as { isMobile: boolean }).isMobile = true;
        ph.put(MEETING_PATH, meetingText().replace('the three pilots', 'all pilots'));
        await ph.send('Run an analysis');
        await show(ph);
        const row = Array.from(document.querySelectorAll('li')).find((li) => li.textContent?.includes('Run an analysis'))!;
        expect(row.querySelector('input')).toBeNull();
        expect(Array.from(row.querySelectorAll('button')).map((b) => b.textContent)).toEqual(expect.arrayContaining([t.sendAsNew, t.dismissSelected]));
        expect(row.textContent).toContain('Google Tasks already has this action');
    });

    it('a decision that could not be put with the notes is said, and an unread file too', async () => {
        const { pc, ph } = await pair();
        sync(pc, ph);
        ph.settings.protectedFolders = ['AI-Organiser'];
        ph.put(`AI-Organiser/Config/Decisions/aio-decisions-cccccccccccc-2027.md`, 'not here yet');
        await ph.service.open();
        const at = (await ph.row('Book'))!;
        await ph.service.settle([at], 'dismiss');
        await show(ph);
        expect(text()).toContain('Your other devices cannot see what you decide here.');
        expect(text()).toContain(t.reviewFilesUnreadable);
    });
});
