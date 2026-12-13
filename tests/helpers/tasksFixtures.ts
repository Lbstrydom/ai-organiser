import type { ScriptTransport } from '../../src/services/appsScriptClient';
import { run, type World } from './fakeGoogleScript';

export const exportId = (n: number): string => `aio-${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`;

export const reply = (body: unknown): ScriptTransport => async () => ({ status: 200, text: JSON.stringify(body) });

export const transportWith = (defaultScript: string) => (world: World, script = defaultScript): ScriptTransport => async ({ body }) => ({ status: 200, text: run(script, world, body) });
