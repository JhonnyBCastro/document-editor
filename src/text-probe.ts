// Provenance: adapted from technical reference benchmark-ASTRA (src/text-probe.ts).
import type { EditorView } from '@tiptap/pm/view';

/**
 * Direct interior text-node coordinate probe for a single synchronous scan pass.
 * Reuses a cached DOM Text node and Range for interior UTF-16 offsets of simple Latin text,
 * falling back to `view.coordsAtPos()` at boundaries, non-Latin text, composition, or ambiguous rects.
 */
export function createTextProbe(view: EditorView) {
    if (view.composing) return (pos: number) => view.coordsAtPos(pos);

    let text: Text | undefined;
    let start = 0;
    let value = '';
    let range: Range | undefined;
    let eligible = false;
    let unavailable = false;

    function interior(pos: number) {
        if (
            !text ||
            pos <= start ||
            pos >= start + value.length ||
            text.data !== value ||
            !text.isConnected
        ) {
            text = undefined;
            const { node, offset } = view.domAtPos(pos, 1);
            if (node.nodeType !== 3 || offset <= 0 || offset >= (node as Text).length || !node.isConnected) {
                return;
            }
            text = node as Text;
            start = pos - offset;
            value = text.data;
            eligible = !/[^\u0020-\u024f]/.test(value);
        }
        if (!eligible) return;
        const offset = pos - start;
        if (!range) {
            range = text.ownerDocument.createRange();
            if (typeof range.getClientRects !== 'function') {
                unavailable = true;
                return;
            }
        }
        range.setEnd(text, offset + 1);
        range.setStart(text, offset);
        const rects = range.getClientRects();
        if (rects.length !== 1) return;
        const { top, bottom, left } = rects[0];
        if (bottom > top && Number.isFinite(top) && Number.isFinite(bottom) && Number.isFinite(left)) {
            return { top, bottom, left, right: left };
        }
    }

    return (pos: number) => {
        if (unavailable) return view.coordsAtPos(pos);
        try {
            const hit = interior(pos);
            if (hit) return hit;
        } catch {
            unavailable = true;
        }
        return view.coordsAtPos(pos);
    };
}

