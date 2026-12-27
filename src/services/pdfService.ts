/**
 * PDF Service
 * Handles PDF files for multimodal LLM summarization
 */

import { App, TFile, requestUrl } from 'obsidian';
import { abortableRequestUrl } from '../utils/abortableRequestUrl';
import { driveDownloadUrl, driveFileId, looksLikePdf } from '../utils/pdfSource';
import { PDF_MAX_BYTES } from './pdf/pdfSummaryReader';
import type { GuidanceCode } from '../core/friendlyErrors';
import { getFs, getPath } from '../utils/desktopRequire';
import { logger } from '../utils/logger';

export interface PdfContent {
    fileName: string;
    filePath: string;
    base64Data: string;
    mimeType: 'application/pdf';
    sizeBytes: number;
}

export interface PdfServiceResult {
    success: boolean;
    content?: PdfContent;
    error?: string;
}

/** The bytes of a PDF to summarise, wherever it is. `filePath`: the vault path, the file on this computer, or the address. */
export interface PdfBytes {
    fileName: string;
    filePath: string;
    bytes: ArrayBuffer;
}

export type PdfBytesResult = { ok: true; value: PdfBytes } | { ok: false; error: GuidanceCode };

// Max PDF size (20MB) - most multimodal APIs have limits
const MAX_PDF_SIZE_BYTES = 20 * 1024 * 1024;

export class PdfService {
    constructor(private app: App) {}

    /**
     * Read PDF file and convert to base64 for multimodal LLM
     */
    async readPdfAsBase64(file: TFile): Promise<PdfServiceResult> {
        try {
            // Check file size
            if (file.stat.size > MAX_PDF_SIZE_BYTES) {
                return {
                    success: false,
                    error: `PDF file is too large (${Math.round(file.stat.size / 1024 / 1024)}MB). Maximum size is 20MB.`,
                };
            }

            const arrayBuffer = await this.app.vault.readBinary(file);
            const base64 = this.arrayBufferToBase64(arrayBuffer);

            return {
                success: true,
                content: {
                    fileName: file.name,
                    filePath: file.path,
                    base64Data: base64,
                    mimeType: 'application/pdf',
                    sizeBytes: file.stat.size,
                },
            };
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown error';
            return {
                success: false,
                error: `Failed to read PDF: ${errorMessage}`,
            };
        }
    }

    /**
     * Read external PDF file (outside vault) or download from URL and convert to base64
     * Supports both local file paths and HTTP(S) URLs
     */
    async readExternalPdfAsBase64(filePathOrUrl: string): Promise<PdfServiceResult> {
        // If it's a URL, download and convert to base64
        if (filePathOrUrl.startsWith('http://') || filePathOrUrl.startsWith('https://')) {
            return this.downloadPdfAsBase64(filePathOrUrl);
        }

        // Local file path (desktop-only)
        const fsMod = getFs();
        if (!fsMod) {
            return { success: false, error: 'External PDF reading requires desktop Obsidian' };
        }
        const fs = fsMod.promises;
        const pathMod = getPath();
        if (!pathMod) {
            return { success: false, error: 'External PDF reading requires desktop Obsidian' };
        }
        try {
            const normalizedPath = this.normalizeExternalPath(filePathOrUrl);
            const stats = await fs.stat(normalizedPath);

            if (!stats.isFile()) {
                return { success: false, error: 'File not found locally. Please ensure it is synced to your device.' };
            }

            if (stats.size > MAX_PDF_SIZE_BYTES) {
                return {
                    success: false,
                    error: `PDF file is too large (${Math.round(stats.size / 1024 / 1024)}MB). Maximum size is 20MB.`,
                };
            }

            const data = await fs.readFile(normalizedPath);
            const base64 = Buffer.from(data).toString('base64');

            return {
                success: true,
                content: {
                    fileName: pathMod.basename(normalizedPath),
                    filePath: normalizedPath,
                    base64Data: base64,
                    mimeType: 'application/pdf',
                    sizeBytes: stats.size,
                },
            };
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Unknown error';
            if (message.includes('ENOENT')) {
                return { success: false, error: 'File not found locally. Please ensure it is synced to your device.' };
            }
            return { success: false, error: `Failed to read PDF: ${message}` };
        }
    }

