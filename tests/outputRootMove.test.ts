/**
 * Moving the output root out of an inbox folder must not cut off what is already there, and minutes may still arrive in the inbox.
 */
import { describe, it, expect } from 'vitest';
import { TFile, TFolder } from 'obsidian';
import {
    DEFAULT_SETTINGS, getMinutesOutputFullPath, getPluginManagedFolders, type AIOrganiserSettings,
} from '../src/core/settings';
import { plaudAudioFolder, plaudSidecarFolder, plaudTranscriptRoots } from '../src/services/plaudImport/plaudGate';
import { checkMeetingInbox } from '../src/services/meetingPipeline/meetingInboxGate';
import { ParticipantListService, participantListFolders } from '../src/services/participantListService';

const base = (over: Partial<AIOrganiserSettings> = {}): AIOrganiserSettings => ({
    ...DEFAULT_SETTINGS, pluginFolder: 'AI-Organiser', sweepInboxFolders: ['0 Inbox', 'Clippings'],
    featureFlags: { ...DEFAULT_SETTINGS.featureFlags, 'plaud-import': true }, ...over,
});

describe('Plaud files survive a change of output root', () => {
    const OLD = 'AI-Organiser/Plaud transcripts';

    it.each(['', 'AI-Organiser', 'Elsewhere'])('transcripts written while the root was the inbox are still read with root "%s"', (outputRootFolder) => {
        expect(plaudTranscriptRoots(base({ outputRootFolder }))).toContain(OLD);
    });

    it('with the root in the inbox the only root is the fallback, never a folder inside the inbox', () => {
        expect(plaudTranscriptRoots(base({ outputRootFolder: '0 Inbox' }))).toEqual([OLD]);
    });

    it('feature off stays empty', () => {
        expect(plaudTranscriptRoots(base({ featureFlags: {} }))).toEqual([]);
    });

    it('writing stays in the fallback folders where the vault already has them', () => {
        const has = () => true;
        const s = base({ outputRootFolder: 'AI-Organiser' });
        expect(plaudSidecarFolder(s, has)).toBe(OLD);
        expect(plaudAudioFolder(s, has)).toBe('AI-Organiser/Plaud recordings');
    });

    it('a vault without them writes to the usual folders', () => {
        const s = base({ outputRootFolder: 'AI-Organiser' });
        expect(plaudSidecarFolder(s, () => false)).toBe('AI-Organiser/Transcripts/Plaud');
        expect(plaudAudioFolder(s, () => false)).toBe('AI-Organiser/Recordings/Plaud');
    });

    it.each([OLD, 'AI-Organiser/Transcripts/Plaud', 'AI-Organiser/Plaud recordings', 'AI-Organiser/Recordings/Plaud'])(
        'the meeting inbox may not be %s', (meetingInboxFolder) => {
            const got = checkMeetingInbox(base({ outputRootFolder: 'AI-Organiser', meetingInboxFolder }), '.obsidian', () => false);
            expect(got.ok ? 'ok' : got.error).toBe('meeting-inbox-overlaps');
        });
});

describe('minutes can arrive in an inbox folder', () => {
    it.each([['0 Inbox', '0 Inbox'], ['0 Inbox/Meetings', '0 Inbox/Meetings'], ['Clippings/Minutes/', 'Clippings/Minutes']])(
        '"%s" is taken as written', (minutesOutputFolder, expected) => {
            expect(getMinutesOutputFullPath(base({ outputRootFolder: 'AI-Organiser', minutesOutputFolder }))).toBe(expected);
        });

    it.each([
        [{ outputRootFolder: '0 Inbox', minutesOutputFolder: 'Meetings' }, '0 Inbox/Meetings'],
        [{ outputRootFolder: '0 Inbox', minutesOutputFolder: '0 Inbox/Meetings' }, '0 Inbox/Meetings'],
        [{ outputRootFolder: 'AI-Organiser', minutesOutputFolder: 'Meetings' }, 'AI-Organiser/Meetings'],
        [{ outputRootFolder: '', minutesOutputFolder: 'AI-Organiser/Meetings' }, 'AI-Organiser/Meetings'],
        [{ outputRootFolder: '', minutesOutputFolder: '0 Inbox/Meetings', sweepInboxFolders: [] }, 'AI-Organiser/0 Inbox/Meetings'],
    ])('every other value resolves as before: %o', (over, expected) => {
        expect(getMinutesOutputFullPath(base(over))).toBe(expected);
    });

    it.each(['AI-Organiser', 'Output'])('the inbox itself is never a managed folder (root %s)', (outputRootFolder) => {
        const managed = getPluginManagedFolders(base({ outputRootFolder, minutesOutputFolder: '0 Inbox' }));
        expect(managed).not.toContain('0 Inbox');
    });

    it.each(['AI-Organiser', 'Output'])('a minutes folder inside the inbox stays managed (root %s)', (outputRootFolder) => {
        const managed = getPluginManagedFolders(base({ outputRootFolder, minutesOutputFolder: '0 Inbox/Meetings' }));
        expect(managed).toContain('0 Inbox/Meetings');
        expect(managed).not.toContain('0 Inbox');
    });
});

