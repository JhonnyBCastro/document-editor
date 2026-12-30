// src/pagination/extension.ts
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { DecorationSet, EditorView } from '@tiptap/pm/view';
import { PaginationController, PaginationDecorationBridge, PaginationPublicationResult } from './controller';
import { PaginationOptions } from './types';

interface PaginationPluginState {
    decorations: DecorationSet;
    settingsChanged?: boolean;
    lastPublicationToken?: symbol;
    lastPublicationDoc?: any;
    invalidatedByDocChange?: boolean;
    lastDirtyPos?: number | null;
}

function computeTransactionMinDirtyPos(tr: any): number {
    if (!tr || !Array.isArray(tr.steps) || tr.steps.length === 0) {
        return 0;
    }
    let minPos = Infinity;
    for (let i = 0; i < tr.steps.length; i++) {
        const step = tr.steps[i];
        let stepPos: number | null = null;
        if (step && typeof step.from === 'number' && Number.isFinite(step.from)) {
            stepPos = step.from;
        } else if (step && typeof step.pos === 'number' && Number.isFinite(step.pos)) {
            stepPos = step.pos;
        }
        if (stepPos === null) {
            return 0;
        }
        if (stepPos < minPos) {
            minPos = stepPos;
        }
        const map = tr.mapping?.maps?.[i];
        if (map && typeof map.forEach === 'function') {
            map.forEach((oldStart: number, _oldEnd: number, newStart: number) => {
                if (oldStart < minPos) minPos = oldStart;
                if (newStart < minPos) minPos = newStart;
            });
        }
    }
    return Number.isFinite(minPos) && minPos >= 0 ? minPos : 0;
}

interface PaginationPublicationPayload {
    kind: 'replaceDecorations';
    decorations: DecorationSet;
    doc: any;
    token?: symbol;
}

interface ActivePublishAttempt {
    token: symbol;
    targetDoc: any;
    appliedOnTargetDoc: boolean;
    docChangedAfterApply: boolean;
    lastMappedDecorations: DecorationSet | null;
}

export const PaginationPluginKey = new PluginKey<PaginationPluginState>('paginationPlugin');

const PAGINATED_ROOT_CLASS = 'document-editor-paginated';

