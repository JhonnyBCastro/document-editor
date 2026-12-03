import { afterEach, describe, expect, it, vi } from 'vitest';
import { Editor, Extension, Mark, Node } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import type { Decoration } from '@tiptap/pm/view';
import { createDecorationFromDecision } from '../../src/decorations';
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

const UnderlineMark = Mark.create({
    name: 'underline',
    parseHTML() { return [{ tag: 'u' }]; },
    renderHTML() { return ['u', 0]; },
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

function widgetDOM(deco: Decoration): HTMLElement {
    return (deco as unknown as { type: { toDOM: HTMLElement } }).type.toDOM;
}

afterEach(() => {
    for (const ed of editors.splice(0)) ed.destroy();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});

describe('Fragmentação intracelular delimitada (célula plana 1×1)', () => {
    it('não expõe controles experimentais de fornecimento externo de fronteiras no controlador', () => {
        const el = document.createElement('div');
        document.body.appendChild(el);
        const editor = new Editor({
            element: el,
            extensions: [StarterKit, PaginationExtension.configure({ layout })],
            content: '<p>Contrato público sem controles experimentais</p>',
        });
        editors.push(editor);
        const controller = editor.storage.pagination.controller as unknown as Record<string, unknown>;
        expect(controller.setKnownIntraparSplits).toBeUndefined();
        expect('knownIntraparSplits' in controller).toBe(false);
    });

    it('preserva contrato composto B1 estrito na decoração table_cell_intrapar_split', () => {
        const gap = layout.page.marginBottom + layout.page.pageGap + layout.page.marginTop;
        const decision: BreakDecision = {
            status: 'accepted',
            origin: 'automatic',
            pos: 25,
            effectiveDisplacement: gap + 12,
            reasons: ['table_cell_intrapar_split'],
            renderer: 'linear-widget',
        };
        const decos = createDecorationFromDecision(decision, layout, gap, {}, 'composed');
        expect(decos).toHaveLength(1);
        const root = widgetDOM(decos[0]);
        expect(root.getAttribute('data-intrapar-spacer')).toBe('true');
        expect(root.children).toHaveLength(3);
        const [bottom, pageGap, top] = Array.from(root.children) as HTMLElement[];
        expect(bottom.style.height).toBe(`${layout.page.marginBottom + 12}px`);
        expect(bottom.style.borderBottom).toBe('1px solid transparent');
        expect(pageGap.style.height).toBe(`${layout.page.pageGap}px`);
        expect(top.style.height).toBe(`${layout.page.marginTop}px`);
        expect(top.style.borderTop).toBe('1px solid transparent');
        for (const node of [root, bottom, pageGap, top]) {
            expect(Array.from(node.style).filter(p => /^(background(?:-|$)|box-shadow$)/.test(p))).toEqual([]);
        }
    });

    it('guarda de elegibilidade aceita 1×1 com texto/strike/underline e recusa aninhamento, tableHeader, 1×2, listas e bold/code', () => {
        const el = document.createElement('div');
        document.body.appendChild(el);
        const editor = new Editor({
            element: el,
            extensions: [
                StarterKit,
                UnderlineMark,
                TableRolesExtension,
                Table,
                TableRow,
                TableHeader,
                TableCell,
                PaginationExtension.configure({ layout }),
            ],
            content: '<p>Init</p>',
        });
        editors.push(editor);
        const controller = editor.storage.pagination.controller as unknown as {
            isEligibleFlatSingleCellTable: (c: unknown) => boolean;
        };

        const checkDoc = (docJson: Record<string, unknown>) => {
            editor.commands.setContent(docJson);
            const tableNode = editor.state.doc.firstChild!;
            return controller.isEligibleFlatSingleCellTable({
                kind: 'table',
                tablePos: 0,
                tableNode,
                map: {
                    width: tableNode.firstChild!.childCount,
                    height: tableNode.childCount,
                },
            });
        };

        // Elegível: 1x1 com strike + underline + parágrafo vazio
        expect(checkDoc({
            type: 'doc',
            content: [{
                type: 'table',
                content: [{
                    type: 'tableRow',
                    content: [{
                        type: 'tableCell',
                        content: [
                            { type: 'paragraph', content: [{ type: 'text', text: 'A', marks: [{ type: 'strike' }, { type: 'underline' }] }] },
                            { type: 'paragraph', content: [] },
                        ],
                    }],
                }],
            }],
        })).toBe(true);

        // Recusado: bold / code
        expect(checkDoc({
            type: 'doc',
            content: [{
                type: 'table',
                content: [{
                    type: 'tableRow',
                    content: [{
                        type: 'tableCell',
                        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Bold', marks: [{ type: 'bold' }] }] }],
                    }],
                }],
            }],
        })).toBe(false);

        expect(checkDoc({
            type: 'doc',
            content: [{
                type: 'table',
                content: [{
                    type: 'tableRow',
                    content: [{
                        type: 'tableCell',
                        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Code', marks: [{ type: 'code' }] }] }],
                    }],
                }],
            }],
        })).toBe(false);

        // Recusado: lista dentro da célula
        expect(checkDoc({
            type: 'doc',
            content: [{
                type: 'table',
                content: [{
                    type: 'tableRow',
                    content: [{
                        type: 'tableCell',
                        content: [{ type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'item' }] }] }] }],
                    }],
                }],
            }],
        })).toBe(false);

        // Recusado: tableHeader
        expect(checkDoc({
            type: 'doc',
            content: [{
                type: 'table',
                content: [{
                    type: 'tableRow',
                    content: [{
                        type: 'tableHeader',
                        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Header' }] }],
                    }],
                }],
            }],
        })).toBe(false);

        // Recusado: 1x2 (múltiplas colunas)
        expect(checkDoc({
            type: 'doc',
            content: [{
                type: 'table',
                content: [{
                    type: 'tableRow',
                    content: [
                        { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'C1' }] }] },
                        { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'C2' }] }] },
                    ],
                }],
            }],
        })).toBe(false);

        // Recusado: tabela 1x1 aninhada em outra célula
        editor.commands.setContent({
            type: 'doc',
            content: [{
                type: 'table',
                content: [{
                    type: 'tableRow',
                    content: [{
                        type: 'tableCell',
                        content: [{
                            type: 'table',
                            content: [{
                                type: 'tableRow',
                                content: [{
                                    type: 'tableCell',
                                    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Interna 1x1' }] }],
                                }],
                            }],
                        }],
                    }],
                }],
            }],
        });
        let innerTablePos = -1;
        let innerTableNode: any = null;
        editor.state.doc.descendants((node, p) => {
            if (node.type.name === 'table' && p > 0 && innerTablePos === -1) {
                innerTablePos = p;
                innerTableNode = node;
            }
        });
        expect(innerTablePos).toBeGreaterThan(0);
        expect(controller.isEligibleFlatSingleCellTable({
            kind: 'table',
            tablePos: innerTablePos,
            tableNode: innerTableNode,
            map: { width: 1, height: 1 },
        })).toBe(false);
    });
});

