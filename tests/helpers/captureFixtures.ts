import type { CaptureEntry } from '../../src/services/captureInbox/captureTypes';
import { spokenTasks } from '../../src/services/captureInbox/spokenTasks';
import { scanInbox, type ScanOutcome } from '../../src/services/captureInbox/captureScanner';

export const captureEntry = (id: string, state: CaptureEntry['state'], over: Partial<CaptureEntry> = {}): CaptureEntry => ({
  id, state, fingerprint: 'f', processingVersion: 1, attempts: 0, createdAt: 1000, updatedAt: 1000, ...over,
});

export const spokenTaskTexts = (s: string) => spokenTasks(s).map((x) => x.text);

/** The scan outcome of a scan that must have succeeded. */
export async function scanOk(...args: Parameters<typeof scanInbox>): Promise<ScanOutcome> {
  const r = await scanInbox(...args);
  if (!r.ok) throw new Error(`scan failed: ${r.error}`);
  return r.value;
}