    /**
     * Download PDF from URL and convert to base64 (without saving to vault)
     * Enforces HTTPS and size limits
     */
    private async downloadPdfAsBase64(url: string): Promise<PdfServiceResult> {
        try {
            // Enforce HTTPS
            if (!url.startsWith('https://')) {
                return { success: false, error: 'PDF download requires HTTPS. Insecure HTTP URLs are not supported.' };
            }

            const response = await requestUrl({ url, method: 'GET' });

            if (!response.arrayBuffer) {
                return { success: false, error: 'Failed to download PDF: empty response.' };
            }

            const sizeBytes = response.arrayBuffer.byteLength;
            if (sizeBytes > MAX_PDF_SIZE_BYTES) {
                return {
                    success: false,
                    error: `Downloaded PDF is too large (${Math.round(sizeBytes / 1024 / 1024)}MB). Maximum size is 20MB.`,
                };
            }

            // Extract filename from URL
            let fileName = 'downloaded.pdf';
            try {
                const parsed = new URL(url);
                const pathParts = parsed.pathname.split('/');
                const lastPart = pathParts.at(-1);
                if (lastPart?.toLowerCase().endsWith('.pdf')) {
                    fileName = decodeURIComponent(lastPart);
                }
            } catch {
                // Use default filename
            }

            const base64 = this.arrayBufferToBase64(response.arrayBuffer);

            return {
                success: true,
                content: {
                    fileName,
                    filePath: url,
                    base64Data: base64,
                    mimeType: 'application/pdf',
                    sizeBytes,
                },
            };
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Unknown error';
            return { success: false, error: `Failed to download PDF from URL: ${message}` };
        }
    }

    /** A PDF of the vault, to summarise. Its size does not matter here: a large one is read in parts. */
    async readVaultPdfBytes(file: TFile): Promise<PdfBytesResult> {
        if (file.stat.size > PDF_MAX_BYTES) return { ok: false, error: 'pdf-cannot-split' };
        try {
            return { ok: true, value: { fileName: file.name, filePath: file.path, bytes: await this.app.vault.readBinary(file) } };
        } catch (error) {
            logger.warn('Core', 'Could not read the PDF:', error);
            return { ok: false, error: 'pdf-not-found' };
        }
    }

    /** A PDF outside the vault: a file on this computer, read where it is and never written, or a web address. */
    async readOutsidePdfBytes(source: string, signal?: AbortSignal): Promise<PdfBytesResult> {
        if (/^https?:\/\//i.test(source)) return this.downloadPdfBytes(source, signal);
        const fs = getFs()?.promises;
        const pathMod = getPath();
        if (!fs || !pathMod) return { ok: false, error: 'pdf-desktop-only' };
        try {
            const path = this.normalizeExternalPath(source);
            const stats = await fs.stat(path);
            if (!stats.isFile()) return { ok: false, error: 'pdf-not-found' };
            if (stats.size > PDF_MAX_BYTES) return { ok: false, error: 'pdf-cannot-split' };
            const data = await fs.readFile(path);
            const bytes = new Uint8Array(data.byteLength);
            bytes.set(data);
            return { ok: true, value: { fileName: pathMod.basename(path), filePath: path, bytes: bytes.buffer } };
        } catch (error) {
            logger.warn('Core', 'Could not read the PDF:', error);
            return { ok: false, error: 'pdf-not-found' };
        }
    }

    /** Nothing is saved: the note links to the address. A Drive file link is asked for the file itself. */
    private async downloadPdfBytes(url: string, signal?: AbortSignal): Promise<PdfBytesResult> {
        // Only ever asked over https; an http link is tried there
        const secure = url.replace(/^http:\/\//i, 'https://');
        if (!secure.toLowerCase().startsWith('https://')) return { ok: false, error: 'pdf-download-failed' };
        const driveId = driveFileId(secure);
        try {
            const request = { url: driveId ? driveDownloadUrl(driveId) : secure, method: 'GET', throw: false };
            const response = await (signal ? abortableRequestUrl(request, { signal }) : requestUrl(request));
            if (driveId && (response.status === 401 || response.status === 403)) {
                return { ok: false, error: /quota/i.test(response.text ?? '') ? 'pdf-download-failed' : 'pdf-link-private' };
            }
            if (response.status < 200 || response.status >= 300) return { ok: false, error: 'pdf-download-failed' };
            const bytes = response.arrayBuffer;
            if (bytes.byteLength > PDF_MAX_BYTES) return { ok: false, error: 'pdf-cannot-split' };
            if (!looksLikePdf(bytes)) {
                if (!driveId) return { ok: false, error: 'pdf-link-not-pdf' };
                const text = response.text ?? '';
                if (/quota exceeded/i.test(text)) return { ok: false, error: 'pdf-download-failed' };
                // Drive answers a private file with its sign-in page; a shared Word file or picture arrives as itself
                return { ok: false, error: /<html/i.test(text.slice(0, 2000)) ? 'pdf-link-private' : 'pdf-link-not-pdf' };
            }
            return { ok: true, value: { fileName: this.downloadName(url, response.headers), filePath: url, bytes } };
        } catch (error) {
            if (signal?.aborted) throw error;
            logger.warn('Core', 'Could not download the PDF:', error);
            return { ok: false, error: 'pdf-download-failed' };
        }
    }

    private downloadName(url: string, headers: Record<string, string> | undefined): string {
        const sent = Object.entries(headers ?? {}).find(([k]) => k.toLowerCase() === 'content-disposition')?.[1] ?? '';
        const named = /filename\*=UTF-8''([^;]+)/i.exec(sent)?.[1] ?? /filename="?([^";]+)"?/i.exec(sent)?.[1];
        const last = new URL(url).pathname.split('/').at(-1) ?? '';
        const raw = named ?? (last.toLowerCase().endsWith('.pdf') ? last : 'downloaded.pdf');
        let name = raw;
        try { name = decodeURIComponent(raw); } catch { /* kept as sent */ }
        // The name is shown inside a link in the note.
        return name.replace(/[[\]()]/g, ' ').trim() || 'downloaded.pdf';
    }

