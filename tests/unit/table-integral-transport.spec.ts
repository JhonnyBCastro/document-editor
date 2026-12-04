import { afterEach, describe, expect, it, vi } from 'vitest';
import { Editor, Extension, Node } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TableMap } from '@tiptap/pm/tables';
import { PaginationExtension } from '../../src/extension';
import type { BreakCandidate, LayoutConfig } from '../../src/types';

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
    page: { width: 816, height: 1056, marginTop: 96, marginRight: 96, marginBottom: 96, marginLeft: 96, pageGap: 28 },
    policies: { keepWithNext: true, widowOrphan: true, minLinesBeforeBreak: 2, minLinesAfterBreak: 2, keepWithNextMinLines: 2 },
    runningContent: {
        header: { enabled: false, text: '', align: 'center' },
        footer: { enabled: false, text: '', align: 'center' },
        differentFirstPage: false,
    },
};

const editors: Editor[] = [];

afterEach(() => {
    for (const ed of editors.splice(0)) ed.destroy();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});

function createHarness() {
    const el = document.createElement('div');
    document.body.appendChild(el);
    const editor = new Editor({
        element: el,
        extensions: [StarterKit, TableRolesExtension, Table, TableRow, TableHeader, TableCell, PaginationExtension.configure({ layout })],
        content: '<p>Init</p>',
    });
    editors.push(editor);
    const controller = editor.storage.pagination.controller as unknown as {
        isEligibleFlatSingleCellTable: (c: BreakCandidate) => boolean;
        isEligibleFlatSingleRowMultiCellTable: (c: BreakCandidate) => boolean;
        resolveIntegralTableTransport: (
            c: BreakCandidate,
            targetNeutralY: number,
            currentLastBreakPos: number,
            usableHeight: number,
            getCumulativeDisplacement: (p: number) => number
        ) => { status: 'accepted'; decision: { pos: number; reasons: string[]; renderer: string } } | { status: 'none' };
    };
    return { editor, controller };
}

function candidateForTable(editor: Editor, tableIdx = 0): BreakCandidate {
    let pos = 0;
    let foundIdx = 0;
    for (let i = 0; i < editor.state.doc.childCount; i++) {
        const ch = editor.state.doc.child(i);
        if (ch.type.name === 'table') {
            if (foundIdx === tableIdx) {
                return {
                    kind: 'table',
                    exactPos: pos + 3,
                    naturalPos: pos + 3,
                    targetNeutralY: 1056 - 96,
                    tableNode: ch,
                    tablePos: pos,
                    map: TableMap.get(ch),
                };
            }
            foundIdx++;
        }
        pos += ch.nodeSize;
    }
    throw new Error(`Table ${tableIdx} not found`);
}

