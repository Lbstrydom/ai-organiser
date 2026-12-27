/** A canvas to draw a PDF page on, out of sight. */
export function pdfCanvas(width: number, height: number): { canvas: unknown; context: unknown } | null {
    const canvas = createEl('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    return context ? { canvas, context } : null;
}