export const PaginationExtension = Extension.create<PaginationOptions, { controller: PaginationController | null }>({
    name: 'pagination',

    addOptions() {
        return {
            layout: {
                page: { width: 816, height: 1056, marginTop: 96, marginRight: 96, marginBottom: 96, marginLeft: 96, pageGap: 20 },
                policies: { keepWithNext: true, widowOrphan: true, minLinesBeforeBreak: 2, minLinesAfterBreak: 2, keepWithNextMinLines: 2 },
                runningContent: {
                    header: { enabled: false, text: '', align: 'center' },
                    footer: { enabled: true, text: 'Página {page} de {total}', align: 'right' },
                    differentFirstPage: false
                }
            },
            visualMode: 'composed',
            onLayoutStable: undefined,
            manualBreakNodeName: 'pageBreak'
        };
    },

    addStorage() {
        return {
            controller: null
        };
    },

    addProseMirrorPlugins() {
        let controller: PaginationController;
        let activePublishAttempt: ActivePublishAttempt | null = null;
        let isPreDispatchSyncing = false;
        let pendingUpdateDirtyPos: number | null = null;

        return [
            new Plugin<PaginationPluginState>({
                key: PaginationPluginKey,
                state: {
                    init: (): PaginationPluginState => ({
                        decorations: DecorationSet.empty,
                        settingsChanged: false
                    }),
                    apply: (tr, pluginState): PaginationPluginState => {
                        const settingsChanged = Boolean(tr.getMeta('paginationSettingsChanged'));
                        const meta = tr.getMeta(PaginationPluginKey);
                        if (meta !== undefined) {
                            if (
                                !meta ||
                                typeof meta !== 'object' ||
                                meta.kind !== 'replaceDecorations' ||
                                meta.doc !== tr.doc ||
                                tr.steps.length > 0 ||
                                !(meta.decorations instanceof DecorationSet)
                            ) {
                                throw new Error('PaginationPlugin: invalid or incompatible publication payload under PaginationPluginKey.');
                            }
                            if (activePublishAttempt && meta.token !== undefined && meta.token === activePublishAttempt.token) {
                                activePublishAttempt.appliedOnTargetDoc = true;
                            }
                            pendingUpdateDirtyPos = null;
                            return {
                                decorations: meta.decorations,
                                settingsChanged,
                                lastPublicationToken: meta.token,
                                lastPublicationDoc: tr.doc,
                                invalidatedByDocChange: false,
                                lastDirtyPos: null
                            };
                        }
                        const mappedDecorations = pluginState.decorations.map(tr.mapping, tr.doc);
                        let lastDirtyPos: number | null = pluginState.lastDirtyPos ?? null;
                        if (tr.docChanged) {
                            const trDirty = computeTransactionMinDirtyPos(tr);
                            pendingUpdateDirtyPos = pendingUpdateDirtyPos === null ? trDirty : Math.min(pendingUpdateDirtyPos, trDirty);
                            lastDirtyPos = pendingUpdateDirtyPos;
                        }
                        if (
                            activePublishAttempt &&
                            activePublishAttempt.appliedOnTargetDoc &&
                            pluginState.lastPublicationToken === activePublishAttempt.token
                        ) {
                            if (tr.docChanged && tr.doc !== activePublishAttempt.targetDoc) {
                                activePublishAttempt.docChangedAfterApply = true;
                                activePublishAttempt.lastMappedDecorations = mappedDecorations;
                                return {
                                    decorations: mappedDecorations,
                                    settingsChanged,
                                    lastPublicationToken: pluginState.lastPublicationToken,
                                    lastPublicationDoc: pluginState.lastPublicationDoc,
                                    invalidatedByDocChange: true,
                                    lastDirtyPos
                                };
                            }
                            return {
                                decorations: mappedDecorations,
                                settingsChanged,
                                lastPublicationToken: pluginState.lastPublicationToken,
                                lastPublicationDoc: pluginState.lastPublicationDoc,
                                invalidatedByDocChange: pluginState.invalidatedByDocChange,
                                lastDirtyPos
                            };
                        }
                        return {
                            decorations: mappedDecorations,
                            settingsChanged,
                            lastDirtyPos
                        };
                    }
                },
                view: (view) => {
                    const decorationBridge: PaginationDecorationBridge = {
                        read(v: EditorView): DecorationSet {
                            const pluginState = PaginationPluginKey.getState(v.state);
                            if (!pluginState || !(pluginState.decorations instanceof DecorationSet)) {
                                throw new Error('PaginationDecorationBridge: pagination plugin state not found or invalid on view.');
                            }
                            return pluginState.decorations;
                        },
                        publish(v: EditorView, set: DecorationSet, doc: any): PaginationPublicationResult {
                            if (controller && (controller as any).isDestroyed) {
                                throw new Error('PaginationDecorationBridge: cannot publish from destroyed controller.');
                            }
                            if (doc !== v.state.doc) {
                                throw new Error('PaginationDecorationBridge: document instance does not match view.state.doc.');
                            }
                            if (!(set instanceof DecorationSet)) {
                                throw new Error('PaginationDecorationBridge: decorations must be an instance of DecorationSet.');
                            }
                            // Sincroniza eventual movimentação nativa de seleção DOM (ex.: ArrowUp/ArrowDown em cedência)
                            // antes de publicar decorações, evitando que updateState restaure seleção documental defasada.
                            const domObserver = (v as any).domObserver;
                            if (
                                !v.composing &&
                                typeof v.hasFocus === 'function' &&
                                v.hasFocus() &&
                                domObserver &&
                                typeof domObserver.pendingRecords === 'function' &&
                                typeof domObserver.forceFlush === 'function' &&
                                domObserver.pendingRecords().length === 0
                            ) {
                                const prevSyncing = isPreDispatchSyncing;
                                isPreDispatchSyncing = true;
                                try {
                                    domObserver.forceFlush(true);
                                } finally {
                                    isPreDispatchSyncing = prevSyncing;
                                }
                                if (controller && (controller as any).isDestroyed) {
                                    throw new Error('PaginationDecorationBridge: controller was destroyed during selection sync.');
                                }
                                if (doc !== v.state.doc) {
                                    return {
                                        status: 'invalidated_by_doc_change',
                                        previousDoc: doc,
                                        currentDoc: v.state.doc,
                                        stage: 'before_dispatch'
                                    };
                                }
                            }
                            const tr = v.state.tr;
                            if (tr.steps && tr.steps.length > 0) {
                                throw new Error('PaginationDecorationBridge: publication transaction cannot contain document steps.');
                            }
                            const token = Symbol('pagination-publication');
                            const attempt: ActivePublishAttempt = {
                                token,
                                targetDoc: doc,
                                appliedOnTargetDoc: false,
                                docChangedAfterApply: false,
                                lastMappedDecorations: null
                            };
                            tr.setMeta(PaginationPluginKey, {
                                kind: 'replaceDecorations',
                                decorations: set,
                                doc,
                                token
                            } as PaginationPublicationPayload);
                            tr.setMeta('pagination', true);

                            const previousAttempt = activePublishAttempt;
                            activePublishAttempt = attempt;
                            try {
                                v.dispatch(tr);
                            } finally {
                                activePublishAttempt = previousAttempt;
                            }

                            if (controller && (controller as any).isDestroyed) {
                                throw new Error('PaginationDecorationBridge: controller was destroyed during publication dispatch.');
                            }

                            const installed = this.read(v);
                            const finalPluginState = PaginationPluginKey.getState(v.state);

                            // Resultado A: publicação processada e efetivamente instalada sobre o documento alvo.
                            if (
                                attempt.appliedOnTargetDoc &&
                                v.state.doc === doc &&
                                installed === set &&
                                finalPluginState?.lastPublicationToken === token &&
                                !finalPluginState?.invalidatedByDocChange
                            ) {
                                return { status: 'installed' };
                            }

                            // Resultado B: publicação provadamente processada pelo plugin, mas invalidada por
                            // mudança documental legítima subsequente no mesmo dispatch (ex.: appendTransaction).
                            if (
                                attempt.appliedOnTargetDoc &&
                                attempt.docChangedAfterApply &&
                                v.state.doc !== doc &&
                                finalPluginState?.lastPublicationToken === token &&
                                finalPluginState?.invalidatedByDocChange === true &&
                                attempt.lastMappedDecorations !== null &&
                                installed === attempt.lastMappedDecorations
                            ) {
                                return {
                                    status: 'invalidated_by_doc_change',
                                    previousDoc: doc,
                                    currentDoc: v.state.doc,
                                    stage: 'after_apply'
                                };
                            }

                            // Resultado C: falha efetiva de instalação ou violação de integridade.
                            throw new Error('PaginationDecorationBridge: published decorations were not effectively installed on view.state.');
                        }
                    };

                    controller = new PaginationController(
                        view,
                        this.options.layout,
                        this.options.onLayoutStable,
                        this.options.manualBreakNodeName || 'pageBreak',
                        this.options.visualMode,
                        decorationBridge
                    );
                    this.storage.controller = controller;
                    (window as any).paginationController = controller;
                    controller.scheduleRender();

                    return {
                        update: (view, prevState) => {
                            if (activePublishAttempt !== null || isPreDispatchSyncing) {
                                // Durante sincronização pré-dispatch ou dispatch de publicação do próprio controller,
                                // o reagendamento e o limite de invalidações (MAX_CONVERGENCE_PASSES) são controlados
                                // exclusivamente por PaginationController.
                                pendingUpdateDirtyPos = null;
                                return;
                            }
                            const state = view.state;
                            const pluginState = PaginationPluginKey.getState(state);
                            const docChanged = state.doc !== prevState.doc && (
                                state.doc.content.size !== prevState.doc.content.size ||
                                !state.doc.eq(prevState.doc)
                            );
                            if (docChanged || pluginState?.settingsChanged) {
                                const forceFull = Boolean(pluginState?.settingsChanged);
                                const batchDirty = pendingUpdateDirtyPos;
                                pendingUpdateDirtyPos = null;
                                const dirtyPos = forceFull
                                    ? 0
                                    : (typeof batchDirty === 'number'
                                          ? batchDirty
                                          : (typeof pluginState?.lastDirtyPos === 'number' ? pluginState.lastDirtyPos : 0));
                                controller.notifyExternalDocumentChange(dirtyPos, forceFull);
                            }
                        },
                        destroy: () => {
                            controller.destroy();
                            this.storage.controller = null;
                        }
                    };
                },
                props: {
                    attributes: {
                        class: PAGINATED_ROOT_CLASS
                    },
                    decorations(state) {
                        if (!state) return null;
                        return PaginationPluginKey.getState(state)?.decorations ?? null;
                    },
                    handleKeyDown(view, event) {
                        const supportedKeys = ['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp', 'Home', 'End'];
                        if (
                            !supportedKeys.includes(event.key) ||
                            event.altKey || event.ctrlKey || event.metaKey
                        ) {
                            return false;
                        }
                        const { state } = view;
                        const { selection } = state;
                        const decoSet = PaginationPluginKey.getState(state)?.decorations;
                        if (!decoSet) return false;

                        const $head = selection.$head;
                        if (!$head.parent.isTextblock) return false;

                        const pos = $head.pos;
                        const blockStart = $head.start();
                        const blockEnd = $head.end();
                        const matches = decoSet.find(
                            blockStart,
                            blockEnd,
                            (spec: any) => Array.isArray(spec?.reasons) && spec.reasons.includes('table_cell_intrapar_split')
                        );
                        if (!matches || matches.length === 0) return false;

                        if (event.key === 'ArrowLeft') {
                            if (!selection.empty && !event.shiftKey) {
                                const spansSplit = matches.some(m => m.from >= selection.from && m.from <= selection.to);
                                if (!spansSplit) return false;
                                view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, selection.from)).scrollIntoView());
                                return true;
                            }
                            const exactMatch = matches.find(m => m.from === pos);
                            if (!exactMatch || pos <= blockStart) return false;
                            const dest = pos - 1;
                            const nextAnchor = event.shiftKey ? selection.anchor : dest;
                            view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, nextAnchor, dest)).scrollIntoView());
                            return true;
                        }

                        if (event.key === 'ArrowRight') {
                            if (!selection.empty && !event.shiftKey) {
                                const spansSplit = matches.some(m => m.from >= selection.from && m.from <= selection.to);
                                if (!spansSplit) return false;
                                view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, selection.to)).scrollIntoView());
                                return true;
                            }
                            const matchForRight = matches.find(m => m.from === pos || m.from === pos + 1);
                            if (!matchForRight || pos >= blockEnd) return false;
                            const dest = pos + 1;
                            const nextAnchor = event.shiftKey ? selection.anchor : dest;
                            view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, nextAnchor, dest)).scrollIntoView());
                            return true;
                        }

                        let curCoords: { top: number; bottom: number; left: number; right: number };
                        try {
                            curCoords = view.coordsAtPos(pos);
                        } catch {
                            return false;
                        }

                        if (event.key === 'Home') {
                            const splitOnSameLine = matches
                                .filter(m => m.from >= blockStart && m.from <= pos)
                                .sort((a, b) => b.from - a.from)
                                .find(m => {
                                    try {
                                        const c = view.coordsAtPos(m.from);
                                        return Math.abs(c.top - curCoords.top) <= 4;
                                    } catch {
                                        return false;
                                    }
                                });
                            if (!splitOnSameLine || pos === splitOnSameLine.from) return false;
                            const dest = splitOnSameLine.from;
                            const nextAnchor = event.shiftKey ? selection.anchor : dest;
                            view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, nextAnchor, dest)).scrollIntoView());
                            return true;
                        }

                        if (event.key === 'End') {
                            const splitAfterOnLine = matches
                                .filter(m => m.from > pos && m.from <= blockEnd)
                                .sort((a, b) => a.from - b.from)
                                .find(m => {
                                    if (m.from - 1 < blockStart) return false;
                                    try {
                                        const cPrev = view.coordsAtPos(m.from - 1);
                                        return Math.abs(cPrev.top - curCoords.top) <= 4;
                                    } catch {
                                        return false;
                                    }
                                });
                            if (!splitAfterOnLine) return false;
                            const dest = Math.max(blockStart, splitAfterOnLine.from - 1);
                            if (pos === dest) return false;
                            const nextAnchor = event.shiftKey ? selection.anchor : dest;
                            view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, nextAnchor, dest)).scrollIntoView());
                            return true;
                        }

                        if (event.key === 'ArrowDown') {
                            const splitBelow = matches
                                .filter(m => m.from > pos && m.from < blockEnd)
                                .sort((a, b) => a.from - b.from)
                                .find(m => {
                                    if (m.from - 1 < blockStart) return false;
                                    try {
                                        const cPrev = view.coordsAtPos(m.from - 1);
                                        return Math.abs(cPrev.top - curCoords.top) <= 4;
                                    } catch {
                                        return false;
                                    }
                                });
                            if (!splitBelow) return false;
                            try {
                                const cNext = view.coordsAtPos(splitBelow.from);
                                const hit = view.posAtCoords({ left: curCoords.left, top: (cNext.top + cNext.bottom) / 2 });
                                const dest = (hit && hit.pos >= splitBelow.from && hit.pos <= blockEnd) ? hit.pos : splitBelow.from;
                                const nextAnchor = event.shiftKey ? selection.anchor : dest;
                                view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, nextAnchor, dest)).scrollIntoView());
                                return true;
                            } catch {
                                return false;
                            }
                        }

                        if (event.key === 'ArrowUp') {
                            const splitAbove = matches
                                .filter(m => m.from <= pos && m.from > blockStart)
                                .sort((a, b) => b.from - a.from)
                                .find(m => {
                                    try {
                                        const cSplit = view.coordsAtPos(m.from);
                                        return Math.abs(cSplit.top - curCoords.top) <= 4;
                                    } catch {
                                        return false;
                                    }
                                });
                            if (!splitAbove) return false;
                            try {
                                const prevPos = Math.max(blockStart, splitAbove.from - 1);
                                const cPrev = view.coordsAtPos(prevPos);
                                const hit = view.posAtCoords({ left: curCoords.left, top: (cPrev.top + cPrev.bottom) / 2 });
                                const dest = (hit && hit.pos >= blockStart && hit.pos < splitAbove.from) ? hit.pos : prevPos;
                                const nextAnchor = event.shiftKey ? selection.anchor : dest;
                                view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, nextAnchor, dest)).scrollIntoView());
                                return true;
                            } catch {
                                return false;
                            }
                        }

                        return false;
                    }
                }
            })
        ];
    }
});
