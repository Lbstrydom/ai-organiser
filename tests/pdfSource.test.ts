import { describe, it, expect } from 'vitest';
import { cleanSourceText, driveFileId, fileUrl, looksLikePdf, pdfIsInVault, pdfSourceKind } from '../src/utils/pdfSource';

const none = () => false;

describe('pdfSource', () => {
    it('strips the quotes of "Copy as path"', () => {
        expect(cleanSourceText(' "G:\\My Drive\\a b.pdf" ')).toBe('G:\\My Drive\\a b.pdf');
    });

    it('knows a file on this computer from a vault path and an address', () => {
        for (const path of ['G:\\My Drive\\a.pdf', 'C:/a.pdf', '\\\\server\\share\\a.pdf', 'file:///C:/a.pdf', '/Users/x/a.pdf']) {
            expect(pdfSourceKind(path, none)).toBe('file');
        }
        expect(pdfSourceKind('Folder/a.pdf', none)).toBe('vault');
        expect(pdfSourceKind('/Folder/a.pdf', () => true)).toBe('vault');
        expect(pdfSourceKind('https://example.com/a.pdf', none)).toBe('url');
    });

    it('never reads a path from the computer because a note names it, only because the person chose it', () => {
        for (const path of ['file://files.example.test/s/a.pdf', '//files.example.test/s/a.pdf', '\\\\files.example.test\\s\\a.pdf', 'C:/a.pdf', '/home/a.pdf']) {
            expect(pdfIsInVault(path, false, none)).toBe(true);
            expect(pdfIsInVault(path, true, none)).toBe(false);
        }
        expect(pdfIsInVault('Folder/a.pdf', false, none)).toBe(true);
        expect(pdfIsInVault('https://example.com/a.pdf', false, none)).toBe(false);
    });

    it('reads the file id of a Drive link', () => {
        expect(driveFileId('https://drive.google.com/file/d/1a-B_c/view?usp=sharing')).toBe('1a-B_c');
        expect(driveFileId('https://drive.google.com/open?id=xyz')).toBe('xyz');
        expect(driveFileId('https://drive.google.com/drive/folders/abc')).toBeNull();
        expect(driveFileId('https://example.com/file/d/abc')).toBeNull();
    });

    it('tells a PDF from a web page', () => {
        expect(looksLikePdf(new TextEncoder().encode('%PDF-1.7 ...'))).toBe(true);
        expect(looksLikePdf(new TextEncoder().encode('<!DOCTYPE html>'))).toBe(false);
    });

    it('makes a link that opens the file', () => {
        expect(fileUrl('G:\\My Drive\\a (1).pdf')).toBe('file:///G:/My%20Drive/a%20%281%29.pdf');
        expect(fileUrl('/home/a.pdf')).toBe('file:///home/a.pdf');
        expect(fileUrl('\\\\srv\\s\\a.pdf')).toBe('file://srv/s/a.pdf');
    });
});
