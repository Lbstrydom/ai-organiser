/**
 * The setup window's model: four steps, each gated on the one before it, and which single action a step may offer. Pure, so the rules
 * (nothing is offered out of order; install and sign-in are buttons, never automatic) are tested without a window.
 */
import type { SetupRow } from './plaudSetup';

export type StepId = 'node' | 'cli' | 'signin' | 'test';
export type StepAction = 'get-node' | 'install' | 'login' | null;

export interface BoardInput {
    node: SetupRow | null;
    cli: SetupRow | null;
    signin: SetupRow | null;
    /** The test: ok = the latest recording was listed */
    test: SetupRow | null;
}

export interface BoardStep {
    id: StepId;
    row: SetupRow | null;
    /** The step before it is ok (a warning counts: an old tool still runs). */
    reachable: boolean;
    /** The one button the step offers right now, or null */
    action: StepAction;
}

const passes = (r: SetupRow | null): boolean => r !== null && (r.state === 'ok' || r.state === 'warn');

export function deriveBoard(input: BoardInput): BoardStep[] {
    const nodeOk = passes(input.node) && input.node?.state === 'ok';
    const cliPresent = passes(input.cli);
    const signedIn = input.signin?.state === 'ok';
    return [
        { id: 'node', row: input.node, reachable: true, action: input.node !== null && !nodeOk ? 'get-node' : null },
        // Install needs a working Node; an old Node never gets as far as running npm.
        { id: 'cli', row: input.cli, reachable: nodeOk, action: nodeOk && input.cli !== null && (input.cli.state === 'missing' || input.cli.state === 'warn') ? 'install' : null },
        { id: 'signin', row: input.signin, reachable: nodeOk && cliPresent, action: nodeOk && cliPresent && input.signin?.state === 'missing' ? 'login' : null },
        { id: 'test', row: input.test, reachable: nodeOk && cliPresent && signedIn, action: null },
    ];
}

/** Every step passes (a warning on the tool's age does not block). */
export const boardComplete = (input: BoardInput): boolean =>
    input.node?.state === 'ok' && passes(input.cli) && input.signin?.state === 'ok' && input.test?.state === 'ok';
