/** Where Drive for desktop and OneDrive put a `Kindle Scribe` folder. Only looks; a drive that does not answer is skipped. */
import type { NodeDeps } from '../offload/fingerprint';

const NAME = 'Kindle Scribe';
const WAIT_MS = 2000;

export interface FinderHost {
    home: string;
    platform: string;
}

/** The answer, or `fallback` when a sleeping or lost drive does not give one in time. */
async function within<T>(look: Promise<T>, fallback: T): Promise<T> {
    let timer: number | undefined;
    const late = new Promise<T>((resolve) => { timer = window.setTimeout(() => resolve(fallback), WAIT_MS); });
    try { return await Promise.race([look, late]); } finally { if (timer !== undefined) window.clearTimeout(timer); }
}

const folderThere = (deps: NodeDeps, path: string): Promise<boolean> => within(deps.fs.promises.stat(path).then((s) => s.isDirectory(), () => false), false);

const names = (deps: NodeDeps, dir: string): Promise<string[]> => within(deps.fs.promises.readdir(dir).catch(() => [] as string[]), []);

export async function findScribeFolders(deps: NodeDeps, host: FinderHost): Promise<string[]> {
    const { join } = deps.path;
    const places: string[] = [];
    if (host.platform === 'win32') {
        for (const letter of 'DEFGHIJKLMNOPQRSTUVWXYZ') places.push(join(`${letter}:\\`, 'My Drive', NAME));
    }
    for (const dir of await names(deps, host.home)) {
        if (/^OneDrive/i.test(dir)) places.push(join(host.home, dir, NAME), join(host.home, dir, 'Documents', NAME));
        if (/^(My Drive|Google Drive)$/i.test(dir)) places.push(join(host.home, dir, NAME), join(host.home, dir, 'My Drive', NAME));
    }
    const cloud = join(host.home, 'Library', 'CloudStorage');
    for (const dir of await names(deps, cloud)) {
        if (dir.startsWith('GoogleDrive-')) places.push(join(cloud, dir, 'My Drive', NAME));
        if (dir.startsWith('OneDrive')) places.push(join(cloud, dir, NAME), join(cloud, dir, 'Documents', NAME));
    }
    const there = await Promise.all(places.map(async (place) => ((await folderThere(deps, place)) ? place : null)));
    return there.filter((p): p is string => p !== null);
}