    /** The whole PDF as one request takes it. */
    toContent(pdf: PdfBytes): PdfContent {
        return {
            fileName: pdf.fileName,
            filePath: pdf.filePath,
            base64Data: this.arrayBufferToBase64(pdf.bytes),
            mimeType: 'application/pdf',
            sizeBytes: pdf.bytes.byteLength,
        };
    }

    /**
     * Get list of PDF files in attachments folder
     */
    getPdfsInAttachments(): TFile[] {
        const attachmentsFolder = this.getAttachmentsFolder();
        const files = this.app.vault.getFiles();

        return files
            .filter(f =>
                f.extension === 'pdf' &&
                (attachmentsFolder === '' || f.path.startsWith(attachmentsFolder))
            )
            .sort((a, b) => b.stat.mtime - a.stat.mtime); // Most recent first
    }

    /**
     * Get all PDF files in the vault
     */
    getAllPdfs(): TFile[] {
        return this.app.vault.getFiles()
            .filter(f => f.extension === 'pdf')
            .sort((a, b) => b.stat.mtime - a.stat.mtime);
    }

    /**
     * Get most recently added PDF (for auto-detection)
     */
    getMostRecentPdf(sinceTimestamp: number): TFile | null {
        const pdfs = this.getPdfsInAttachments();
        const recent = pdfs.find(f => f.stat.mtime > sinceTimestamp);
        return recent || null;
    }

    /**
     * Get configured attachments folder path
     */
    private getAttachmentsFolder(): string {
        // Access Obsidian's internal config for attachments folder
        // This is a best-effort approach as the API isn't fully typed
        try {
            // @ts-ignore - accessing internal Obsidian config
            const config = this.app.vault.config;
            return config?.attachmentFolderPath || '';
        } catch {
            return '';
        }
    }

    /**
     * Convert ArrayBuffer to base64 string
     */
    private arrayBufferToBase64(buffer: ArrayBuffer): string {
        const bytes = new Uint8Array(buffer);
        let binary = '';
        for (let i = 0; i < bytes.byteLength; i++) {
            binary += String.fromCharCode(bytes[i]);
        }
        return btoa(binary);
    }

    private normalizeExternalPath(filePath: string): string {
        const pathMod = getPath();
        if (!pathMod) {
            return filePath;
        }
        if (filePath.startsWith('file://')) {
            try {
                const url = new URL(filePath);
                let pathname = decodeURIComponent(url.pathname);
                if (url.host) {
                    // A network share: file://server/share/x.pdf
                    pathname = `//${url.host}${pathname}`;
                } else if (process.platform === 'win32' && pathname.startsWith('/')) {
                    pathname = pathname.slice(1);
                }
                return pathMod.normalize(pathname);
            } catch {
                return filePath;
            }
        }
        return pathMod.normalize(filePath);
    }

    /**
     * Download PDF from URL and save to vault
     */
    async downloadPdfToVault(url: string, fileName: string): Promise<TFile | null> {
        try {
            const response = await requestUrl({
                url,
                method: 'GET',
            });

            if (response.arrayBuffer) {
                const attachmentsFolder = this.getAttachmentsFolder();
                const filePath = attachmentsFolder
                    ? `${attachmentsFolder}/${fileName}`
                    : fileName;

                // Ensure the folder exists
                if (attachmentsFolder) {
                    const folderExists = this.app.vault.getAbstractFileByPath(attachmentsFolder);
                    if (!folderExists) {
                        await this.app.vault.createFolder(attachmentsFolder);
                    }
                }

                // Create the file
                const file = await this.app.vault.createBinary(filePath, response.arrayBuffer);
                return file;
            }
        } catch (error) {
            logger.error('Core', 'Failed to download PDF:', error);
        }
        return null;
    }
}

/**
 * Check if a service supports PDF summarization
 */
export function serviceCanSummarizePdf(serviceType: string): boolean {
    const pdfCapableServices = ['claude', 'gemini'];
    return pdfCapableServices.includes(serviceType.toLowerCase());
}

/** True when a provider rejected a PDF for its page limit or for the inline PDF payload itself (callers fall back to text extraction). */
export function isPdfPageLimitError(error?: string): boolean {
    if (!error) return false;
    const normalized = error.toLowerCase();
    return normalized.includes('maximum of 100 pdf pages') ||
        normalized.includes('messages.0.content.0.pdf.source.base64.data');
}