function participantApp() {
    const files = new Map<string, TFile | TFolder>();
    const text = new Map<string, string>();
    const add = <T extends TFile | TFolder>(node: T, path: string): T => {
        node.path = path;
        node.name = path.slice(path.lastIndexOf('/') + 1);
        files.set(path, node);
        const parent = files.get(path.slice(0, path.lastIndexOf('/')));
        if (parent instanceof TFolder) parent.children.push(node);
        return node;
    };
    const createFolder = async (path: string) => {
        const parts = path.split('/');
        parts.forEach((_, i) => { const p = parts.slice(0, i + 1).join('/'); if (!files.has(p)) add(new TFolder(), p); });
    };
    const create = async (path: string, body: string) => {
        const file = add(new TFile(), path);
        file.extension = 'md';
        file.basename = file.name.replace(/\.md$/, '');
        text.set(path, body);
        return file;
    };
    const app = {
        vault: {
            getAbstractFileByPath: (p: string) => files.get(p) ?? null,
            createFolder, create,
            read: async (f: TFile) => text.get(f.path) ?? '',
            modify: async (f: TFile, body: string) => { text.set(f.path, body); },
        },
    };
    return { app: app as never, createFolder, create, text };
}

describe('saved participant lists', () => {
    const list = (name: string) => `---\nname: ${name}\n---\n\nAda Example | Engineer\n`;

    it('stay out of the inbox when minutes arrive there', () => {
        const s = base({ outputRootFolder: 'AI-Organiser', minutesOutputFolder: '0 Inbox/Meetings' });
        expect(participantListFolders(s)).toEqual(['AI-Organiser/Meetings', '0 Inbox/Meetings']);
    });

    it('are still found where they were while the root was the inbox, with the minutes setting unchanged', () => {
        const s = base({ outputRootFolder: 'AI-Organiser', minutesOutputFolder: 'Meetings' });
        expect(participantListFolders(s)).toEqual(['AI-Organiser/Meetings', '0 Inbox/Meetings', 'Clippings/Meetings']);
    });

    it('are where they always were when minutes are outside the inbox', () => {
        const s = base({ outputRootFolder: '', minutesOutputFolder: 'Minutes' });
        expect(participantListFolders(s)).toEqual(['AI-Organiser/Minutes', 'AI-Organiser/Meetings', '0 Inbox/Minutes', 'Clippings/Minutes']);
    });

    it('are read from the old place too, saved to the new one, and the new copy wins', async () => {
        const vault = participantApp();
        await vault.createFolder('0 Inbox/Meetings/participants');
        await vault.create('0 Inbox/Meetings/participants/team.md', list('Team'));
        const service = new ParticipantListService(vault.app, 'AI-Organiser/Meetings', ['0 Inbox/Meetings']);

        const [old] = await service.listParticipantLists();
        expect(old.name).toBe('Team');
        expect((await service.getById('team'))?.name).toBe('Team');
        expect((await service.createParticipantList('Team', [])).id).toBe('team-1');

        expect(await service.save({ ...old, name: 'Team renamed' })).toBe('AI-Organiser/Meetings/participants/team.md');
        expect((await service.listParticipantLists()).map((l) => l.name)).toEqual(['Team', 'Team renamed']);
        expect(vault.text.get('0 Inbox/Meetings/participants/team.md')).toBe(list('Team'));
    });
});
