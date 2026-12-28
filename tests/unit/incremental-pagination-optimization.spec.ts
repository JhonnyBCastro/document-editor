import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { PlanningContext } from '../../src/planning-context';
import { PaginationExtension } from '../../src/extension';
import { PaginationController } from '../../src/controller';
import { createDocumentPresentation } from '../../src/presentation';
import type { BreakDecision, LayoutSnapshot } from '../../src/types';

function makeBreak(pos: number, disp: number, reasons: string[] = ['natural_overflow']): BreakDecision {
    return {
        status: 'accepted',
        origin: 'automatic',
        pos,
        effectiveDisplacement: disp,
        reasons,
        renderer: 'linear-widget',
    };
}

describe('Otimização proporcional — PlanningContext prefix-sums, seed/suffix e invalidação documental', () => {
    it('PlanningContext: consulta O(log B)/monotônica de deslocamento instalado equivale à soma linear e preserva overflow NaN', () => {
        const installed = [
            { from: 100, spec: { effectiveDisplacement: 220 } },
            { from: 250, spec: { effectiveDisplacement: 245.5 } },
            { from: 500, spec: { effectiveDisplacement: 265 } },
            { from: 900, spec: { effectiveDisplacement: 277 } },
        ];
        const ctx = new PlanningContext({
            installedStructural: installed,
            docSize: 1200,
            startY: 96,
            usableHeight: 864,
            totalGapSize: 220,
            initialTargetNeutralY: 960,
        });

        const linear = (atPos: number) => {
            let sum = 0;
            for (const d of installed) {
                if (d.from >= atPos) break;
                sum += d.spec.effectiveDisplacement;
            }
            return sum;
        };

        // Ordem crescente (exercita caminho rápido monotônico)
        for (const p of [0, 50, 100, 101, 249, 250, 251, 500, 501, 899, 900, 901, 1200]) {
            expect(ctx.getInstalledDisplacementBefore(p)).toBe(linear(p));
        }
        // Ordem decrescente / aleatória (exercita busca binária)
        for (const p of [1100, 250, 900, 101, 0, 501, 100, 899]) {
            expect(ctx.getInstalledDisplacementBefore(p)).toBe(linear(p));
        }

        // Semântica exata de overflow numérico (NaN somente após o item que estoura)
        const overflowInstalled = [
            { from: 100, spec: { effectiveDisplacement: 200 } },
            { from: 300, spec: { effectiveDisplacement: Number.MAX_VALUE } },
            { from: 500, spec: { effectiveDisplacement: Number.MAX_VALUE } },
        ];
        const ctxOverflow = new PlanningContext({
            installedStructural: overflowInstalled,
            docSize: 1000,
            startY: 0,
            usableHeight: 800,
            totalGapSize: 200,
            initialTargetNeutralY: 800,
        });
        expect(ctxOverflow.getInstalledDisplacementBefore(101)).toBe(200);
        expect(Number.isFinite(ctxOverflow.getInstalledDisplacementBefore(500))).toBe(true);
        expect(Number.isNaN(ctxOverflow.getInstalledDisplacementBefore(501))).toBe(true);
    });

    it('PlanningContext: seedPrefixBreaks, incorporateBreak, revertScope e appendSuffixBreaks mantêm getPlannedDisplacementBefore coerente', () => {
        const ctx = new PlanningContext({
            installedStructural: [],
            docSize: 5000,
            startY: 96,
            usableHeight: 864,
            totalGapSize: 220,
            initialTargetNeutralY: 960,
        });

        ctx.seedPrefixBreaks([makeBreak(500, 230), makeBreak(1000, 250)], 2688);
        expect(ctx.breaks.length).toBe(2);
        expect(ctx.targetNeutralY).toBe(2688);
        expect(ctx.getPlannedDisplacementBefore(500, false)).toBe(0);
        expect(ctx.getPlannedDisplacementBefore(500, true)).toBe(230);
        expect(ctx.getPlannedDisplacementBefore(1000, false)).toBe(230);
        expect(ctx.getPlannedDisplacementBefore(1001, false)).toBe(480);

        // Incorporar uma quebra de célula e reverter via revertScope
        const fp = ctx.captureFingerprint(1500);
        const res = ctx.incorporateBreak({
            decision: makeBreak(1500, 0, ['table_cell_intrapar_split']),
            breakNeutralY: 2600,
            fingerprint: fp,
            scopePos: 1500,
            intracellSplit: { tablePos: 1400, tableEnd: 1600 },
        });
        expect(res.applied).toBe(true);
        expect(ctx.getPlannedDisplacementBefore(1501, false)).toBe(480 + (res.applied ? res.effectiveDisplacement : 0));

        const rev = ctx.revertScope({ kind: 'cell_intrapar', tablePos: 1400, tableEnd: 1600 });
        expect(rev.revertedBreaksCount).toBe(1);
        expect(ctx.breaks.length).toBe(2);
        expect(ctx.getPlannedDisplacementBefore(2000, false)).toBe(480);

        // Anexar sufixo (Tail Convergence)
        ctx.appendSuffixBreaks([makeBreak(2000, 240), makeBreak(3000, 260)], 4400);
        expect(ctx.breaks.length).toBe(4);
        expect(ctx.targetNeutralY).toBe(4400);
        expect(ctx.getPlannedDisplacementBefore(2000, false)).toBe(480);
        expect(ctx.getPlannedDisplacementBefore(2000, true)).toBe(720);
        expect(ctx.getPlannedDisplacementBefore(3001, false)).toBe(980);
    });

    describe('Invalidação documental e rastreamento de dirtyStartPos / dirtyEndPos', () => {
        let container: HTMLElement;
        let editor: Editor | null = null;

        beforeEach(() => {
            container = document.createElement('div');
            document.body.appendChild(container);
        });

        afterEach(() => {
            editor?.destroy();
            editor = null;
            container.remove();
        });

        it('propaga posição dirty mínima em inserção tardia, addMark, setNodeMarkup e limpa em paginationSettingsChanged', () => {
            editor = new Editor({
                element: container,
                extensions: [
                    StarterKit,
                    PaginationExtension.configure({ visualMode: 'composed' }),
                ],
                content: '<h1>Titulo</h1><p>Primeiro paragrafo.</p><p>Segundo paragrafo mais longo para testar dirtyPos.</p>',
            });

            const controller = (editor.storage as any).pagination.controller as PaginationController;
            // Injetar estado sintético de prefixCache para observar exclusivamente a atualização de dirtyStartPos/dirtyEndPos
            (controller as any).prefixCache = {
                lastDoc: editor.state.doc,
                docSize: editor.state.doc.content.size,
                blockCount: editor.state.doc.childCount,
                layoutSignature: 'sig',
                editorWidth: 816,
                fontSignature: 'font',
                firstBlockTopRel: 0,
                firstBlockBottomRel: 24,
                lastBlockTopRel: 80,
                lastBlockBottomRel: 104,
                checkpoints: [],
                dirtyStartPos: Infinity,
                dirtyEndPos: -1,
            };

            const endPos = editor.state.doc.content.size - 1;
            editor.view.dispatch(editor.state.tr.insertText('X', endPos));
            expect((controller as any).prefixCache).not.toBeNull();
            expect((controller as any).prefixCache.dirtyStartPos).toBe(endPos);

            // addMark em posição mais baixa (no 2º bloco) reduz dirtyStartPos mesmo sem StepMap não-vazio
            const secondBlockStart = editor.state.doc.child(0).nodeSize + 1;
            editor.view.dispatch(editor.state.tr.addMark(secondBlockStart, secondBlockStart + 5, editor.schema.marks.bold.create()));
            expect((controller as any).prefixCache.dirtyStartPos).toBe(secondBlockStart);

            // setNodeMarkup no heading em pos=0 reduz dirtyStartPos para 0
            editor.view.dispatch(editor.state.tr.setNodeMarkup(0, undefined, { level: 2 }));
            expect((controller as any).prefixCache.dirtyStartPos).toBe(0);

            // paginationSettingsChanged limpa integralmente prefixCache
            editor.view.dispatch(editor.state.tr.setMeta('paginationSettingsChanged', true));
            expect((controller as any).prefixCache).toBeNull();
        });
    });

    it('DocumentPresentation: reentrância (destroy() dentro de renderHeader) interrompe callbacks restantes e não vaza disposers', () => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        let calls = 0;
        let disposed = 0;
        let pres: ReturnType<typeof createDocumentPresentation> | null = null;
        pres = createDocumentPresentation(host, {
            renderHeader: (ctx) => {
                calls++;
                if (ctx.pageIndex === 0) {
                    pres!.destroy();
                }
                return () => { disposed++; };
            },
        });
        const snap: LayoutSnapshot = {
            revision: 1,
            pages: [
                {
                    index: 1,
                    sheetRect: { top: 0, left: 0, width: 816, height: 1056 },
                    headerRect: { top: 0, left: 96, width: 624, height: 96 },
                    footerRect: { top: 960, left: 96, width: 624, height: 96 },
                },
                {
                    index: 2,
                    sheetRect: { top: 1076, left: 0, width: 816, height: 1056 },
                    headerRect: { top: 1076, left: 96, width: 624, height: 96 },
                    footerRect: { top: 2036, left: 96, width: 624, height: 96 },
                },
            ],
            breaks: [],
            diagnostics: [],
        };
        pres.render(snap);
        expect(calls).toBe(1);
        expect(disposed).toBe(1);
        host.remove();
    });
});

