import { afterEach, describe, expect, it, vi } from 'vitest';
import { Editor, Extension, Node } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import type { Decoration } from '@tiptap/pm/view';
import { PaginationExtension } from '../../src/extension';
import type { BreakDecision, LayoutConfig } from '../../src/types';

const TableRolesExtension = Extension.create({
    name: 'tableRoles',
    extendNodeSchema(extension) {
        if (extension.name === 'table') return { tableRole: 'table' };
        if (extension.name === 'tableRow') return { tableRole: 'row' };
        if (extension.name === 'tableCell') return { tableRole: 'cell' };
        if (extension.name === 'tableHeader') return { tableRole: 'header_cell' };
        return {};
    },
});

const Table = Node.create({
    name: 'table',
    group: 'block',
    content: 'tableRow+',
    parseHTML() { return [{ tag: 'table' }]; },
    renderHTML() { return ['table', ['tbody', 0]]; },
});

const TableRow = Node.create({
    name: 'tableRow',
    content: '(tableCell | tableHeader)+',
    parseHTML() { return [{ tag: 'tr' }]; },
    renderHTML() { return ['tr', 0]; },
});

const TableCell = Node.create({
    name: 'tableCell',
    content: 'block+',
    addAttributes() { return { colspan: { default: 1 }, rowspan: { default: 1 } }; },
    parseHTML() { return [{ tag: 'td' }]; },
    renderHTML() { return ['td', 0]; },
});

const TableHeader = Node.create({
    name: 'tableHeader',
    content: 'block+',
    addAttributes() { return { colspan: { default: 1 }, rowspan: { default: 1 } }; },
    parseHTML() { return [{ tag: 'th' }]; },
    renderHTML() { return ['th', 0]; },
});

const layout: LayoutConfig = {
    page: { width: 794, height: 1123, marginTop: 96, marginRight: 96, marginBottom: 96, marginLeft: 96, pageGap: 28 },
    policies: { keepWithNext: true, widowOrphan: true, minLinesBeforeBreak: 2, minLinesAfterBreak: 2, keepWithNextMinLines: 2 },
    runningContent: {
        header: { enabled: false, text: '', align: 'center' },
        footer: { enabled: false, text: '', align: 'center' },
        differentFirstPage: false,
    },
};

const editors: Editor[] = [];

function createTestEditor(content: Record<string, unknown>): Editor {
    const mount = document.createElement('div');
    document.body.appendChild(mount);
    const ed = new Editor({
        element: mount,
        extensions: [
            StarterKit,
            TableRolesExtension,
            Table,
            TableRow,
            TableHeader,
            TableCell,
            PaginationExtension.configure({ layout }),
        ],
        content,
    });
    editors.push(ed);
    return ed;
}

function getController(editor: Editor): any {
    const storage = (editor.storage as any).pagination;
    return storage?.controller;
}

function widgetDOM(deco: Decoration): HTMLElement {
    return (deco as unknown as { type: { toDOM: HTMLElement } }).type.toDOM;
}

function findRowPositions(editor: Editor): number[] {
    const positions: number[] = [];
    editor.state.doc.descendants((node, pos) => {
        if (node.type.name === 'tableRow') {
            positions.push(pos);
        }
    });
    return positions;
}

function findCellPositionsInRow(editor: Editor, rowPos: number): number[] {
    const row = editor.state.doc.nodeAt(rowPos)!;
    const out: number[] = [];
    let cur = rowPos + 1;
    for (let i = 0; i < row.childCount; i++) {
        out.push(cur);
        cur += row.child(i).nodeSize;
    }
    return out;
}

afterEach(() => {
    for (const ed of editors.splice(0)) ed.destroy();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});

