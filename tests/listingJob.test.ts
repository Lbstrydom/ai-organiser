import { describe, it, expect, vi } from 'vitest';
import { LISTING_REUSE_MS, listingKey, startListingJob } from '../src/services/cloudInventory/listingJob';
import type { TreeListing } from '../src/services/cloudInventory/driveListClient';

const done: TreeListing = { status: 'complete', files: [], foldersVisited: 1 };
const KEY = listingKey('https://script.google.com/macros/s/x/exec ', 'F1');

describe('listing job', () => {
	it('tells a watcher the counts, at once and on each change', async () => {
		let report: (f: number, n: number) => void = () => undefined;
		let finish: (l: TreeListing) => void = () => undefined;
		const job = startListingJob(KEY, (_s, onProgress) => { report = onProgress; return new Promise((r) => { finish = r; }); });
		const seen: string[] = [];
		const unwatch = job.watch((f, n) => seen.push(`${f}/${n}`));
		report(2, 5);
		unwatch();
		report(3, 6);
		expect(seen).toEqual(['0/0', '2/5']);
		finish(done);
		await expect(job.result).resolves.toBe(done);
		expect(job.state()).toBe('done');
	});

	it('is reusable while running and shortly after, for the same link and folder only', async () => {
		const job = startListingJob(KEY, async () => done);
		expect(job.reusableFor(KEY)).toBe(true);
		await job.result;
		expect(job.reusableFor(listingKey('https://script.google.com/macros/s/x/exec', 'F1'))).toBe(true);
		expect(job.reusableFor(listingKey('https://script.google.com/macros/s/x/exec', 'F2'))).toBe(false);
		expect(job.reusableFor(KEY, Date.now() + LISTING_REUSE_MS + 1)).toBe(false);
	});

	it('aborts the read when cancelled and answers cancelled', async () => {
		const aborted = vi.fn();
		let finish: (l: TreeListing) => void = () => undefined;
		const job = startListingJob(KEY, (signal) => { signal.addEventListener('abort', aborted); return new Promise((r) => { finish = r; }); });
		job.cancel();
		finish(done);
		await expect(job.result).resolves.toMatchObject({ status: 'failed', error: 'cancelled' });
		expect(aborted).toHaveBeenCalled();
		expect(job.state()).toBe('cancelled');
		expect(job.reusableFor(KEY)).toBe(false);
	});

	it('never rejects, and a failed read is not reused', async () => {
		const job = startListingJob(KEY, async () => { throw new Error('boom'); });
		await expect(job.result).resolves.toMatchObject({ status: 'failed', error: 'script-network' });
		expect(job.reusableFor(KEY)).toBe(false);
	});
});
