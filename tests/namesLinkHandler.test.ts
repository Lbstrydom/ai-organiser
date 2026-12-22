/** The "Name the speakers" link opens the naming window for that one note, and for nothing it does not know as a waiting meeting. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTFile } from './mocks/obsidian';

const opened = vi.fn();
vi.mock('../src/commands/plaudImportCommands', () => ({ nameMeetingSpeakers: (...a: unknown[]) => opened(...a) }));
const notices: string[] = [];
vi.mock('obsidian', async (orig) => ({ ...(await orig<object>()), Notice: class { constructor(m: string) { notices.push(m); } } }));
vi.mock('../src/services/plaudImport/plaudGate', async (orig) => ({ ...(await orig<object>()), plaudImportActive: () => true }));

import { registerNamesLinkHandler } from '../src/services/filing/noteLinkHandler';
import { NAMES_LINK_ACTION } from '../src/services/meetingPipeline/namesWaitingBlock';

const file = createTFile('0 Inbox/A.md');
function plugin(over: { first?: boolean; known?: string[] } = {}): { handler: (p: Record<string, string>) => void } {
    let handler: (p: Record<string, string>) => void = () => undefined;
    const p = {
        settings: { meetingNamesFirst: over.first ?? true },
        t: { meetingPipeline: { noteLinkMissing: 'That note is not there.' } },
        app: { vault: { getAbstractFileByPath: (path: string) => (path === file.path ? file : null) } },
        plaudImport: { names: { notePathOf: (id: string) => (id === 'id' ? file.path : id === 'gone' ? 'nowhere.md' : null), meetingOf: (path: string) => ((over.known ?? [file.path]).includes(path) ? 'id' : null) } },
        registerObsidianProtocolHandler: (action: string, fn: typeof handler) => { expect(action).toBe(NAMES_LINK_ACTION); handler = fn; },
    };
    registerNamesLinkHandler(p as never);
    return { get handler() { return handler; } };
}

beforeEach(() => { opened.mockReset(); notices.length = 0; });

describe('the Name the speakers link', () => {
    it('opens the window for the note it names', async () => {
        plugin().handler({ meeting: 'id' });
        await vi.waitFor(() => expect(opened).toHaveBeenCalledWith(expect.anything(), file));
    });
    it('opens nothing for a note that is not a known meeting, or a path that is not there', () => {
        plugin({ known: [] }).handler({ meeting: 'id' });
        plugin().handler({ meeting: 'gone' });
        plugin().handler({});
        expect(opened).not.toHaveBeenCalled();
        expect(notices).toHaveLength(3);
    });
    it('does nothing with names first off', () => {
        plugin({ first: false }).handler({ meeting: 'id' });
        expect(opened).not.toHaveBeenCalled();
        expect(notices).toHaveLength(0);
    });
});