describe('Acabamento visual entre linhas transportadas (table-row-spacer)', () => {
    const sample3x2Doc = {
        type: 'doc',
        content: [
            {
                type: 'table',
                content: [
                    {
                        type: 'tableRow',
                        content: [
                            { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'H1' }] }] },
                            { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'H2' }] }] },
                        ],
                    },
                    {
                        type: 'tableRow',
                        content: [
                            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R1C1' }] }] },
                            { type: 'tableCell', content: [{ type: 'paragraph' }] },
                        ],
                    },
                    {
                        type: 'tableRow',
                        content: [
                            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R2C1' }] }] },
                            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R2C2' }] }] },
                        ],
                    },
                ],
            },
        ],
    };

    it('gera decorações não-estruturais delimitadas para células com borda sem alterar o JSON semântico', () => {
        const editor = createTestEditor(sample3x2Doc);
        const controller = getController(editor);
        const beforeJson = JSON.stringify(editor.getJSON());

        const rowPositions = findRowPositions(editor);
        const row1Pos = rowPositions[1];
        const cellPositions = findCellPositionsInRow(editor, row1Pos);

        for (const cp of cellPositions) {
            const cellDom = editor.view.nodeDOM(cp) as HTMLElement;
            cellDom.style.border = '1px solid rgb(148, 163, 184)';
        }

        const breaks: BreakDecision[] = [
            {
                pos: row1Pos,
                origin: 'automatic',
                renderer: 'table-row-spacer',
                effectiveDisplacement: 220,
                reasons: ['natural_table_row'],
                status: 'accepted',
            },
        ];

        const { decorations, signature } = controller.buildTransportedRowVisualDecorations(breaks, new Set<number>());
        // 2 cells × (1 node deco + 1 overlay widget deco)
        expect(decorations).toHaveLength(4);
        expect(signature).toContain(`tr@${row1Pos}`);

        const nodeDecos = decorations.filter((d: any) => d.from !== d.to);
        const widgetDecos = decorations.filter((d: any) => d.from === d.to);
        expect(nodeDecos).toHaveLength(2);
        expect(widgetDecos).toHaveLength(2);

        for (const nd of nodeDecos) {
            expect((nd as any).spec.structural).toBe(false);
            expect((nd as any).type.attrs.class).toBe('document-transported-row-cell');
        }

        for (const wd of widgetDecos) {
            expect((wd as any).spec.structural).toBe(false);
            expect((wd as any).spec.ignoreSelection).toBe(true);
            const root = widgetDOM(wd);
            expect(root.className).toBe('document-transported-row-overlay');
            expect(root.style.pointerEvents).toBe('none');
            expect(root.style.userSelect).toBe('none');
            const frame = root.firstElementChild as HTMLElement;
            expect(frame.className).toBe('document-transported-row-frame');
            expect(frame.style.top).toBe('219px'); // 220 - 1px borderTopWidth
            expect(frame.style.bottom).toBe('-1px');
            expect(frame.style.left).toBe('-1px');
            expect(frame.style.right).toBe('-1px');
            expect(frame.style.borderTopStyle).toBe('solid');
            expect(frame.style.borderTopColor).toBe('rgb(148, 163, 184)');
        }

        // Cache de bordas originais preservado mesmo quando a classe transparente está ativa
        const firstCellDom = editor.view.nodeDOM(cellPositions[0]) as HTMLElement;
        firstCellDom.classList.add('document-transported-row-cell');
        firstCellDom.style.borderColor = 'transparent';
        const secondPass = controller.buildTransportedRowVisualDecorations(breaks, new Set<number>());
        expect(secondPass.decorations).toHaveLength(4);
        const secondFrame = widgetDOM(secondPass.decorations[1]).firstElementChild as HTMLElement;
        expect(secondFrame.style.borderTopColor).toBe('rgb(148, 163, 184)');

        expect(JSON.stringify(editor.getJSON())).toBe(beforeJson);
    });

    it('preserva tabelas sem bordas sem emitir classes ou overlays', () => {
        const editor = createTestEditor(sample3x2Doc);
        const controller = getController(editor);
        const row1Pos = findRowPositions(editor)[1];
        const cellPositions = findCellPositionsInRow(editor, row1Pos);

        for (const cp of cellPositions) {
            const cellDom = editor.view.nodeDOM(cp) as HTMLElement;
            cellDom.style.border = 'none';
        }

        const breaks: BreakDecision[] = [
            {
                pos: row1Pos,
                origin: 'automatic',
                renderer: 'table-row-spacer',
                effectiveDisplacement: 220,
                reasons: ['natural_table_row'],
                status: 'accepted',
            },
        ];

        const { decorations, signature } = controller.buildTransportedRowVisualDecorations(breaks, new Set<number>());
        expect(decorations).toHaveLength(0);
        expect(signature).toBe('');
    });

    it('coexiste com fragmentação intralinha ignorando células já decoradas pela fragmentação', () => {
        const editor = createTestEditor(sample3x2Doc);
        const controller = getController(editor);
        const rowPositions = findRowPositions(editor);
        const row1Pos = rowPositions[1];
        const row2Pos = rowPositions[2];
        const row1Cells = findCellPositionsInRow(editor, row1Pos);
        const row2Cells = findCellPositionsInRow(editor, row2Pos);

        for (const cp of [...row1Cells, ...row2Cells]) {
            const cellDom = editor.view.nodeDOM(cp) as HTMLElement;
            cellDom.style.border = '1px solid rgb(100, 116, 139)';
        }

        // Simula linha 1 já decorada por fragmentação intralinha e linha 2 transportada inteira
        const excluded = new Set<number>(row1Cells);
        const breaks: BreakDecision[] = [
            {
                pos: row1Pos,
                origin: 'automatic',
                renderer: 'table-row-spacer',
                effectiveDisplacement: 220,
                reasons: ['natural_table_row'],
                status: 'accepted',
            },
            {
                pos: row2Pos,
                origin: 'automatic',
                renderer: 'table-row-spacer',
                effectiveDisplacement: 340,
                reasons: ['natural_table_row'],
                status: 'accepted',
            },
        ];

        const { decorations, signature } = controller.buildTransportedRowVisualDecorations(breaks, excluded);
        // Apenas as 2 células da linha 2 recebem acabamento de linha transportada
        expect(decorations).toHaveLength(4);
        expect(signature).not.toContain(`tr@${row1Pos}`);
        expect(signature).toContain(`tr@${row2Pos}`);
    });

    it('acompanha reposicionamento do deslocamento e retira o acabamento quando a quebra desaparece', () => {
        const editor = createTestEditor(sample3x2Doc);
        const controller = getController(editor);
        const row1Pos = findRowPositions(editor)[1];
        const row1Cells = findCellPositionsInRow(editor, row1Pos);

        for (const cp of row1Cells) {
            const cellDom = editor.view.nodeDOM(cp) as HTMLElement;
            cellDom.style.border = '1px solid rgb(148, 163, 184)';
        }

        const passA = controller.buildTransportedRowVisualDecorations(
            [
                {
                    pos: row1Pos,
                    origin: 'automatic',
                    renderer: 'table-row-spacer',
                    effectiveDisplacement: 220,
                    reasons: ['natural_table_row'],
                    status: 'accepted',
                },
            ],
            new Set<number>()
        );
        const passB = controller.buildTransportedRowVisualDecorations(
            [
                {
                    pos: row1Pos,
                    origin: 'automatic',
                    renderer: 'table-row-spacer',
                    effectiveDisplacement: 410.5,
                    reasons: ['natural_table_row'],
                    status: 'accepted',
                },
            ],
            new Set<number>()
        );
        const passRemoved = controller.buildTransportedRowVisualDecorations([], new Set<number>());

        expect(passA.signature).not.toBe(passB.signature);
        expect((widgetDOM(passA.decorations[1]).firstElementChild as HTMLElement).style.top).toBe('219px');
        expect((widgetDOM(passB.decorations[1]).firstElementChild as HTMLElement).style.top).toBe('409.5px');
        expect(passRemoved.decorations).toHaveLength(0);
        expect(passRemoved.signature).toBe('');
    });
});