describe('Transporte integral delimitado de tabelas (1×N, N >= 2)', () => {
    it('aceita tabela plana 1×2/1×3 com parágrafos e recusa 1×1, 2×2, spans, headers, listas e aninhamento', () => {
        const { editor, controller } = createHarness();

        // Elegível: 1x2 com parágrafos (incluindo célula vazia e texto com bold)
        editor.commands.setContent({
            type: 'doc',
            content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'Pre' }] },
                {
                    type: 'table',
                    content: [{
                        type: 'tableRow',
                        content: [
                            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'A', marks: [{ type: 'bold' }] }] }] },
                            { type: 'tableCell', content: [{ type: 'paragraph', content: [] }] },
                        ],
                    }],
                },
            ],
        });
        const cand1x2 = candidateForTable(editor, 0);
        expect(controller.isEligibleFlatSingleRowMultiCellTable(cand1x2)).toBe(true);
        expect(controller.isEligibleFlatSingleCellTable(cand1x2)).toBe(false);

        // Elegível: 1x3
        editor.commands.setContent({
            type: 'doc',
            content: [{
                type: 'table',
                content: [{
                    type: 'tableRow',
                    content: [
                        { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'C1' }] }] },
                        { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'C2' }] }] },
                        { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'C3' }] }] },
                    ],
                }],
            }],
        });
        expect(controller.isEligibleFlatSingleRowMultiCellTable(candidateForTable(editor, 0))).toBe(true);

        // Recusa 1x1 (reservada à fragmentação 1x1)
        editor.commands.setContent({
            type: 'doc',
            content: [{
                type: 'table',
                content: [{
                    type: 'tableRow',
                    content: [{ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '1x1' }] }] }],
                }],
            }],
        });
        const cand1x1 = candidateForTable(editor, 0);
        expect(controller.isEligibleFlatSingleRowMultiCellTable(cand1x1)).toBe(false);
        expect(controller.isEligibleFlatSingleCellTable(cand1x1)).toBe(true);

        // Recusa 2x2 (multilinhar)
        editor.commands.setContent({
            type: 'doc',
            content: [{
                type: 'table',
                content: [
                    { type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph' }] }, { type: 'tableCell', content: [{ type: 'paragraph' }] }] },
                    { type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph' }] }, { type: 'tableCell', content: [{ type: 'paragraph' }] }] },
                ],
            }],
        });
        expect(controller.isEligibleFlatSingleRowMultiCellTable(candidateForTable(editor, 0))).toBe(false);

        // Recusa tableHeader e spans != 1
        editor.commands.setContent({
            type: 'doc',
            content: [{
                type: 'table',
                content: [{
                    type: 'tableRow',
                    content: [
                        { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'H' }] }] },
                        { type: 'tableCell', content: [{ type: 'paragraph' }] },
                    ],
                }],
            }],
        });
        expect(controller.isEligibleFlatSingleRowMultiCellTable(candidateForTable(editor, 0))).toBe(false);

        editor.commands.setContent({
            type: 'doc',
            content: [{
                type: 'table',
                content: [{
                    type: 'tableRow',
                    content: [
                        { type: 'tableCell', attrs: { colspan: 2, rowspan: 1 }, content: [{ type: 'paragraph' }] },
                        { type: 'tableCell', content: [{ type: 'paragraph' }] },
                    ],
                }],
            }],
        });
        expect(controller.isEligibleFlatSingleRowMultiCellTable(candidateForTable(editor, 0))).toBe(false);

        // Recusa bulletList interna e tabela aninhada
        editor.commands.setContent({
            type: 'doc',
            content: [{
                type: 'table',
                content: [{
                    type: 'tableRow',
                    content: [
                        { type: 'tableCell', content: [{ type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph' }] }] }] },
                        { type: 'tableCell', content: [{ type: 'paragraph' }] },
                    ],
                }],
            }],
        });
        expect(controller.isEligibleFlatSingleRowMultiCellTable(candidateForTable(editor, 0))).toBe(false);

        editor.commands.setContent({
            type: 'doc',
            content: [{
                type: 'table',
                content: [{
                    type: 'tableRow',
                    content: [
                        {
                            type: 'tableCell',
                            content: [{
                                type: 'table',
                                content: [{
                                    type: 'tableRow',
                                    content: [
                                        { type: 'tableCell', content: [{ type: 'paragraph' }] },
                                        { type: 'tableCell', content: [{ type: 'paragraph' }] },
                                    ],
                                }],
                            }],
                        },
                        { type: 'tableCell', content: [{ type: 'paragraph' }] },
                    ],
                }],
            }],
        });
        const outerTable = editor.state.doc.firstChild!;
        const innerTablePos = 4;
        const innerTableNode = outerTable.firstChild!.firstChild!.firstChild!;
        expect(controller.isEligibleFlatSingleRowMultiCellTable({
            kind: 'table',
            exactPos: innerTablePos + 3,
            naturalPos: innerTablePos + 3,
            targetNeutralY: 960,
            tablePos: innerTablePos,
            tableNode: innerTableNode,
            map: TableMap.get(innerTableNode),
        })).toBe(false);
    });

    it('impõe R < H <= U, recusa topo útil e medidas degeneradas {0,0,0,0}, e aceita transporte válido', () => {
        const { editor, controller } = createHarness();
        editor.commands.setContent({
            type: 'doc',
            content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'Pre' }] },
                {
                    type: 'table',
                    content: [{
                        type: 'tableRow',
                        content: [
                            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'A' }] }] },
                            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'B' }] }] },
                        ],
                    }],
                },
            ],
        });

        const cand = candidateForTable(editor, 0);
        const tblEl = editor.view.nodeDOM(cand.tablePos!) as HTMLElement;
        const usableH = 864;
        const targetNeutralY = 1077; // pageTopNeutral = 213

        // Caso válido: tableTop = 879.61 (R = 197.39), H = 453.36 <= U = 864
        vi.spyOn(tblEl, 'getBoundingClientRect').mockReturnValue({
            top: 879.61, bottom: 1332.97, height: 453.36, left: 0, right: 624, width: 624, x: 0, y: 879.61, toJSON: () => ({}),
        });
        const ok = controller.resolveIntegralTableTransport(cand, targetNeutralY, 0, usableH, () => 0);
        expect(ok.status).toBe('accepted');
        if (ok.status === 'accepted') {
            expect(ok.decision.pos).toBe(cand.tablePos);
            expect(ok.decision.reasons).toEqual(['table_integral_transport']);
        }

        // Já no topo útil (tableTop = 213.5 <= 214) -> recusado sem loop
        vi.spyOn(tblEl, 'getBoundingClientRect').mockReturnValue({
            top: 213.5, bottom: 666.86, height: 453.36, left: 0, right: 624, width: 624, x: 0, y: 213.5, toJSON: () => ({}),
        });
        expect(controller.resolveIntegralTableTransport(cand, targetNeutralY, 0, usableH, () => 0).status).toBe('none');

        // H <= R (cabe no residual) -> recusado
        vi.spyOn(tblEl, 'getBoundingClientRect').mockReturnValue({
            top: 800, bottom: 1000, height: 200, left: 0, right: 624, width: 624, x: 0, y: 800, toJSON: () => ({}),
        });
        expect(controller.resolveIntegralTableTransport(cand, targetNeutralY, 0, usableH, () => 0).status).toBe('none');

        // H > U (maior que a área útil) -> recusado com segurança
        vi.spyOn(tblEl, 'getBoundingClientRect').mockReturnValue({
            top: 879.61, bottom: 1800, height: 920.39, left: 0, right: 624, width: 624, x: 0, y: 879.61, toJSON: () => ({}),
        });
        expect(controller.resolveIntegralTableTransport(cand, targetNeutralY, 0, usableH, () => 0).status).toBe('none');

        // Medidas degeneradas {0,0,0,0} -> recusado sem transporte falso
        vi.spyOn(tblEl, 'getBoundingClientRect').mockReturnValue({
            top: 0, bottom: 0, height: 0, left: 0, right: 0, width: 0, x: 0, y: 0, toJSON: () => ({}),
        });
        expect(controller.resolveIntegralTableTransport(cand, targetNeutralY, 0, usableH, () => 0).status).toBe('none');
    });
});

