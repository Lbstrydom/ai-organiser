/**
 * The one summary the person started: it says what is being summarised and for how long, can be cancelled, and a
 * second one is not started beside it without a word. The run ends when there is something to show.
 */
import { Notice } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { ProgressReporter } from './progress/progressReporter';

let current: { abort: AbortController; reporter: ProgressReporter<'summary'> } | null = null;

export async function inSummaryRun(plugin: AIOrganiserPlugin, name: string, work: () => Promise<void>): Promise<void> {
    if (current) {
        // Cancelled, but a step that cannot be stopped (a download, a transcription, an open question) is still on
        new Notice(current.abort.signal.aborted ? plugin.t.messages.summaryStillStopping : plugin.t.messages.summaryAlreadyRunning, 6000);
        return;
    }
    const abort = new AbortController();
    const reporter = new ProgressReporter<'summary'>({
        job: 'summarize',
        plugin,
        initialPhase: { key: 'summary', params: { text: plugin.t.messages.summarizingName.replace('{name}', () => name) } },
        resolvePhase: (p) => String(p.params?.text ?? ''),
        abortController: abort,
    });
    const run = { abort, reporter };
    current = run;
    try {
        await work();
    } finally {
        reporter.succeed();
        if (current === run) current = null;
    }
}

/** Another window that summarises on its own waits while this is true. */
export const summaryBusy = (): boolean => current !== null;

/** What a request of the running summary is cancelled with. */
export const summarySignal = (): AbortSignal | undefined => current?.abort.signal;

/** The person pressed Cancel: nothing more is shown or written. */
export const summaryStopped = (): boolean => current?.abort.signal.aborted === true;

/** One more line about how far it is, in the same notice. */
export function summaryProgress(text: string): void {
    current?.reporter.setPhase({ key: 'summary', params: { text } });
}

/** There is something to show: the notice goes, and the next summary may start. */
export function summaryReady(): void {
    current?.reporter.succeed();
    current = null;
}
