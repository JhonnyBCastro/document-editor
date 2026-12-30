import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Editor, Extension } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { Plugin, TextSelection } from '@tiptap/pm/state';
import { DecorationSet } from '@tiptap/pm/view';
import { PlanningContext } from '../../src/planning-context';
import { PaginationExtension, PaginationPluginKey } from '../../src/extension';
import { PaginationController } from '../../src/controller';
import { createTextProbe } from '../../src/text-probe';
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

describe('Candidata consolidada — trabalho proporcional, textProbe, cedência cooperativa e seleção', () => {
    it('PlanningContext: prefix-sums monotônicos/O(log B) e overflow NaN', () => {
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

        for (const p of [0, 50, 100, 101, 249, 250, 251, 500, 501, 899, 900, 901, 1200]) {
            expect(ctx.getInstalledDisplacementBefore(p)).toBe(linear(p));
        }
        for (const p of [1100, 250, 900, 101, 0, 501, 100, 899]) {
            expect(ctx.getInstalledDisplacementBefore(p)).toBe(linear(p));
        }

        const ctxOverflow = new PlanningContext({
            installedStructural: [
                { from: 100, spec: { effectiveDisplacement: 200 } },
                { from: 300, spec: { effectiveDisplacement: Number.MAX_VALUE } },
                { from: 500, spec: { effectiveDisplacement: Number.MAX_VALUE } },
            ],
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

    it('PlanningContext: seedPrefixBreaks, incorporateBreak e revertScope (sem atalho de sufixo)', () => {
        const ctx = new PlanningContext({
            installedStructural: [],
            docSize: 5000,
            startY: 96,
            usableHeight: 864,
            totalGapSize: 220,
            initialTargetNeutralY: 960,
        });

        expect((ctx as any).appendSuffixBreaks).toBeUndefined();

        ctx.seedPrefixBreaks([makeBreak(500, 230), makeBreak(1000, 250)], 2688);
        expect(ctx.breaks.length).toBe(2);
        expect(ctx.targetNeutralY).toBe(2688);
        expect(ctx.getPlannedDisplacementBefore(500, false)).toBe(0);
        expect(ctx.getPlannedDisplacementBefore(500, true)).toBe(230);
        expect(ctx.getPlannedDisplacementBefore(1000, false)).toBe(230);
        expect(ctx.getPlannedDisplacementBefore(1001, false)).toBe(480);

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
    });

    it('createTextProbe: delega corretamente para view.coordsAtPos em composição, não-latino e Range indisponível', () => {
        const textNode = document.createTextNode('Texto simples');
        document.body.appendChild(textNode);
        const fallbackCoords = { top: 100, bottom: 116, left: 20, right: 20 };
        let viewCalls = 0;

        const fakeView = {
            composing: true,
            domAtPos: () => ({ node: textNode, offset: 3 }),
            coordsAtPos: () => {
                viewCalls++;
                return fallbackCoords;
            },
        } as any;

        const probeComposing = createTextProbe(fakeView);
        expect(probeComposing(4)).toEqual(fallbackCoords);
        expect(viewCalls).toBe(1);

        // Sem composição, porém em ambiente JSDOM onde getClientRects retorna [] (ou não atende rect único finito):
        fakeView.composing = false;
        const probeJsdom = createTextProbe(fakeView);
        expect(probeJsdom(4)).toEqual(fallbackCoords);
        expect(viewCalls).toBe(2);

        // Texto não-latino força fallback mesmo com Range mockada válida:
        const bidiNode = document.createTextNode('abc\u05d0def');
        document.body.appendChild(bidiNode);
        fakeView.domAtPos = () => ({ node: bidiNode, offset: 2 });
        const probeBidi = createTextProbe(fakeView);
        expect(probeBidi(3)).toEqual(fallbackCoords);
        expect(viewCalls).toBe(3);

        // Texto latino interior com Range válida reutiliza medição direta sem chamar coordsAtPos:
        const origCreateRange = textNode.ownerDocument.createRange.bind(textNode.ownerDocument);
        const spyCreateRange = () => {
            const r = origCreateRange();
            (r as any).getClientRects = () => [{ top: 200, bottom: 216, left: 42, right: 50, width: 8, height: 16 }];
            return r;
        };
        const origDocCreate = document.createRange;
        document.createRange = spyCreateRange as any;
        try {
            fakeView.domAtPos = () => ({ node: textNode, offset: 3 });
            const probeFast = createTextProbe(fakeView);
            expect(probeFast(4)).toEqual({ top: 200, bottom: 216, left: 42, right: 42 });
            expect(probeFast(5)).toEqual({ top: 200, bottom: 216, left: 42, right: 42 });
            expect(viewCalls).toBe(3); // não aumentou!
        } finally {
            document.createRange = origDocCreate;
            textNode.remove();
            bidiNode.remove();
        }
    });

    describe('Invalidação, prefixCache, cedência cooperativa e sincronização de seleção', () => {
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

        it('propaga dirtyStartPos, respeita converged=false e invalida em paginationSettingsChanged / styleDrift', () => {
            editor = new Editor({
                element: container,
                extensions: [
                    StarterKit,
                    PaginationExtension.configure({ visualMode: 'composed' }),
                ],
                content: '<h1>Titulo</h1><p>Primeiro paragrafo.</p><p>Segundo paragrafo mais longo para testar dirtyPos.</p>',
            });

            const controller = (editor.storage as any).pagination.controller as PaginationController;
            (controller as any).prefixCache = {
                lastDoc: editor.state.doc,
                docSize: editor.state.doc.content.size,
                layoutSignature: 'sig',
                editorWidth: 816,
                fontSignature: 'font',
                fontsStatus: 'loaded',
                fontsCount: 0,
                dpr: 1,
                converged: true,
                firstBlockTopRel: 0,
                firstBlockBottomRel: 24,
                checkpoints: [],
                dirtyStartPos: Infinity,
            };

            const endPos = editor.state.doc.content.size - 1;
            editor.view.dispatch(editor.state.tr.insertText('X', endPos));
            expect((controller as any).prefixCache).not.toBeNull();
            expect((controller as any).prefixCache.dirtyStartPos).toBe(endPos);

            const secondBlockStart = editor.state.doc.child(0).nodeSize + 1;
            editor.view.dispatch(editor.state.tr.addMark(secondBlockStart, secondBlockStart + 5, editor.schema.marks.bold.create()));
            expect((controller as any).prefixCache.dirtyStartPos).toBe(secondBlockStart);

            editor.view.dispatch(editor.state.tr.setNodeMarkup(0, undefined, { level: 2 }));
            expect((controller as any).prefixCache.dirtyStartPos).toBe(0);

            editor.view.dispatch(editor.state.tr.setMeta('paginationSettingsChanged', true));
            expect((controller as any).prefixCache).toBeNull();
        });

        it('recusa e descarta cache não convergido (converged=false) em edição externa e em performLayout', () => {
            editor = new Editor({
                element: container,
                extensions: [
                    StarterKit,
                    PaginationExtension.configure({ visualMode: 'composed' }),
                ],
                content: '<p>Primeiro paragrafo.</p><p>Segundo paragrafo.</p><p>Terceiro paragrafo.</p>',
            });

            const controller = (editor.storage as any).pagination.controller as PaginationController;
            const makeUnconvergedCache = () => ({
                lastDoc: editor!.state.doc,
                docSize: editor!.state.doc.content.size,
                layoutSignature: (controller as any).computeLayoutSignature(),
                editorWidth: 816,
                fontSignature: '',
                fontsStatus: 'loaded',
                fontsCount: 0,
                dpr: 1,
                converged: false,
                firstBlockTopRel: 0,
                firstBlockBottomRel: 24,
                checkpoints: [
                    {
                        decision: makeBreak(22, 220),
                        targetNeutralYRel: 864,
                        resumePos: 23,
                        dependencyEnd: 24,
                        anchorBlockIdx: 0,
                        anchorBlockStart: 0,
                        anchorBlockTopRel: 0,
                        anchorBlockBottomRel: 24,
                    },
                ],
                dirtyStartPos: 45,
            });

            // 1. Edição externa subsequente descarta imediatamente cache com converged=false
            (controller as any).prefixCache = makeUnconvergedCache();
            const endPos = editor.state.doc.content.size - 1;
            editor.view.dispatch(editor.state.tr.insertText('Z', endPos));
            expect((controller as any).prefixCache).toBeNull();

            // 2. Defesa em profundidade: mesmo se injetado diretamente antes de performLayout,
            // cache com converged=false não pode semear prefixo (seedPrefixBreaks não é chamado)
            (controller as any).prefixCache = makeUnconvergedCache();
            const origOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
            const origGetBCR = editor.view.dom.getBoundingClientRect;
            Object.defineProperty(editor.view.dom, 'offsetHeight', { value: 1200, configurable: true });
            editor.view.dom.getBoundingClientRect = () => ({
                top: 0, left: 0, right: 816, bottom: 1200, width: 816, height: 1200, x: 0, y: 0, toJSON: () => ({}),
            }) as DOMRect;
            const origSeed = PlanningContext.prototype.seedPrefixBreaks;
            let seedCalls = 0;
            PlanningContext.prototype.seedPrefixBreaks = function (...args: any[]) {
                seedCalls++;
                return origSeed.apply(this, args as any);
            };
            try {
                (controller as any).performLayout();
                expect(seedCalls).toBe(0);
            } finally {
                PlanningContext.prototype.seedPrefixBreaks = origSeed;
                editor.view.dom.getBoundingClientRect = origGetBCR;
                if (origOffsetHeight) {
                    Object.defineProperty(editor.view.dom, 'offsetHeight', origOffsetHeight);
                } else {
                    delete (editor.view.dom as any).offsetHeight;
                }
            }
        });

        it('cancelYieldedConvergenceCycle cancela yield pendente sem perder aguardantes de whenLayoutStable()', () => {
            editor = new Editor({
                element: container,
                extensions: [
                    StarterKit,
                    PaginationExtension.configure({ visualMode: 'composed' }),
                ],
                content: '<p>Paragrafo inicial de teste.</p>',
            });

            const controller = (editor.storage as any).pagination.controller as PaginationController;
            let resolved = false;
            const waiter = controller.whenLayoutStable().then((snap) => {
                resolved = true;
                return snap;
            });

            // Simular estado cedido entre passes e interrupção por nova edição externa
            (controller as any).isCalculating = true;
            (controller as any).inConvergenceCycle = true;
            (controller as any).activeConvergencePassesExecuted = 1;
            (controller as any).yieldResumeTimeout = setTimeout(() => {}, 10000);

            controller.notifyExternalDocumentChange(5, false);

            expect((controller as any).yieldResumeTimeout).toBeNull();
            expect((controller as any).isCalculating).toBe(false);
            expect((controller as any).inConvergenceCycle).toBe(false);
            expect(resolved).toBe(false);
            expect((controller as any).stableListeners.length).toBeGreaterThanOrEqual(1);
            // Evitar rejeição pendente na limpeza
            controller.destroy();
            void waiter;
        });

        it('preserva lastDirtyPos ao longo de transação apenas de seleção e cancela rAF pendente atomicamente', () => {
            editor = new Editor({
                element: container,
                extensions: [
                    StarterKit,
                    PaginationExtension.configure({ visualMode: 'composed' }),
                ],
                content: '<p>Primeiro paragrafo.</p><p>Segundo paragrafo de teste.</p>',
            });

            const controller = (editor.storage as any).pagination.controller as PaginationController;
            const secondStart = editor.state.doc.child(0).nodeSize + 1;
            editor.view.dispatch(editor.state.tr.insertText('A', secondStart));
            const dirtyAfterEdit = PaginationPluginKey.getState(editor.state)?.lastDirtyPos;
            expect(dirtyAfterEdit).toBe(secondStart);

            // Transação apenas de seleção não deve apagar lastDirtyPos antes de replaceDecorations
            editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 2)));
            expect(PaginationPluginKey.getState(editor.state)?.lastDirtyPos).toBe(secondStart);

            // Após edição absorvida no início do doc (sem replaceDecorations), uma edição posterior
            // no final do doc não pode herdar o lastDirtyPos obsoleto do início
            editor.view.dispatch(editor.state.tr.insertText('X', 2));
            expect(PaginationPluginKey.getState(editor.state)?.lastDirtyPos).toBe(2);
            const latePos = editor.state.doc.content.size - 1;
            const reportedDirty: number[] = [];
            const origNotify = controller.notifyExternalDocumentChange.bind(controller);
            controller.notifyExternalDocumentChange = (dp?: number, ff?: boolean) => {
                reportedDirty.push(dp ?? -1);
                return origNotify(dp, ff);
            };
            try {
                editor.view.dispatch(editor.state.tr.insertText('Y', latePos));
                expect(reportedDirty).toEqual([latePos]);
                expect(PaginationPluginKey.getState(editor.state)?.lastDirtyPos).toBe(latePos);
            } finally {
                controller.notifyExternalDocumentChange = origNotify;
            }

            // Cancelamento atômico de pendingRafId + token de ciclo
            const prevToken = (controller as any).activeCycleToken;
            (controller as any).isCalculating = true;
            (controller as any).pendingRafId = 999999;
            controller.notifyExternalDocumentChange(secondStart, false);
            expect((controller as any).pendingRafId).toBeNull();
            expect((controller as any).isCalculating).toBe(false);
            expect((controller as any).activeCycleToken).toBeGreaterThan(prevToken);
        });

        it('publish() da bridge sincroniza domObserver sem alterar doc quando focado e com seleção pendente', () => {
            editor = new Editor({
                element: container,
                extensions: [
                    StarterKit,
                    PaginationExtension.configure({ visualMode: 'composed' }),
                ],
                content: '<p>Linha A</p><p>Linha B</p>',
            });

            const viewAny = editor.view as any;
            const origHasFocus = viewAny.hasFocus;
            const origPendingRecords = viewAny.domObserver.pendingRecords.bind(viewAny.domObserver);
            const origForceFlush = viewAny.domObserver.forceFlush.bind(viewAny.domObserver);
            let flushed = false;
            viewAny.hasFocus = () => true;
            viewAny.domObserver.pendingRecords = () => [];
            viewAny.domObserver.forceFlush = (always?: boolean) => {
                if (always) flushed = true;
                return origForceFlush(always);
            };

            try {
                const pluginState = PaginationPluginKey.getState(editor.state);
                expect(pluginState).toBeTruthy();

                const tr = editor.state.tr.setMeta(PaginationPluginKey, {
                    kind: 'replaceDecorations',
                    decorations: DecorationSet.empty,
                    doc: editor.state.doc,
                }).setMeta('pagination', true);
                expect(tr.steps.length).toBe(0);

                const controller = (editor.storage as any).pagination.controller as PaginationController;
                const bridge = (controller as any).decorationBridge;
                const res = bridge.publish(editor.view, DecorationSet.empty, editor.state.doc);
                expect(res.status).toBe('installed');
                expect(flushed).toBe(true);
            } finally {
                viewAny.hasFocus = origHasFocus;
                viewAny.domObserver.pendingRecords = origPendingRecords;
                viewAny.domObserver.forceFlush = origForceFlush;
            }
        });

        it('FI-PC-03: contrasta interrupção before_dispatch (sem e com pendência prévia) vs after_apply e limite de terminalidade', async () => {
            // Helper para montar editor com geometria controlada em JSDOM e captura de onLayoutStable
            const setupControlledEditor = (extraExtensions: any[] = []) => {
                const stableEvents: Array<{ snap: LayoutSnapshot; docText: string; docRef: any }> = [];
                const ed = new Editor({
                    element: container,
                    extensions: [
                        StarterKit,
                        PaginationExtension.configure({
                            visualMode: 'composed',
                            onLayoutStable: (snap) => {
                                stableEvents.push({
                                    snap,
                                    docText: ed.state.doc.textContent,
                                    docRef: ed.state.doc,
                                });
                            },
                        }),
                        ...extraExtensions,
                    ],
                    content: '<p>Bloco inicial de controle.</p><p>Segundo bloco de controle.</p>',
                });
                const ctrl = (ed.storage as any).pagination.controller as PaginationController;
                // Cancelar debounce automático inicial para condução determinística síncrona dos passes
                if ((ctrl as any).renderTimeout) {
                    clearTimeout((ctrl as any).renderTimeout);
                    (ctrl as any).renderTimeout = null;
                }
                const origGetBCR = ed.view.dom.getBoundingClientRect;
                ed.view.dom.getBoundingClientRect = () => ({
                    top: 0, left: 0, right: 816, bottom: 1400, width: 816, height: 1400, x: 0, y: 0, toJSON: () => ({}),
                }) as DOMRect;
                const origOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
                Object.defineProperty(ed.view.dom, 'offsetHeight', { value: 1400, configurable: true });
                const cleanup = () => {
                    ed.view.dom.getBoundingClientRect = origGetBCR;
                    if (origOffsetHeight) {
                        Object.defineProperty(ed.view.dom, 'offsetHeight', origOffsetHeight);
                    } else {
                        delete (ed.view.dom as any).offsetHeight;
                    }
                    ed.destroy();
                };
                return { ed, ctrl, stableEvents, cleanup };
            };

            // ── CASO 1: before_dispatch SEM pendência prévia + recuperação com efeitos equivalentes (sem nova instalação) ──
            {
                const { ed, ctrl, stableEvents, cleanup } = setupControlledEditor();
                const viewAny = ed.view as any;
                const origHasFocus = viewAny.hasFocus;
                const origPendingRecords = viewAny.domObserver.pendingRecords.bind(viewAny.domObserver);
                const origForceFlush = viewAny.domObserver.forceFlush.bind(viewAny.domObserver);
                const origCoords = ed.view.coordsAtPos.bind(ed.view);
                try {
                    const installedSig = 'installed-sig-before-abort';
                    (ctrl as any).lastPublishedLayoutSignature = installedSig;
                    (ctrl as any).pendingCyclePublishedChanges = false;
                    const revBefore = (ctrl as any).revision;

                    // Doc original provoca overflow no bloco 2 (changed=true); após '!' inserido em forceFlush, não há overflow (equivalente a vazio)
                    ed.view.coordsAtPos = ((pos: number) => {
                        const hasMarker = ed.state.doc.textContent.includes('!');
                        const secondStart = ed.state.doc.child(0).nodeSize;
                        const top = !hasMarker && pos >= secondStart ? 1100 : 120;
                        return { top, bottom: top + 20, left: 96, right: 200 };
                    }) as any;

                    let flushTriggered = false;
                    viewAny.hasFocus = () => true;
                    viewAny.domObserver.pendingRecords = () => [];
                    viewAny.domObserver.forceFlush = (always?: boolean) => {
                        if (always && !flushTriggered) {
                            flushTriggered = true;
                            ed.view.dispatch(ed.state.tr.insertText('!', 1));
                        }
                        return origForceFlush(always);
                    };

                    const waiterPromise = ctrl.whenLayoutStable();
                    if ((ctrl as any).renderTimeout) {
                        clearTimeout((ctrl as any).renderTimeout);
                        (ctrl as any).renderTimeout = null;
                    }

                    const docBefore = ed.state.doc;
                    const publishSpyResults: any[] = [];
                    const origPublish = (ctrl as any).decorationBridge.publish.bind((ctrl as any).decorationBridge);
                    (ctrl as any).decorationBridge.publish = (...args: any[]) => {
                        const r = origPublish(...args);
                        publishSpyResults.push(r);
                        return r;
                    };

                    // Passe 1: interrompido em before_dispatch durante forceFlush(true)
                    (ctrl as any).performLayout();
                    expect(publishSpyResults.length).toBe(1);
                    expect(publishSpyResults[0].status).toBe('invalidated_by_doc_change');
                    expect(publishSpyResults[0].stage).toBe('before_dispatch');
                    expect(ed.state.doc).not.toBe(docBefore);
                    expect((ctrl as any).pendingCyclePublishedChanges).toBe(false);
                    expect((ctrl as any).lastPublishedLayoutSignature).toBe(installedSig);
                    expect((ctrl as any).prefixCache).toBeNull();
                    expect((ctrl as any).publicationInvalidationsInAttempt).toBe(1);
                    expect(stableEvents.length).toBe(0);

                    // Cancelar timer reagendado e executar passe de recuperação com efeitos equivalentes (sem nova instalação)
                    if ((ctrl as any).renderTimeout) {
                        clearTimeout((ctrl as any).renderTimeout);
                        (ctrl as any).renderTimeout = null;
                    }
                    const docAfterFlush = ed.state.doc;
                    (ctrl as any).performLayout();

                    expect(publishSpyResults.length).toBe(1); // nenhuma nova instalação!
                    expect((ctrl as any).revision).toBe(revBefore); // NÃO incrementou revision!
                    expect((ctrl as any).lastPublishedLayoutSignature).toBe(installedSig);
                    expect(stableEvents.length).toBe(1);
                    expect(stableEvents[0].docRef).toBe(docAfterFlush);
                    expect(stableEvents[0].snap.revision).toBe(revBefore);

                    const waiterSnap = await waiterPromise;
                    expect(waiterSnap.revision).toBe(revBefore);
                } finally {
                    ed.view.coordsAtPos = origCoords;
                    viewAny.hasFocus = origHasFocus;
                    viewAny.domObserver.pendingRecords = origPendingRecords;
                    viewAny.domObserver.forceFlush = origForceFlush;
                    cleanup();
                }
            }

            // ── CASO 2: before_dispatch COM pendência legítima prévia + recuperação sem nova instalação ──
            {
                const { ed, ctrl, stableEvents, cleanup } = setupControlledEditor();
                const viewAny = ed.view as any;
                const origHasFocus = viewAny.hasFocus;
                const origPendingRecords = viewAny.domObserver.pendingRecords.bind(viewAny.domObserver);
                const origForceFlush = viewAny.domObserver.forceFlush.bind(viewAny.domObserver);
                const origCoords = ed.view.coordsAtPos.bind(ed.view);
                try {
                    const installedSig = 'installed-sig-from-prior-pass';
                    (ctrl as any).lastPublishedLayoutSignature = installedSig;
                    (ctrl as any).pendingCyclePublishedChanges = true; // pendência legítima anterior
                    const revBefore = (ctrl as any).revision;

                    ed.view.coordsAtPos = ((pos: number) => {
                        const hasMarker = ed.state.doc.textContent.includes('!');
                        const secondStart = ed.state.doc.child(0).nodeSize;
                        const top = !hasMarker && pos >= secondStart ? 1100 : 120;
                        return { top, bottom: top + 20, left: 96, right: 200 };
                    }) as any;

                    let flushTriggered = false;
                    viewAny.hasFocus = () => true;
                    viewAny.domObserver.pendingRecords = () => [];
                    viewAny.domObserver.forceFlush = (always?: boolean) => {
                        if (always && !flushTriggered) {
                            flushTriggered = true;
                            ed.view.dispatch(ed.state.tr.insertText('!', 1));
                        }
                        return origForceFlush(always);
                    };

                    const waiterPromise = ctrl.whenLayoutStable();
                    if ((ctrl as any).renderTimeout) {
                        clearTimeout((ctrl as any).renderTimeout);
                        (ctrl as any).renderTimeout = null;
                    }

                    (ctrl as any).performLayout();
                    // Pendência legítima prévia e assinatura instalada permanecem preservadas!
                    expect((ctrl as any).pendingCyclePublishedChanges).toBe(true);
                    expect((ctrl as any).lastPublishedLayoutSignature).toBe(installedSig);
                    expect((ctrl as any).publicationInvalidationsInAttempt).toBe(1);
                    expect(stableEvents.length).toBe(0);

                    if ((ctrl as any).renderTimeout) {
                        clearTimeout((ctrl as any).renderTimeout);
                        (ctrl as any).renderTimeout = null;
                    }
                    const docAfterFlush = ed.state.doc;
                    (ctrl as any).performLayout();

                    expect((ctrl as any).revision).toBe(revBefore + 1); // contabilizou pendência legítima prévia!
                    expect((ctrl as any).pendingCyclePublishedChanges).toBe(false);
                    expect((ctrl as any).lastPublishedLayoutSignature).toBe(installedSig);
                    expect(stableEvents.length).toBe(1);
                    expect(stableEvents[0].docRef).toBe(docAfterFlush);

                    const waiterSnap = await waiterPromise;
                    expect(waiterSnap.revision).toBe(revBefore + 1);
                } finally {
                    ed.view.coordsAtPos = origCoords;
                    viewAny.hasFocus = origHasFocus;
                    viewAny.domObserver.pendingRecords = origPendingRecords;
                    viewAny.domObserver.forceFlush = origForceFlush;
                    cleanup();
                }
            }

            // ── CASO 3: after_apply (processado pelo plugin e remapeado por appendTransaction) + recuperação sem nova instalação ──
            {
                let appendArmed = true;
                const AppendMutator = Extension.create({
                    name: 'testAppendMutator',
                    addProseMirrorPlugins() {
                        return [
                            new Plugin({
                                appendTransaction(transactions, _oldState, newState) {
                                    if (!appendArmed) return null;
                                    const hasPub = transactions.some((t) => Boolean(t.getMeta(PaginationPluginKey)));
                                    if (!hasPub) return null;
                                    appendArmed = false;
                                    return newState.tr.insertText('!', 1);
                                },
                            }),
                        ];
                    },
                });

                const { ed, ctrl, stableEvents, cleanup } = setupControlledEditor([AppendMutator]);
                const origCoords = ed.view.coordsAtPos.bind(ed.view);
                try {
                    const oldSig = 'old-installed-sig';
                    const expectedSig = (ctrl as any).computeLayoutSignature();
                    (ctrl as any).lastPublishedLayoutSignature = oldSig;
                    (ctrl as any).pendingCyclePublishedChanges = false;
                    const revBefore = (ctrl as any).revision;

                    // Mesmo após inserir '!' na pos 1, o bloco 2 continua dando overflow na sua nova posição mapeada ->
                    // recuperação converge com os efeitos já remapeados (changed=false, sem segunda instalação!)
                    // Simula o deslocamento real de CSS adicionado pelas decorações estruturais já instaladas antes de `pos`.
                    ed.view.coordsAtPos = ((pos: number) => {
                        const secondStart = ed.state.doc.child(0).nodeSize;
                        const installed = PaginationPluginKey.getState(ed.state)?.decorations?.find() ?? [];
                        let disp = 0;
                        for (const d of installed) {
                            if (d.spec?.structural && d.from < pos) disp += d.spec.effectiveDisplacement;
                        }
                        const neutralTop = pos >= secondStart ? 1100 : 120;
                        const top = neutralTop + disp;
                        return { top, bottom: top + 20, left: 96, right: 200 };
                    }) as any;

                    const waiterPromise = ctrl.whenLayoutStable();
                    if ((ctrl as any).renderTimeout) {
                        clearTimeout((ctrl as any).renderTimeout);
                        (ctrl as any).renderTimeout = null;
                    }

                    const publishSpyResults: any[] = [];
                    const origPublish = (ctrl as any).decorationBridge.publish.bind((ctrl as any).decorationBridge);
                    (ctrl as any).decorationBridge.publish = (...args: any[]) => {
                        const r = origPublish(...args);
                        publishSpyResults.push(r);
                        return r;
                    };

                    // Passe 1: plugin processa replaceDecorations e appendTransaction remapeia sobre novo doc
                    (ctrl as any).performLayout();
                    expect(publishSpyResults.length).toBe(1);
                    expect(publishSpyResults[0].status).toBe('invalidated_by_doc_change');
                    expect(publishSpyResults[0].stage).toBe('after_apply');
                    expect((ctrl as any).pendingCyclePublishedChanges).toBe(true); // contabilização adquirida!
                    expect((ctrl as any).lastPublishedLayoutSignature).toBe(expectedSig);
                    expect((ctrl as any).publicationInvalidationsInAttempt).toBe(1);
                    expect(stableEvents.length).toBe(0);

                    if ((ctrl as any).renderTimeout) {
                        clearTimeout((ctrl as any).renderTimeout);
                        (ctrl as any).renderTimeout = null;
                    }
                    const docAfterAppend = ed.state.doc;
                    // Passe de recuperação: decorações remapeadas já coincidem exatamente -> changed=false, sem nova instalação!
                    (ctrl as any).performLayout();

                    expect(publishSpyResults.length).toBe(1); // nenhuma segunda instalação!
                    expect((ctrl as any).revision).toBe(revBefore + 1); // contabilizou a publicação processada e remapeada!
                    expect((ctrl as any).pendingCyclePublishedChanges).toBe(false);
                    expect(stableEvents.length).toBe(1);
                    expect(stableEvents[0].docRef).toBe(docAfterAppend);
                    expect(stableEvents[0].snap.revision).toBe(revBefore + 1);

                    const waiterSnap = await waiterPromise;
                    expect(waiterSnap.revision).toBe(revBefore + 1);
                } finally {
                    ed.view.coordsAtPos = origCoords;
                    cleanup();
                }
            }

            // ── CASO 4: terminalidade contratual sob interrupções repetidas em before_dispatch (MAX_CONVERGENCE_PASSES) ──
            {
                const { ed, ctrl, cleanup } = setupControlledEditor();
                const viewAny = ed.view as any;
                const origHasFocus = viewAny.hasFocus;
                const origPendingRecords = viewAny.domObserver.pendingRecords.bind(viewAny.domObserver);
                const origForceFlush = viewAny.domObserver.forceFlush.bind(viewAny.domObserver);
                const origCoords = ed.view.coordsAtPos.bind(ed.view);
                try {
                    ed.view.coordsAtPos = ((pos: number) => {
                        const secondStart = ed.state.doc.child(0).nodeSize;
                        const top = pos >= secondStart ? 1100 : 120;
                        return { top, bottom: top + 20, left: 96, right: 200 };
                    }) as any;

                    viewAny.hasFocus = () => true;
                    viewAny.domObserver.pendingRecords = () => [];
                    viewAny.domObserver.forceFlush = (always?: boolean) => {
                        if (always) {
                            ed.view.dispatch(ed.state.tr.insertText('x', 1));
                        }
                        return origForceFlush(always);
                    };

                    for (let attempt = 1; attempt <= 5; attempt++) {
                        if ((ctrl as any).renderTimeout) {
                            clearTimeout((ctrl as any).renderTimeout);
                            (ctrl as any).renderTimeout = null;
                        }
                        (ctrl as any).performLayout();
                        expect((ctrl as any).publicationInvalidationsInAttempt).toBe(attempt);
                    }
                    expect((ctrl as any).publicationRecoveryExhausted).toBe(true);
                    expect((ctrl as any).renderTimeout).toBeNull();
                    // Reagendamento posterior controlado é bloqueado até mudança externa legítima
                    ctrl.scheduleRender();
                    expect((ctrl as any).renderTimeout).toBeNull();
                } finally {
                    ed.view.coordsAtPos = origCoords;
                    viewAny.hasFocus = origHasFocus;
                    viewAny.domObserver.pendingRecords = origPendingRecords;
                    viewAny.domObserver.forceFlush = origForceFlush;
                    cleanup();
                }
            }
        });
    });

    it('DocumentPresentation: batch via DocumentFragment e guarda de reentrância renderEpoch', () => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        let calls = 0;
        let disposed = 0;
        let pres: ReturnType<typeof createDocumentPresentation> | null = null;
        let sheetsAtFirstCallback = -1;
        pres = createDocumentPresentation(host, {
            renderHeader: (ctx) => {
                if (calls === 0) {
                    sheetsAtFirstCallback = host.querySelectorAll('.document-presentation-sheet').length;
                }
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
                    index: 0,
                    sheetRect: { top: 0, left: 0, width: 816, height: 1056 },
                    headerRect: { top: 0, left: 96, width: 624, height: 96 },
                    footerRect: { top: 960, left: 96, width: 624, height: 96 },
                },
                {
                    index: 1,
                    sheetRect: { top: 1076, left: 0, width: 816, height: 1056 },
                    headerRect: { top: 1076, left: 96, width: 624, height: 96 },
                    footerRect: { top: 2036, left: 96, width: 624, height: 96 },
                },
            ],
            breaks: [],
            diagnostics: [],
        };
        pres.render(snap);
        expect(sheetsAtFirstCallback).toBe(2);
        expect(calls).toBe(1);
        expect(disposed).toBe(1);
        host.remove();
    });
});

