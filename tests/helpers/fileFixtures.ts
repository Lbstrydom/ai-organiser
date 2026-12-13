import { TFile } from 'obsidian';
import { createTFile } from '../mocks/obsidian';

export function makeFile(path: string): TFile {
    return createTFile(path) as unknown as TFile;
}

export const markdownFiles = (n: number) => Array.from({ length: n }, (_, i) => ({ path: `n${i}.md` })) as never[];

export function makeNamedTFile(path: string): TFile {
    const f = Object.create(TFile.prototype) as TFile;
    (f as { path: string }).path = path;
    (f as { name: string }).name = path.split('/').pop() ?? path;
    (f as { extension: string }).extension = path.split('.').pop() ?? '';
    return f;
}

export function makeStatTFile(path: string): TFile {
    const f = Object.create(TFile.prototype) as TFile;
    (f as { path: string }).path = path;
    const ext = path.includes('.') ? path.split('.').pop() ?? '' : '';
    (f as { extension: string }).extension = ext;
    const basename = path.split('/').pop() ?? path;
    (f as { name: string }).name = basename;
    (f as { stat: { mtime: number } }).stat = { mtime: 0 };
    return f;
}

export function makeBareTFile(path: string): TFile {
    const f = Object.create(TFile.prototype) as TFile;
    (f as { path: string }).path = path;
    return f;
}
