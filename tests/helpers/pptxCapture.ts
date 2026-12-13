export interface Call { method: string; args: unknown[] }

export class CapSlide {
    calls: Call[] = [];
    background: { color: string } | undefined;
    addText(...a: unknown[]) { this.calls.push({ method: 'addText', args: a }); }
    addShape(...a: unknown[]) { this.calls.push({ method: 'addShape', args: a }); }
    addTable(...a: unknown[]) { this.calls.push({ method: 'addTable', args: a }); }
    addChart(...a: unknown[]) { this.calls.push({ method: 'addChart', args: a }); }
    addImage(...a: unknown[]) { this.calls.push({ method: 'addImage', args: a }); }
    addNotes() { /* not asserted */ }
}

export class CapPptx {
    layout = '';
    slides: CapSlide[] = [];
    addSlide() { const s = new CapSlide(); this.slides.push(s); return s; }
    async write() { return new ArrayBuffer(16); }
}
