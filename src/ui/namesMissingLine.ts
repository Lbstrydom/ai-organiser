/**
 * "2 speakers without a name", under the title of a meeting note, with the button that opens the names window. Drawn in Reading view and
 * Live Preview, never written, and gone once every speaker has a name or the person said they do not know.
 */
import { debounce } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { NAMES_MISSING_EVENT } from '../services/meetingPipeline/people/meetingNamesService';
import { plural } from '../utils/plural';
import { lineButton, openNotes, titleLineHost } from './editor/titleLine';
import { openMeetingNames } from './modals/MeetingNamesModal';
import { markJob } from './components/jobNotice';

export function registerNamesMissingLine(plugin: AIOrganiserPlugin): void {
    const host = titleLineHost((path) => {
        const row = plugin.plaudImport?.names.missing().find((r) => r.notePath === path);
        if (!row) return null;
        return {
            key: JSON.stringify(row),
            draw: (doc) => {
                const line = doc.createElement('span');
                line.className = 'ai-organiser-meeting-files-line';
                const say = doc.createElement('span');
                say.textContent = plural(plugin.t.meetingNames.missingLine, row.count);
                const name = lineButton(doc, plugin.t.meetingNames.missingName, () => openMeetingNames(plugin, row.meetingId));
                markJob(name, 'nameSpeakers');
                // The short word on screen; the whole of it for a screen reader and on hover
                name.setAttribute('aria-label', plugin.t.meetingNames.missingNameTip);
                line.append(say, name);
                return line;
            },
        };
    }, 2);
    plugin.registerMarkdownPostProcessor(host.inReading);
    plugin.registerEditorExtension([host.extension]);
    const redraw = debounce(() => { for (const view of openNotes(plugin.app)) host.redraw(view); }, 200, true);
    // A custom event of this plugin: Obsidian's types name only its own
    plugin.registerEvent((plugin.app.workspace.on as (name: string, run: () => void) => ReturnType<typeof plugin.app.workspace.on>).call(plugin.app.workspace, NAMES_MISSING_EVENT, redraw));
}
