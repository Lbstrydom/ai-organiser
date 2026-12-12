/**
 * Put HTML and plain text on the clipboard together, so a paste into Teams or Outlook keeps the grouping and a paste into a text field
 * gets the plain list. Falls back to plain text where rich items are unavailable. Returns what was written.
 */
export async function writeRichClipboard(content: { html: string; plain: string }): Promise<'rich' | 'plain' | 'failed'> {
    try {
        if (typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard.write === 'function') {
            await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([content.html], { type: 'text/html' }), 'text/plain': new Blob([content.plain], { type: 'text/plain' }) })]);
            return 'rich';
        }
    } catch {
        // fall through to plain text
    }
    try {
        await navigator.clipboard.writeText(content.plain);
        return 'plain';
    } catch {
        return 'failed';
    }
}
