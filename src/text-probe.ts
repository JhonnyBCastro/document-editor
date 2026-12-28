import type { EditorView } from '@tiptap/pm/view';

/**
 * One synchronous scan only. Reuse a DOM address, never a measured rect.
 * Interior positions of a rendered Text advance in UTF-16 units, as in PM.
 * At boundaries, in bidi text or on ambiguous geometry, defer to the view.
 */
export function createTextProbe(view: EditorView) {
    // Composition may temporarily detach the DOM text from the model.
    if (view.composing) return (pos: number) => view.coordsAtPos(pos);

    let text: Text | undefined;
    let start = 0;
    let value = '';
    let range: Range | undefined;
    let eligible = false;

    function interior(pos: number) {
        if (!text || pos <= start || pos >= start + value.length ||
            text.data !== value || !text.isConnected) {
            text = undefined;
            const { node, offset } = view.domAtPos(pos, 1);
            if (node.nodeType !== 3 || offset <= 0 || offset >= (node as Text).length || !node.isConnected) return;
            text = node as Text;
            start = pos - offset;
            value = text.data;
            // Restrict the direct path to simple Latin text. In particular PM
            // can prefer collapsed ranges for bidi text on WebKit and Gecko.
            eligible = !/[^\u0020-\u024f]/.test(value);
        }
        if (!eligible) return;
        const offset = pos - start;
        range ??= text.ownerDocument.createRange();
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
        try {
            const hit = interior(pos);
            if (hit) return hit;
        } catch {
            text = undefined;
        }
        return view.coordsAtPos(pos);
    };
}
