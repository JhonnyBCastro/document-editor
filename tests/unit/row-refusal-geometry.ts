import type { Editor } from '@tiptap/core';
import { expect, vi } from 'vitest';
import type { LayoutSnapshot } from '../../src/index';

type RowGeometry = {
    top: number;
    bottom: number;
    left?: number;
};

// These fixtures represent each cell of the oversized row as a single
// paragraph block. Match the bounds already represented by coordsAtPos.
export function mockOversizedRowBlocks(
    editor: Editor,
    rowPos: number,
    { top, bottom, left = 96 }: RowGeometry,
    getDisplacement: (pos: number) => number,
): void {
    const row = editor.state.doc.nodeAt(rowPos);
    if (row?.type.name !== 'tableRow') throw new Error(`Expected a table row at ${rowPos}`);

    const cellWidth = 624 / row.childCount;
    let cellPos = rowPos + 1;
    row.forEach((cell, _offset, index) => {
        if (cell.childCount !== 1 || cell.firstChild?.type.name !== 'paragraph') {
            throw new Error(`Expected one paragraph in cell ${index} of row ${rowPos}`);
        }
        const pos = cellPos;
        const cellDom = editor.view.nodeDOM(pos);
        const paragraphDom = editor.view.nodeDOM(pos + 1);
        if (!(cellDom instanceof HTMLElement) || !(paragraphDom instanceof HTMLElement)) {
            throw new Error(`Missing cell or paragraph DOM at ${pos}`);
        }
        const cellLeft = left + index * cellWidth;
        const rect = () => new DOMRect(cellLeft, top + getDisplacement(pos), cellWidth, bottom - top);
        vi.spyOn(cellDom, 'getBoundingClientRect').mockImplementation(rect);
        vi.spyOn(paragraphDom, 'getBoundingClientRect').mockImplementation(rect);
        cellPos += cell.nodeSize;
    });
}

export function expectOversizedUnitRefusals(snapshot: LayoutSnapshot, count = 1): void {
    const refusals = snapshot.diagnostics.filter(d => d.code === 'TABLE_INTRAROW_UNSUPPORTED');
    expect(refusals).toHaveLength(count);
    for (const refusal of refusals) {
        expect(refusal.message).toMatch(/Unidade inicial indivisível da célula c=0 excede a altura útil/);
    }
}
