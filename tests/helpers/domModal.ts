/** `obsidian` with a Modal that draws into the page. For `vi.mock('obsidian', async (orig) => (await import('./helpers/domModal')).withDomModal(orig))`. */
export async function withDomModal(orig: () => Promise<unknown>): Promise<object> {
    const real = await orig() as object;
    class DomModal {
        contentEl = document.createElement('div');
        modalEl = document.createElement('div');
        constructor(public app: unknown) {}
        setTitle(t: string): void { this.modalEl.setAttribute('data-title', t); }
        onOpen(): void { /* the window's own */ }
        onClose(): void { /* the window's own */ }
        open(): void { document.body.append(this.modalEl); this.modalEl.append(this.contentEl); this.onOpen(); }
        close(): void { if (!this.modalEl.isConnected) return; this.modalEl.remove(); this.onClose(); }
    }
    return { ...real, Modal: DomModal };
}
