/**
 * A meeting read in one call: the computer, the runtime and the model's answers that the tests of the whole reading, its brief layout and its
 * remake share. Each was copied into four test files before.
 */
import { ok } from '../../src/core/result';
import type { AIOrganiserSettings } from '../../src/core/settings';
import { ProcessingRuntime } from '../../src/services/meetingPipeline/processingRuntime';
import { computer, type Computer } from './meetingNamesWorld';

/** The call that reads the whole meeting. */
export const isWhole = (o: any): boolean => o?.label === 'minutes-whole';
/** The summary is the pipeline's own call: it has a time limit of two minutes. */
export const isGlance = (o: any): boolean => o?.timeoutMs === 120_000;
export const modelReply = (v: unknown) => ({ success: true, content: JSON.stringify(v) });

export const firstNote = (c: Computer): string => c.files.get(c.journal().rec1.notePath)!;

export const wholeComputer = (over: Partial<AIOrganiserSettings> = {}): Computer => computer('alpha', {
    serviceType: 'cloud', cloudServiceType: 'azure-claude', cloudModel: 'claude-sonnet-5-5', meetingNameSpeakers: true, meetingReadWhole: true, ...over,
});
/** The same computer of somebody who is called Anna in the notes. */
export const annasComputer = (over: Partial<AIOrganiserSettings>): Computer => wholeComputer({ meetingMyNames: ['Anna'], ...over });

const basePorts = () => ({
    actions: () => ({ decided: async () => ({ ok: true, value: new Set<string>() }), relabel: async (_: string, edit: (d: unknown) => Promise<{ result: unknown }>) => (await edit({ ok: true, value: () => new Set<string>() })).result }) as never,
    plaudLedger: () => ({ v: 1, entries: {}, pending: {} }) as never, sidecarFolder: () => 'AI-Organiser/Transcripts/Plaud', importFolder: () => '0 Inbox', ownsImport: () => true, emit: () => undefined,
});
/** The ports with an agenda of three points. */
export const agendaPorts = () => ({ ...basePorts(), agendaPoints: async () => ok(['Hedge', 'Party place', 'Parking']) });

export const startRuntime = (c: Computer): ProcessingRuntime => new ProcessingRuntime(c.plugin, basePorts());

/** Wait until the runtime has nothing left to do. */
export async function rest(r: ProcessingRuntime): Promise<void> {
    for (let i = 0; i < 12; i++) { await r.whenIdle(); await new Promise((f) => setTimeout(f, 0)); }
}
