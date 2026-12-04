// src/pagination/controller.ts
import { EditorView, Decoration, DecorationSet } from '@tiptap/pm/view';
import { TableMap } from '@tiptap/pm/tables';
import { BreakCandidate, BreakDecision, LayoutConfig, LayoutSnapshot, LayoutDiagnostic, PaginationVisualMode } from './types';
import { getVisualLines } from './measurement';
import {
    evaluateLinearPolicies,
    evaluateTablePolicies,
    checkProgressRule,
    resolveTableStructuralPosition,
    findFirstTableCellPos,
    isAdmissibleTableRowBreakPos,
    findNextAdmissibleTableRowPos,
} from './policies';
import { createDecorationFromDecision } from './decorations';
import { calculatePageProjections } from './projection';

export type PaginationPublicationResult =
    | { status: 'installed' }
    | { status: 'invalidated_by_doc_change'; previousDoc: any; currentDoc: any };

export interface PaginationDecorationBridge {
    read(view: EditorView): DecorationSet;
    publish(view: EditorView, set: DecorationSet, doc: any): PaginationPublicationResult | void;
}

export class PaginationCorruptedSpecError extends Error {
    public readonly pos: number;
    constructor(pos: number, message: string) {
        super(`PaginationCorruptedSpecError at pos=${pos}: ${message}`);
        this.name = 'PaginationCorruptedSpecError';
        this.pos = pos;
    }
}

function isValidDenseStringArray(val: unknown): val is string[] {
    if (!Array.isArray(val)) return false;
    const len = val.length;
    for (let i = 0; i < len; i++) {
        if (!Object.prototype.hasOwnProperty.call(val, i)) {
            return false;
        }
        if (typeof (val as any)[i] !== 'string') {
            return false;
        }
    }
    return true;
}

const CANONICAL_RENDERERS = new Set(['linear-widget', 'table-row-spacer', 'manual-spacer']);

/** Limite máximo de fronteiras internas simultâneas em célula 1x1 elegível (até 3 áreas úteis consecutivas). */
const MAX_INTRAPAR_BREAKS_PER_CELL = 2;

/**
 * Marks estritamente visuais admitidos dentro de células 1x1 elegíveis para fragmentação intraparágrafo.
 * Marks tipográficos com efeito métrico/estrutural (bold, italic, code, link, etc.) permanecem excluídos.
 */
const ADMITTED_VISUAL_TEXT_MARKS = new Set(['underline', 'strike']);

type IntraparBreakRecord = {
    pos: number;
    targetNeutralY: number;
    spaceLeft: number;
    disp: number;
};

type CachedCellBorder = {
    topWidth: number;
    rightWidth: number;
    bottomWidth: number;
    leftWidth: number;
    topStyle: string;
    rightStyle: string;
    bottomStyle: string;
    leftStyle: string;
    topColor: string;
    rightColor: string;
    bottomColor: string;
    leftColor: string;
};

/**
 * Passo de amostragem (em posições ProseMirror) do laço principal de performLayout.
 * Quando não há overflow, `pos` avança este valor por iteração; o ponto exato do overflow é
 * localizado depois por varredura regressiva. O valor foi preservado (20); medições em navegador
 * (passos 10/20/40) produziram quebras idênticas, de modo que ele afeta custo, não resultado.
 */
const SCAN_STRIDE = 20;

/** Código de diagnóstico emitido quando o laço termina antes de alcançar o fim do documento. */
export const LAYOUT_ITERATION_LIMIT_CODE = 'LAYOUT_ITERATION_LIMIT';

/** Código de diagnóstico emitido quando coordenadas {0,0,0,0} degeneradas não possuem vizinho recuperável. */
export const LAYOUT_DEGENERATE_COORDS_CODE = 'LAYOUT_DEGENERATE_COORDS';

/** Código de diagnóstico emitido quando o limite de passes de convergência é atingido com layout ainda em mutação. */
export const LAYOUT_CONVERGENCE_LIMIT_CODE = 'LAYOUT_CONVERGENCE_LIMIT';

/** Limite máximo de passes internos por ciclo de paginação antes de declarar limite de convergência. */
export const MAX_CONVERGENCE_PASSES = 3;

const CONVERGENCE_STATE_SYMBOL = Symbol.for('@jhonny_bcastro/document-editor/convergence-state');

type ConvergencePassOutcome = 'aborted' | 'unchanged' | 'changed';

type CoordsRectLike = {
    top: number;
    bottom?: number;
    left?: number;
    right?: number;
};

/**
 * Identifica retângulos degenerados `{ top: 0, right: 0, bottom: 0, left: 0 }` (típicos de
 * espaços colapsados sob CSS sem pré-quebra ou nós sem caixa renderizada).
 * Preserva coordenadas legítimas com `top === 0` que possuam extensão física ou offset
 * (`bottom !== 0 || left !== 0 || right !== 0`).
 */
function hasTabularAncestor(doc: any, tablePos: number): boolean {
    const $tablePos = doc.resolve(tablePos);
    for (let d = $tablePos.depth; d > 0; d--) {
        const ancName = $tablePos.node(d).type.name;
        if (ancName === 'table' || ancName === 'tableRow' || ancName === 'tableCell' || ancName === 'tableHeader') {
            return true;
        }
    }
    return false;
}

function isFlatParagraphCell(cellNode: any, admittedMarks?: ReadonlySet<string>): boolean {
    if (!cellNode || cellNode.type.name !== 'tableCell') return false;
    const colspan = cellNode.attrs?.colspan ?? 1;
    const rowspan = cellNode.attrs?.rowspan ?? 1;
    if (colspan !== 1 || rowspan !== 1 || cellNode.childCount < 1) return false;

    for (let i = 0; i < cellNode.childCount; i++) {
        const child = cellNode.child(i);
        if (child.type.name !== 'paragraph' || !child.isTextblock) {
            return false;
        }
        for (let j = 0; j < child.childCount; j++) {
            const inlineNode = child.child(j);
            if (!inlineNode.isText) {
                return false;
            }
            if (admittedMarks && inlineNode.marks && inlineNode.marks.length > 0) {
                for (let m = 0; m < inlineNode.marks.length; m++) {
                    if (!admittedMarks.has(inlineNode.marks[m].type.name)) {
                        return false;
                    }
                }
            }
        }
    }
    return true;
}

function resolveTableDomElement(rawDom: HTMLElement | null): HTMLElement | null {
    if (!rawDom || rawDom.nodeType !== 1) return null;
    if (rawDom.tagName === 'TABLE') return rawDom;
    return (rawDom.querySelector('table') as HTMLElement | null) ?? rawDom;
}

function isDegenerateZeroRect(coords: CoordsRectLike | null | undefined): boolean {
    if (!coords || typeof coords.top !== 'number') return false;
    return (
        coords.top === 0 &&
        coords.bottom === 0 &&
        coords.left === 0 &&
        coords.right === 0
    );
}

function validateStructuralDecoration(deco: { from: number; to?: number; spec: any }, docSize: number): void {
    if (typeof deco.from !== 'number' || !Number.isFinite(deco.from) || deco.from < 0 || deco.from > docSize) {
        throw new PaginationCorruptedSpecError(deco.from, `Carrier estrutural com posição from inválida: ${deco.from}`);
    }
    if (deco.to !== undefined && (typeof deco.to !== 'number' || !Number.isFinite(deco.to) || deco.to < deco.from || deco.to > docSize)) {
        throw new PaginationCorruptedSpecError(deco.from, `Carrier estrutural com posição to inválida: ${deco.to}`);
    }
    const spec = deco.spec;
    if (!spec || typeof spec !== 'object') {
        throw new PaginationCorruptedSpecError(deco.from, `Carrier estrutural com spec corrompido.`);
    }
    const disp = spec.effectiveDisplacement;
    if (typeof disp !== 'number' || !Number.isFinite(disp) || disp < 0) {
        throw new PaginationCorruptedSpecError(deco.from, `Carrier estrutural com effectiveDisplacement corrompido: ${disp}`);
    }
    if (typeof spec.renderer !== 'string' || !CANONICAL_RENDERERS.has(spec.renderer)) {
        throw new PaginationCorruptedSpecError(deco.from, `Carrier estrutural com renderer obrigatório ausente ou inválido: ${spec.renderer}`);
    }
    if (spec.origin !== undefined && spec.origin !== 'automatic' && spec.origin !== 'manual') {
        throw new PaginationCorruptedSpecError(deco.from, `Carrier estrutural com origin inválida: ${spec.origin}`);
    }
    if (!isValidDenseStringArray(spec.reasons)) {
        throw new PaginationCorruptedSpecError(deco.from, `Carrier estrutural com reasons inválido (deve ser array denso de strings).`);
    }
}

function validatePolicyDecision(decision: any, docSize: number): void {
    if (!decision || typeof decision !== 'object') {
        throw new PaginationCorruptedSpecError(0, 'Decisão de política inválida (deve ser objeto não-nulo).');
    }
    if (typeof decision.pos !== 'number' || !Number.isFinite(decision.pos) || decision.pos < 0 || decision.pos > docSize) {
        throw new PaginationCorruptedSpecError(decision.pos ?? 0, `Decisão de política com posição inválida: ${decision.pos}`);
    }
    if (typeof decision.renderer !== 'string' || !CANONICAL_RENDERERS.has(decision.renderer)) {
        throw new PaginationCorruptedSpecError(decision.pos, `Decisão de política com renderer obrigatório ausente ou inválido: ${decision.renderer}`);
    }
    if (decision.origin !== undefined && decision.origin !== 'automatic' && decision.origin !== 'manual') {
        throw new PaginationCorruptedSpecError(decision.pos, `Decisão de política com origin inválida: ${decision.origin}`);
    }
    if (!isValidDenseStringArray(decision.reasons)) {
        throw new PaginationCorruptedSpecError(decision.pos, `Decisão de política com reasons inválido (deve ser array denso de strings).`);
    }
}


export class PaginationController {
    private view: EditorView;
    private layout: LayoutConfig;
    private isCalculating: boolean = false;
    private renderTimeout: any = null;
    private currentDecorations: DecorationSet = DecorationSet.empty;
    private decorationBridge?: PaginationDecorationBridge;
    private isDestroyed: boolean = false;
    private onLayoutStable?: (snapshot: LayoutSnapshot) => void;
    private stableListeners: Array<(snapshot: LayoutSnapshot) => void> = [];
    private revision: number = 0;
    private deferStableIfChanged: boolean = false;
    private inConvergenceCycle: boolean = false;
    private isFinalConvergencePass: boolean = false;
    private pendingCyclePublishedChanges: boolean = false;
    private lastPassOutcome: ConvergencePassOutcome = 'aborted';
    private currentCyclePasses: number = 0;
    private publicationInvalidationsInAttempt: number = 0;
    private publicationRecoveryExhausted: boolean = false;
    private manualBreakNodeName: string;
    private readonly visualMode: PaginationVisualMode;
    private cellOriginalBorderCache = new WeakMap<HTMLElement, CachedCellBorder>();
    private prevFragmentedCellSignature: string = '';

    constructor(view: EditorView, layout: LayoutConfig, onLayoutStable?: (snapshot: LayoutSnapshot) => void, manualBreakNodeName: string = 'pageBreak', visualMode: PaginationVisualMode = 'composed', decorationBridge?: PaginationDecorationBridge) {
        if (visualMode !== 'composed') {
            throw new TypeError('Invalid pagination visualMode: expected "composed".');
        }
        this.visualMode = 'composed';
        this.view = view;
        this.layout = layout;
        this.onLayoutStable = onLayoutStable;
        this.manualBreakNodeName = manualBreakNodeName;
        this.decorationBridge = decorationBridge;
    }

    public getLayout(): LayoutConfig {
        return this.layout;
    }

    public async whenLayoutStable(): Promise<LayoutSnapshot> {
        if (!this.isCalculating && !this.renderTimeout && this.view) {
            // Already stable (or at least no render pending)
            // Still we want to return a snapshot.
            // Let's force a render if we don't have a snapshot, but performLayout always emits.
            // Actually, if it's already stable, we should just return the current state,
            // but we don't store the snapshot. We can just schedule a render and wait for it.
        }
        return new Promise(resolve => {
            this.stableListeners.push(resolve);
            if (!this.isCalculating && !this.renderTimeout && !this.publicationRecoveryExhausted) {
                this.scheduleRender();
            }
        });
    }

    public setLayout(layout: LayoutConfig) {
        this.layout = layout;
        if (this.isDestroyed) return;
        this.publicationInvalidationsInAttempt = 0;
        this.publicationRecoveryExhausted = false;
        this.scheduleRender();
    }

    /**
     * Orçamento de iterações do laço de performLayout (proteção contra execução interminável).
     * O trabalho útil é ~ceil(docSize / SCAN_STRIDE) iterações; medido entre 1,05x e 1,11x disso
     * (parágrafos sintéticos até 367k posições, PE-M, PE-L; passos 10/20/40), incluindo as varreduras
     * repetidas após cada quebra. O orçamento usa 2x como margem sobre o máximo medido, mais uma folga
     * fixa para documentos minúsculos. Se for excedido, o resultado é parcial e é sinalizado por
     * diagnóstico LAYOUT_ITERATION_LIMIT (nunca silenciosamente).
     */
    private getIterationBudget(docSize: number): number {
        return 2 * Math.ceil(docSize / SCAN_STRIDE) + 100;
    }

    private getActiveDecorations(): DecorationSet {
        if (this.isDestroyed) {
            return DecorationSet.empty;
        }
        if (this.decorationBridge) {
            return this.decorationBridge.read(this.view);
        }
        return this.currentDecorations;
    }

    public getDecorations(): DecorationSet {
        return this.getActiveDecorations();
    }

    public notifyExternalDocumentChange() {
        if (this.isDestroyed) return;
        this.publicationInvalidationsInAttempt = 0;
        this.publicationRecoveryExhausted = false;
        this.scheduleRender();
    }

    public scheduleRender() {
        if (this.isDestroyed || this.publicationRecoveryExhausted) return;
        if (this.renderTimeout) clearTimeout(this.renderTimeout);
        this.renderTimeout = setTimeout(() => {
            this.renderTimeout = null;
            if (this.isDestroyed || this.publicationRecoveryExhausted) return;
            this.renderVirtualPages();
        }, 100);
    }

    public destroy() {
        this.isDestroyed = true;
        if (this.renderTimeout) {
            clearTimeout(this.renderTimeout);
            this.renderTimeout = null;
        }
        this.pendingCyclePublishedChanges = false;
        this.publicationInvalidationsInAttempt = 0;
        this.publicationRecoveryExhausted = false;
        this.currentDecorations = DecorationSet.empty;
    }

    private setInternalConvergenceState(converged: boolean, aborted: boolean, passes: number): void {
        Object.defineProperty(this, CONVERGENCE_STATE_SYMBOL, {
            value: { converged, aborted, passes },
            enumerable: false,
            configurable: true,
            writable: true,
        });
    }

    private renderVirtualPages() {
        if (this.isDestroyed || !this.view || this.isCalculating || this.publicationRecoveryExhausted) return;
        this.isCalculating = true;

        if (document.fonts && document.fonts.status === 'loading') {
            document.fonts.ready.then(() => {
                if (this.isDestroyed || this.publicationRecoveryExhausted) return;
                this.isCalculating = false;
                this.scheduleRender();
            });
            return;
        }

        requestAnimationFrame(() => {
            if (this.isDestroyed || this.publicationRecoveryExhausted) {
                this.isCalculating = false;
                return;
            }
            try {
                // Em transição estrutural ou remoção de widgets obsoletos no DOM, múltiplos passes
                // convergem o layout antes de emitir onLayoutStable / resolver whenLayoutStable.
                const maxPasses = MAX_CONVERGENCE_PASSES;
                this.inConvergenceCycle = true;
                let passesExecuted = 0;
                let converged = false;
                let aborted = false;
                try {
                    for (let pass = 0; pass < maxPasses; pass++) {
                        passesExecuted = pass + 1;
                        this.currentCyclePasses = passesExecuted;
                        this.lastPassOutcome = 'aborted';
                        this.isFinalConvergencePass = pass === maxPasses - 1;
                        this.deferStableIfChanged = !this.isFinalConvergencePass;
                        this.performLayout();
                        if (this.isDestroyed) {
                            aborted = true;
                            break;
                        }
                        if (this.lastPassOutcome === 'aborted') {
                            aborted = true;
                            break;
                        }
                        if (this.lastPassOutcome === 'unchanged') {
                            converged = true;
                            break;
                        }
                    }
                } catch (cycleError) {
                    aborted = true;
                    throw cycleError;
                } finally {
                    if (!this.isDestroyed) {
                        this.setInternalConvergenceState(converged, aborted, passesExecuted);
                    }
                    this.inConvergenceCycle = false;
                    this.isFinalConvergencePass = false;
                    this.deferStableIfChanged = false;
                    this.currentCyclePasses = 0;
                }
            } catch (e) {
                console.error("Error in PaginationController:", e);
            } finally {
                this.isCalculating = false;
            }
        });
    }

    private findEquivalentValidCoords(
        centerPos: number,
        minPos: number,
        maxPos: number,
        maxRadius: number,
        manualBreaks: readonly number[] = [],
        currentStructural: ReadonlyArray<{ from: number }> = [],
        expectedLineRect?: { top: number; bottom: number } | null,
        blockDom?: HTMLElement | null
    ): { pos: number; coords: CoordsRectLike } | { fatalNonFinite: { pos: number; top: any } } | null {
        const doc = this.view.state.doc;
        const docSize = doc.content.size;
        if (docSize <= 0) return null;

        const clampedCenter = Math.max(1, Math.min(docSize, centerPos));
        let centerRes;
        try {
            centerRes = doc.resolve(clampedCenter);
        } catch {
            return null;
        }
        // Posição no nível raiz (entre blocos) não pertence a nenhum bloco/textblock interno
        if (centerRes.depth === 0) {
            return null;
        }

        const blockStart = centerRes.start();
        const blockEnd = centerRes.end();
        let effectiveMin = Math.max(1, minPos, blockStart);
        let effectiveMax = Math.min(docSize, maxPos, blockEnd);

        // Nunca atravessar quebras manuais nem aceitar coordenadas dentro de uma quebra manual
        for (let i = 0; i < manualBreaks.length; i++) {
            const bPos = manualBreaks[i];
            const bNode = doc.nodeAt(bPos);
            const bSize = bNode ? bNode.nodeSize : 2;
            if (bPos <= clampedCenter && clampedCenter < bPos + bSize) {
                return null;
            }
            if (bPos + bSize <= clampedCenter) {
                effectiveMin = Math.max(effectiveMin, bPos + bSize);
            } else if (bPos >= clampedCenter) {
                effectiveMax = Math.min(effectiveMax, bPos - 1);
            }
        }

        // Nunca atravessar decorações estruturais (garante deslocamento cumulativo idêntico)
        for (let i = 0; i < currentStructural.length; i++) {
            const dFrom = currentStructural[i].from;
            if (dFrom === clampedCenter) {
                return null;
            }
            if (dFrom < clampedCenter) {
                effectiveMin = Math.max(effectiveMin, dFrom + 1);
            } else {
                effectiveMax = Math.min(effectiveMax, dFrom - 1);
            }
        }

        if (effectiveMax < effectiveMin) {
            return null;
        }

        const radius = Math.max(1, maxRadius);

        const hasSegmentBreakBetween = (a: number, b: number): boolean => {
            const lo = Math.min(a, b);
            const hi = Math.max(a, b);
            if (lo >= hi) return false;
            if (doc.textBetween(lo, hi, '\n', '\n').includes('\n')) return true;
            let hasLeafBreak = false;
            doc.nodesBetween(lo, hi, (node) => {
                if (node.isLeaf && !node.isText) {
                    hasLeafBreak = true;
                    return false;
                }
            });
            return hasLeafBreak;
        };

        const tryAt = (p: number): { status: 'valid'; coords: CoordsRectLike } | { status: 'fatal'; top: any } | null => {
            try {
                const candRes = doc.resolve(p);
                if (!candRes.sameParent(centerRes)) {
                    return null;
                }
                const c = this.view.coordsAtPos(p) as CoordsRectLike;
                if (typeof c?.top !== 'number' || !Number.isFinite(c.top)) {
                    return { status: 'fatal', top: c?.top };
                }
                if (isDegenerateZeroRect(c)) return null;
                return { status: 'valid', coords: c };
            } catch (e: any) {
                if (e instanceof PaginationCorruptedSpecError) {
                    throw e;
                }
                return null;
            }
        };

        let nearestForward: { pos: number; coords: CoordsRectLike; dist: number } | null = null;
        let nearestBackward: { pos: number; coords: CoordsRectLike; dist: number } | null = null;
        let forwardBlocked = false;
        let backwardBlocked = false;

        for (let offset = 1; offset <= radius; offset++) {
            if (!nearestForward && !forwardBlocked) {
                const forward = clampedCenter + offset;
                if (forward <= effectiveMax) {
                    if (hasSegmentBreakBetween(clampedCenter, forward)) {
                        forwardBlocked = true;
                    } else {
                        const res = tryAt(forward);
                        if (res?.status === 'fatal') return { fatalNonFinite: { pos: forward, top: res.top } };
                        if (res?.status === 'valid') nearestForward = { pos: forward, coords: res.coords, dist: offset };
                    }
                } else {
                    forwardBlocked = true;
                }
            }

            if (!nearestBackward && !backwardBlocked) {
                const backward = clampedCenter - offset;
                if (backward >= effectiveMin) {
                    if (hasSegmentBreakBetween(backward, clampedCenter)) {
                        backwardBlocked = true;
                    } else {
                        const res = tryAt(backward);
                        if (res?.status === 'fatal') return { fatalNonFinite: { pos: backward, top: res.top } };
                        if (res?.status === 'valid') nearestBackward = { pos: backward, coords: res.coords, dist: offset };
                    }
                } else {
                    backwardBlocked = true;
                }
            }

            if ((nearestForward || forwardBlocked) && (nearestBackward || backwardBlocked)) {
                break;
            }
        }

        const matchesExpected = (c: CoordsRectLike): boolean => {
            if (!expectedLineRect) return true;
            return c.top >= expectedLineRect.top - 2 && c.top <= expectedLineRect.bottom + 2;
        };

        const visualLines = (() => {
            let resolvedBlockDom = blockDom && blockDom.nodeType === 1 ? blockDom : null;
            if (!resolvedBlockDom && centerRes.depth > 0) {
                const blockBefore = centerRes.before(centerRes.depth);
                const rawBefore = this.view.nodeDOM(blockBefore);
                if (rawBefore && rawBefore.nodeType === 1 && rawBefore !== this.view.dom) {
                    resolvedBlockDom = rawBefore as HTMLElement;
                } else {
                    const rawStart = this.view.nodeDOM(blockStart);
                    if (rawStart) {
                        const cand = rawStart.nodeType === 1 ? rawStart : rawStart.parentElement;
                        if (cand && cand !== this.view.dom) {
                            resolvedBlockDom = cand as HTMLElement;
                        }
                    }
                }
            }
            return resolvedBlockDom ? getVisualLines(resolvedBlockDom) : [];
        })();

        const findVisualLineIdx = (c: CoordsRectLike): number => {
            if (visualLines.length === 0) return -1;
            const strictMatches: number[] = [];
            for (let i = 0; i < visualLines.length; i++) {
                const l = visualLines[i];
                const nextTop = i + 1 < visualLines.length ? visualLines[i + 1].top : Infinity;
                const upper = nextTop <= l.bottom ? nextTop : l.bottom;
                if (c.top >= l.top && (c.top < upper || (c.top <= l.bottom && nextTop > l.bottom))) {
                    strictMatches.push(i);
                }
            }
            if (strictMatches.length === 1) {
                return strictMatches[0];
            }
            if (strictMatches.length > 1) {
                const probeMid = typeof c.bottom === 'number' && Number.isFinite(c.bottom) && c.bottom > c.top
                    ? (c.top + c.bottom) / 2
                    : c.top;
                let bestIdx = strictMatches[0];
                let bestDist = Infinity;
                for (const idx of strictMatches) {
                    const l = visualLines[idx];
                    const dist = Math.abs(probeMid - (l.top + l.bottom) / 2);
                    if (dist < bestDist) {
                        bestDist = dist;
                        bestIdx = idx;
                    }
                }
                return bestIdx;
            }
            const fuzzyMatches: number[] = [];
            for (let i = 0; i < visualLines.length; i++) {
                const l = visualLines[i];
                if (
                    c.top >= l.top - 1 &&
                    c.top <= l.bottom + 1 &&
                    (typeof c.bottom !== 'number' || !Number.isFinite(c.bottom) || c.top < l.bottom || c.bottom <= l.bottom + 2)
                ) {
                    fuzzyMatches.push(i);
                }
            }
            return fuzzyMatches.length === 1 ? fuzzyMatches[0] : -1;
        };

        const sameVisualLine = (a: CoordsRectLike, b: CoordsRectLike): boolean => {
            if (visualLines.length > 0) {
                const idxA = findVisualLineIdx(a);
                const idxB = findVisualLineIdx(b);
                if (idxA === -1 || idxB === -1 || idxA !== idxB) {
                    return false;
                }
            }
            return Math.abs(a.top - b.top) <= 4;
        };

        if (expectedLineRect) {
            if (nearestForward && !matchesExpected(nearestForward.coords)) nearestForward = null;
            if (nearestBackward && !matchesExpected(nearestBackward.coords)) nearestBackward = null;
        }

        if (nearestForward && nearestBackward) {
            if (!sameVisualLine(nearestForward.coords, nearestBackward.coords)) {
                return null;
            }
            return nearestForward.dist <= nearestBackward.dist
                ? { pos: nearestForward.pos, coords: nearestForward.coords }
                : { pos: nearestBackward.pos, coords: nearestBackward.coords };
        }

        if (nearestBackward) {
            // Aceitar apenas borda final de espaços colapsados do bloco sem conteúdo visível posterior nem caracteres não brancos emprestados
            if (
                (visualLines.length === 0 || findVisualLineIdx(nearestBackward.coords) !== -1) &&
                !hasSegmentBreakBetween(nearestBackward.pos, clampedCenter) &&
                !hasSegmentBreakBetween(clampedCenter, blockEnd) &&
                doc.textBetween(clampedCenter, blockEnd, '\n', '\n').trim() === '' &&
                doc.textBetween(nearestBackward.pos, clampedCenter, '\n', '\n').trim().length === 0
            ) {
                return { pos: nearestBackward.pos, coords: nearestBackward.coords };
            }
            return null;
        }

        if (nearestForward) {
            // Aceitar apenas borda inicial de espaços colapsados do bloco sem conteúdo visível anterior nem caracteres não brancos emprestados
            if (
                (visualLines.length === 0 || findVisualLineIdx(nearestForward.coords) !== -1) &&
                !hasSegmentBreakBetween(blockStart, clampedCenter) &&
                !hasSegmentBreakBetween(clampedCenter, nearestForward.pos) &&
                doc.textBetween(blockStart, clampedCenter, '\n', '\n').trim() === '' &&
                doc.textBetween(clampedCenter, nearestForward.pos, '\n', '\n').trim().length === 0
            ) {
                return { pos: nearestForward.pos, coords: nearestForward.coords };
            }
            return null;
        }

        return null;
    }

    private performLayout() {
        this.lastPassOutcome = 'aborted';
        if (this.isDestroyed) return;
        const { height, marginTop, marginBottom, pageGap } = this.layout.page;
        if (
            typeof height !== 'number' || !Number.isFinite(height) ||
            typeof marginTop !== 'number' || !Number.isFinite(marginTop) ||
            typeof marginBottom !== 'number' || !Number.isFinite(marginBottom) ||
            typeof pageGap !== 'number' || !Number.isFinite(pageGap)
        ) {
            throw new Error('PaginationController: dimensões da página devem ser números finitos.');
        }

        const usableHeight = height - marginTop - marginBottom;
        const totalGapSize = marginBottom + pageGap + marginTop;

        if (!Number.isFinite(usableHeight) || usableHeight <= 0 || !Number.isFinite(totalGapSize) || totalGapSize < 0) {
            throw new Error(`PaginationController: dimensões inválidas de página (usableHeight=${usableHeight}, totalGapSize=${totalGapSize}).`);
        }

        const docSize = this.view.state.doc.content.size;
        const editorEl = this.view.dom as HTMLElement;
        const editorRect = editorEl.getBoundingClientRect();

        if (editorRect.width === 0 || editorRect.height === 0) {
            this.scheduleRender();
            return;
        }

        if (typeof editorRect.top !== 'number' || !Number.isFinite(editorRect.top)) {
            console.error("PaginationController: editorRect.top não-finito. Abortando rodada de layout.");
            return;
        }

        const startY = editorRect.top + marginTop;
        if (!Number.isFinite(startY)) {
            console.error("PaginationController: startY não-finito. Abortando rodada de layout.");
            return;
        }
        let targetNeutralY = startY + usableHeight; // T_1 = A + U
        if (!Number.isFinite(targetNeutralY)) {
            console.error("PaginationController: T_1 não-finito. Abortando rodada de layout.");
            return;
        }

        const initialDoc = this.view.state.doc;
        const initialInstalledSet = this.getActiveDecorations();

        // Protocolo: extrair e validar lista de decorações estruturais do conjunto realmente instalado
        const rawStructural = initialInstalledSet.find().filter(d => d.spec && d.spec.structural === true);

        for (let i = 0; i < rawStructural.length; i++) {
            const d = rawStructural[i];
            validateStructuralDecoration(d, docSize);
        }

        // Ordenar cópia por from e rejeitar duplicatas estruturais de posição como inconsistência
        const currentStructural = rawStructural.slice().sort((a, b) => a.from - b.from);
        for (let i = 1; i < currentStructural.length; i++) {
            if (currentStructural[i].from === currentStructural[i - 1].from) {
                throw new PaginationCorruptedSpecError(currentStructural[i].from, `Duplicata estrutural detectada na posição ${currentStructural[i].from}.`);
            }
        }

        // Acumulador usando a lista validada
        const getCumulativeDisplacement = (atPos: number): number => {
            let total = 0;
            for (let i = 0; i < currentStructural.length; i++) {
                const d = currentStructural[i];
                if (d.from >= atPos) break;

                const disp = d.spec.effectiveDisplacement;
                const nextTotal = total + disp;
                if (!Number.isFinite(nextTotal)) {
                    throw new PaginationCorruptedSpecError(d.from, `Estouro numérico no somatório cumulativo em pos=${atPos}.`);
                }
                total = nextTotal;
            }
            return total;
        };

        const breaks: BreakDecision[] = [];
        const diagnostics: LayoutDiagnostic[] = [];
        const visualLinesCache = new Map<HTMLElement, DOMRect[]>();
        const tableEntryTargets = new Map<number, number>();
        const intraparTableBreakMeta = new Map<number, { tableEnd: number; breaks: IntraparBreakRecord[] }>();

        const manualBreaks: number[] = [];
        this.view.state.doc.descendants((node, p) => {
            if (node.type.name === this.manualBreakNodeName) {
                manualBreaks.push(p);
            }
        });
        let nextManualIdx = 0;

        let pos = 0;
        let failsafe = 0;
        let blockedRegionStart = -1;
        let blockedRegionEnd = -1;
        const blockedRegions: Array<{ start: number; end: number; targetNeutralY: number; lastBreakPos: number }> = [];
        const getBlockedScanFloor = (target: number, lastBreak: number): number => {
            let floor = lastBreak;
            for (let i = 0; i < blockedRegions.length; i++) {
                const r = blockedRegions[i];
                if (Math.abs(r.targetNeutralY - target) < 0.01 && r.lastBreakPos === lastBreak && r.end > floor) {
                    floor = r.end;
                }
            }
            return floor;
        };
        let inDegenerateRegion = false;
        const iterationBudget = this.getIterationBudget(docSize);

        while (pos < docSize && failsafe < iterationBudget) {
            failsafe++;

            while (nextManualIdx < manualBreaks.length) {
                const bPos = manualBreaks[nextManualIdx];
                const bNode = this.view.state.doc.nodeAt(bPos);
                const bSize = bNode ? bNode.nodeSize : 2;
                if (pos > bPos + bSize - 1) {
                    nextManualIdx++;
                } else {
                    break;
                }
            }
            const nextManualPos = nextManualIdx < manualBreaks.length ? manualBreaks[nextManualIdx] : Infinity;
            const manualNode = nextManualPos !== Infinity ? this.view.state.doc.nodeAt(nextManualPos) : null;
            const manualNodeSize = manualNode ? manualNode.nodeSize : 2;

            const guardManualStep = (target: number): number => {
                if (nextManualPos !== Infinity && pos < nextManualPos && target >= nextManualPos) {
                    return Math.min(docSize, nextManualPos);
                }
                return target;
            };

            const advanceSafelyWithoutSkippingManual = (fromPos: number, stride = SCAN_STRIDE): number => {
                const safeFrom = Math.max(pos, fromPos);
                if (nextManualPos !== Infinity && pos < nextManualPos && safeFrom >= nextManualPos) {
                    return Math.min(docSize, nextManualPos);
                }
                const target = Math.min(docSize, Math.max(pos + 1, safeFrom + stride));
                return guardManualStep(target);
            };

            const atPendingManual =
                nextManualPos !== Infinity &&
                pos >= nextManualPos &&
                pos < nextManualPos + manualNodeSize;

            const emitManualBreakAtNeutralY = (manualNeutralY: number, forceAdvanceOnStale: boolean): 'emitted' | 'stale' | 'fatal' => {
                const difference = targetNeutralY - manualNeutralY;
                if (!Number.isFinite(difference)) {
                    console.error(`PaginationController: diferença T-n não-finita em quebra manual (pos=${nextManualPos}). Abortando rodada.`);
                    return 'fatal';
                }
                const spaceLeft = Math.max(0, difference);
                const effectiveDisplacement = totalGapSize + spaceLeft;
                const intermediate = targetNeutralY + usableHeight;
                const nextTarget = intermediate - spaceLeft;

                if (!Number.isFinite(spaceLeft) || !Number.isFinite(effectiveDisplacement) || !Number.isFinite(intermediate) || !Number.isFinite(nextTarget)) {
                    console.error(`PaginationController: derivação não-finita em quebra manual (pos=${nextManualPos}). Abortando rodada.`);
                    return 'fatal';
                }

                const decision: BreakDecision = {
                    status: 'accepted',
                    origin: 'manual',
                    pos: nextManualPos + manualNodeSize,
                    effectiveDisplacement,
                    reasons: ['manual_page_break'],
                    renderer: 'manual-spacer'
                };

                validatePolicyDecision(decision, docSize);
                const { isStale } = checkProgressRule(decision, breaks);
                if (!isStale) {
                    breaks.push(decision);
                    targetNeutralY = nextTarget;
                    pos = decision.pos;
                    nextManualIdx++;
                    return 'emitted';
                }
                if (forceAdvanceOnStale) {
                    pos = Math.max(pos + 1, nextManualPos + manualNodeSize);
                    nextManualIdx++;
                }
                return 'stale';
            };

            const emitPendingManualBreakInDegenerateRegion = (diagPos: number, emitDiagnostic: boolean): 'emitted' | 'stale' | 'fatal' => {
                if (emitDiagnostic && !inDegenerateRegion) {
                    inDegenerateRegion = true;
                    diagnostics.push({
                        code: LAYOUT_DEGENERATE_COORDS_CODE,
                        pos: diagPos,
                        message: `Coordenadas degeneradas {0,0,0,0} em quebra manual (pos=${nextManualPos}). Quebra manual preservada com fallback neutro sem inventar spaceLeft.`
                    });
                }
                const effectiveDisplacement = totalGapSize;
                const nextTarget = targetNeutralY + usableHeight;
                if (!Number.isFinite(effectiveDisplacement) || !Number.isFinite(nextTarget)) {
                    console.error(`PaginationController: derivação não-finita em quebra manual degenerada (pos=${nextManualPos}). Abortando rodada.`);
                    return 'fatal';
                }
                const decision: BreakDecision = {
                    status: 'accepted',
                    origin: 'manual',
                    pos: nextManualPos + manualNodeSize,
                    effectiveDisplacement,
                    reasons: ['manual_page_break'],
                    renderer: 'manual-spacer'
                };
                validatePolicyDecision(decision, docSize);
                const { isStale } = checkProgressRule(decision, breaks);
                if (!isStale) {
                    breaks.push(decision);
                    targetNeutralY = nextTarget;
                    pos = decision.pos;
                    nextManualIdx++;
                    return 'emitted';
                }
                pos = Math.max(pos + 1, nextManualPos + manualNodeSize);
                nextManualIdx++;
                return 'stale';
            };

            if (pos >= blockedRegionStart && pos <= blockedRegionEnd && blockedRegionEnd !== -1) {
                if (atPendingManual) {
                    const manualProbePos = Math.max(1, pos);
                    let manualCoordsPos = manualProbePos;
                    let manualCoords: CoordsRectLike | null = null;
                    try {
                        manualCoords = this.view.coordsAtPos(manualProbePos) as CoordsRectLike;
                    } catch {
                        manualCoords = null;
                    }
                    if (!manualCoords) {
                        const manualResult = emitPendingManualBreakInDegenerateRegion(manualProbePos, true);
                        if (manualResult === 'fatal') return;
                        continue;
                    }
                    if (typeof manualCoords.top !== 'number' || !Number.isFinite(manualCoords.top)) {
                        console.error(`PaginationController: coords.top não-finito em pos=${manualProbePos}. Abortando rodada.`);
                        return;
                    }
                    if (isDegenerateZeroRect(manualCoords)) {
                        const searchMin = Math.max(1, breaks.length > 0 ? breaks[breaks.length - 1].pos + 1 : 1);
                        const searchMax = Math.min(docSize, nextManualPos);
                        const recovered = this.findEquivalentValidCoords(
                            manualProbePos,
                            searchMin,
                            searchMax,
                            SCAN_STRIDE,
                            manualBreaks,
                            currentStructural
                        );
                        if (recovered && 'fatalNonFinite' in recovered) {
                            console.error(`PaginationController: coords.top não-finito em pos=${recovered.fatalNonFinite.pos}. Abortando rodada.`);
                            return;
                        }
                        if (!recovered) {
                            const manualResult = emitPendingManualBreakInDegenerateRegion(manualProbePos, true);
                            if (manualResult === 'fatal') return;
                            continue;
                        }
                        manualCoords = recovered.coords;
                        manualCoordsPos = recovered.pos;
                    }
                    inDegenerateRegion = false;
                    const manualDisp = getCumulativeDisplacement(manualCoordsPos);
                    const manualNeutralY = manualCoords.top - manualDisp;
                    if (!Number.isFinite(manualNeutralY)) {
                        console.error(`PaginationController: neutralY não-finito em pos=${manualCoordsPos}. Abortando rodada.`);
                        return;
                    }
                    const manualResult = emitManualBreakAtNeutralY(manualNeutralY, true);
                    if (manualResult === 'fatal') return;
                    continue;
                }
                pos = guardManualStep(Math.max(pos + 1, blockedRegionEnd + 1));
                continue;
            }

            const probePos = Math.max(1, pos);
            let coordsPos = probePos;
            let coords: CoordsRectLike;
            try {
                coords = this.view.coordsAtPos(probePos) as CoordsRectLike;
            } catch (e) {
                if (nextManualPos !== Infinity && pos >= nextManualPos && pos < nextManualPos + manualNodeSize) {
                    const manualResult = emitPendingManualBreakInDegenerateRegion(probePos, true);
                    if (manualResult === 'fatal') return;
                    continue;
                }
                pos = advanceSafelyWithoutSkippingManual(pos, SCAN_STRIDE);
                continue;
            }

            if (typeof coords.top !== 'number' || !Number.isFinite(coords.top)) {
                console.error(`PaginationController: coords.top não-finito em pos=${probePos}. Abortando rodada.`);
                return;
            }

            if (isDegenerateZeroRect(coords)) {
                const searchMin = Math.max(1, breaks.length > 0 ? breaks[breaks.length - 1].pos + 1 : 1);
                const searchMax = nextManualPos !== Infinity ? Math.min(docSize, nextManualPos) : docSize;
                const recovered = this.findEquivalentValidCoords(
                    probePos,
                    searchMin,
                    searchMax,
                    SCAN_STRIDE,
                    manualBreaks,
                    currentStructural
                );
                if (recovered && 'fatalNonFinite' in recovered) {
                    console.error(`PaginationController: coords.top não-finito em pos=${recovered.fatalNonFinite.pos}. Abortando rodada.`);
                    return;
                }
                if (!recovered) {
                    if (nextManualPos !== Infinity && pos >= nextManualPos && pos < nextManualPos + manualNodeSize) {
                        const manualResult = emitPendingManualBreakInDegenerateRegion(probePos, true);
                        if (manualResult === 'fatal') return;
                        continue;
                    }
                    if (!inDegenerateRegion) {
                        inDegenerateRegion = true;
                        diagnostics.push({
                            code: LAYOUT_DEGENERATE_COORDS_CODE,
                            pos: probePos,
                            message: `Coordenadas degeneradas {0,0,0,0} sem vizinho equivalente próximo a pos=${probePos}. Trecho ignorado sem quebra falsa.`
                        });
                    }
                    pos = advanceSafelyWithoutSkippingManual(pos, SCAN_STRIDE);
                    continue;
                }
                coords = recovered.coords;
                coordsPos = recovered.pos;
            }
            inDegenerateRegion = false;

            const cumulativeDisplacement = getCumulativeDisplacement(coordsPos);
            const neutralY = coords.top - cumulativeDisplacement;
            if (!Number.isFinite(neutralY)) {
                console.error(`PaginationController: neutralY não-finito em pos=${coordsPos}. Abortando rodada.`);
                return;
            }

            // Check if we hit the manual break
            if (atPendingManual && neutralY <= targetNeutralY) {
                const manualResult = emitManualBreakAtNeutralY(neutralY, false);
                if (manualResult === 'fatal') return;
                if (manualResult === 'emitted') continue;
            }

            if (neutralY > targetNeutralY) {
                const currentLastBreakPos = breaks.length > 0 ? breaks[breaks.length - 1].pos : 0;
                const scanMinFloor = getBlockedScanFloor(targetNeutralY, currentLastBreakPos);
                let exactPos = coordsPos;
                let exactNeutralY = neutralY;
                while (exactPos > scanMinFloor) {
                    try {
                        const exactCoords = this.view.coordsAtPos(exactPos) as CoordsRectLike;
                        if (typeof exactCoords.top !== 'number' || !Number.isFinite(exactCoords.top)) {
                            console.error(`PaginationController: exactCoords.top não-finito em exactPos=${exactPos}. Abortando.`);
                            return;
                        }
                        if (isDegenerateZeroRect(exactCoords)) {
                            exactPos--;
                            continue;
                        }
                        const exactDisp = getCumulativeDisplacement(exactPos);
                        exactNeutralY = exactCoords.top - exactDisp;
                        if (!Number.isFinite(exactNeutralY)) {
                            console.error(`PaginationController: exactNeutralY não-finito em exactPos=${exactPos}. Abortando.`);
                            return;
                        }
                        if (exactNeutralY <= targetNeutralY) break;
                        exactPos--;
                    } catch (e: any) {
                        if (e instanceof PaginationCorruptedSpecError) {
                            throw e; // Erro de integridade atravessa o catch sem ser disfarçado de coordenada
                        }
                        exactPos--;
                    }
                }

                // RET-01.3: When backward scan reaches scanMinFloor, explicitly measure scanMinFloor
                // (or the first non-degenerate position in [scanMinFloor, coordsPos]) so exactNeutralY
                // corresponds to exactPos rather than holding a stale coordinate from scanMinFloor + 1.
                if (exactPos <= scanMinFloor) {
                    let floorProbePos = Math.max(0, scanMinFloor);
                    let floorMeasured = false;
                    while (floorProbePos <= coordsPos) {
                        try {
                            const floorCoords = this.view.coordsAtPos(floorProbePos) as CoordsRectLike;
                            if (typeof floorCoords.top !== 'number' || !Number.isFinite(floorCoords.top)) {
                                console.error(`PaginationController: floorCoords.top não-finito em floorProbePos=${floorProbePos}. Abortando.`);
                                return;
                            }
                            if (isDegenerateZeroRect(floorCoords)) {
                                floorProbePos++;
                                continue;
                            }
                            const floorDisp = getCumulativeDisplacement(floorProbePos);
                            const floorNeutralY = floorCoords.top - floorDisp;
                            if (!Number.isFinite(floorNeutralY)) {
                                console.error(`PaginationController: floorNeutralY não-finito em floorProbePos=${floorProbePos}. Abortando.`);
                                return;
                            }
                            exactPos = floorProbePos;
                            exactNeutralY = floorNeutralY;
                            floorMeasured = true;
                            break;
                        } catch (e: any) {
                            if (e instanceof PaginationCorruptedSpecError) {
                                throw e;
                            }
                            floorProbePos++;
                        }
                    }
                    if (!floorMeasured) {
                        const unavailablePos = Math.max(0, scanMinFloor);
                        diagnostics.push({
                            code: LAYOUT_DEGENERATE_COORDS_CODE,
                            pos: unavailablePos,
                            message: `Coordenadas degeneradas ou indisponíveis no intervalo do piso [${unavailablePos}, ${coordsPos}]. Decisão ignorada sem reutilizar coordenada residual.`
                        });
                        if (atPendingManual) {
                            const manualResult = emitPendingManualBreakInDegenerateRegion(unavailablePos, false);
                            if (manualResult === 'fatal') return;
                            continue;
                        }
                        pos = advanceSafelyWithoutSkippingManual(Math.max(pos, coordsPos, unavailablePos), SCAN_STRIDE);
                        continue;
                    }
                }

                // RET-01.1 / RET-01.2: Never inject virtual capacity (targetNeutralY += usableHeight)
                // without a corresponding accepted break, displacement, and projected sheet.
                // If the scan stopped at an already-blocked region floor whose measured boundary
                // already exceeds targetNeutralY, resolve against the first admissible post-block
                // position under the real current targetNeutralY (or emit explicit partial closure if terminal).
                let resolvedExactPos = exactPos;
                if (
                    scanMinFloor > currentLastBreakPos &&
                    exactPos <= scanMinFloor &&
                    exactNeutralY > targetNeutralY &&
                    !atPendingManual
                ) {
                    if (scanMinFloor >= docSize) {
                        pos = docSize;
                        continue;
                    }
                    resolvedExactPos = Math.min(docSize, scanMinFloor + 1);
                }

                let exactRes = this.view.state.doc.resolve(resolvedExactPos);
                let candidate: BreakCandidate | null = null;

                let insideTableAtDepth = -1;
                for (let d = 1; d <= exactRes.depth; d++) {
                    if (exactRes.node(d).type.name === 'table') {
                        insideTableAtDepth = d;
                        break;
                    }
                }

                if (insideTableAtDepth > 0) {
                    const tablePos = exactRes.before(insideTableAtDepth);
                    const tableNode = exactRes.node(insideTableAtDepth);
                    const boundary = resolveTableStructuralPosition(this.view.state.doc, tablePos, tableNode, resolvedExactPos);

                    if (boundary.kind === 'table_closing') {
                        const closingFirstCell = findFirstTableCellPos(this.view.state.doc, tablePos, tableNode);
                        const closingMultiCellCandidate: BreakCandidate = {
                            kind: 'table',
                            exactPos: closingFirstCell ?? resolvedExactPos,
                            naturalPos: resolvedExactPos,
                            targetNeutralY,
                            tableNode,
                            tablePos,
                            map: TableMap.get(tableNode),
                            dom: this.view.nodeDOM(tablePos) as HTMLElement,
                            lastBreakPos: currentLastBreakPos
                        };
                        const closingBox =
                            tablePos > currentLastBreakPos &&
                            this.isEligibleFlatSingleRowMultiCellTable(closingMultiCellCandidate)
                                ? this.measureTableUnitBox(tablePos, targetNeutralY, usableHeight, getCumulativeDisplacement)
                                : null;
                        if (closingBox && closingBox.tableBottomNeutral > targetNeutralY + 0.5) {
                            candidate = closingMultiCellCandidate;
                        } else {
                            // TB-C01.2: Table itself fit at/before targetNeutralY; overflow belongs to post-table content.
                            if (boundary.tableEnd >= docSize) {
                                pos = advanceSafelyWithoutSkippingManual(Math.max(pos, coordsPos), SCAN_STRIDE);
                                continue;
                            }
                            const postStartPos = boundary.tableEnd;
                            const postInnerPos = Math.min(docSize, postStartPos + 1);
                            const postRes = this.view.state.doc.resolve(postInnerPos);
                            let postTableDepth = -1;
                            for (let d = 1; d <= postRes.depth; d++) {
                                if (postRes.node(d).type.name === 'table') {
                                    postTableDepth = d;
                                    break;
                                }
                            }
                            if (postTableDepth > 0) {
                                const nextTablePos = postRes.before(postTableDepth);
                                if (nextTablePos > currentLastBreakPos && nextTablePos > 0) {
                                    resolvedExactPos = nextTablePos;
                                    exactRes = this.view.state.doc.resolve(nextTablePos);
                                    insideTableAtDepth = -1;
                                } else {
                                    const nextTableNode = postRes.node(postTableDepth);
                                    const nextMap = TableMap.get(nextTableNode);
                                    const nextBoundary = resolveTableStructuralPosition(this.view.state.doc, nextTablePos, nextTableNode, postInnerPos);
                                    const firstCellPos = findFirstTableCellPos(this.view.state.doc, nextTablePos, nextTableNode);
                                    const nextExact = nextBoundary.kind === 'row_boundary' || nextBoundary.kind === 'cell'
                                        ? nextBoundary.cellPos
                                        : (firstCellPos ?? postInnerPos);
                                    candidate = {
                                        kind: 'table', exactPos: nextExact, naturalPos: nextExact, targetNeutralY,
                                        tableNode: nextTableNode, tablePos: nextTablePos, map: nextMap,
                                        dom: this.view.nodeDOM(nextTablePos) as HTMLElement,
                                        lastBreakPos: currentLastBreakPos
                                    };
                                }
                            } else {
                                resolvedExactPos = postInnerPos;
                                exactRes = postRes;
                                insideTableAtDepth = -1;
                            }
                        }
                    } else if (boundary.kind === 'row_boundary') {
                        const map = TableMap.get(tableNode);
                        candidate = {
                            kind: 'table', exactPos: boundary.cellPos, naturalPos: resolvedExactPos, targetNeutralY,
                            tableNode, tablePos, map,
                            dom: this.view.nodeDOM(tablePos) as HTMLElement,
                            lastBreakPos: currentLastBreakPos
                        };
                    } else if (boundary.kind === 'table_opening' && tablePos > currentLastBreakPos && tablePos > 0) {
                        resolvedExactPos = tablePos;
                        exactRes = this.view.state.doc.resolve(tablePos);
                        insideTableAtDepth = -1;
                    } else {
                        const map = TableMap.get(tableNode);
                        candidate = {
                            kind: 'table', exactPos: resolvedExactPos, naturalPos: resolvedExactPos, targetNeutralY,
                            tableNode, tablePos, map,
                            dom: this.view.nodeDOM(tablePos) as HTMLElement,
                            lastBreakPos: currentLastBreakPos
                        };
                    }
                }

                if (!candidate && insideTableAtDepth <= 0) {
                    const exactPosForLinear = resolvedExactPos;
                    const node = exactRes.parent;
                    const blockStart = exactRes.start();
                    const blockBefore = exactRes.depth > 0 ? exactRes.before(exactRes.depth) : null;

                    let dom: HTMLElement | null = null;
                    const rawBefore = blockBefore !== null ? this.view.nodeDOM(blockBefore) : null;
                    if (rawBefore && rawBefore.nodeType === 1) {
                        dom = rawBefore as HTMLElement;
                    } else {
                        const rawStart = this.view.nodeDOM(blockStart);
                        if (rawStart) {
                            dom = (rawStart.nodeType === 1 ? rawStart : rawStart.parentElement) as HTMLElement;
                        }
                    }
                    if (!dom || dom.nodeType !== 1) {
                        const domAt = this.view.domAtPos(blockStart);
                        if (domAt && domAt.node) {
                            dom = (domAt.node.nodeType === 1 ? domAt.node : domAt.node.parentElement) as HTMLElement;
                        }
                    }

                    let lines: DOMRect[] = [];
                    let K = 0;
                    const isParagraph = node.type.name === 'paragraph';

                    let hasHeadingBefore = false;
                    let headingPos = -1;
                    let headingNode = null;

                    if (isParagraph) {
                        const prevPos = Math.max(0, blockStart - 1);
                        const prevRes = this.view.state.doc.resolve(prevPos);
                        const prevNode = prevRes.nodeBefore;
                        if (prevNode && prevNode.type.name === 'heading') {
                            hasHeadingBefore = true;
                            headingPos = prevPos - prevNode.nodeSize;
                            headingNode = prevNode;
                        }
                    }

                    const candidateBlockEnd = blockStart + node.nodeSize - 2;

                    if (dom && dom.nodeType === 1 && node.isTextblock) {
                        lines = visualLinesCache.get(dom) || [];
                        if (lines.length === 0 && !visualLinesCache.has(dom)) {
                            const visualLines = getVisualLines(dom);
                            lines = visualLines.map(l => {
                                const unionRect = new DOMRect(
                                    Math.min(...l.rects.map(r => r.left)),
                                    l.top,
                                    Math.max(...l.rects.map(r => r.right)) - Math.min(...l.rects.map(r => r.left)),
                                    l.bottom - l.top
                                );
                                return unionRect;
                            });
                            visualLinesCache.set(dom, lines);
                        }

                        const exactProbePos = Math.max(1, exactPosForLinear);
                        let exactMeasuredPos = exactProbePos;
                        let exactCoords = this.view.coordsAtPos(exactProbePos) as CoordsRectLike;
                        if (typeof exactCoords.top !== 'number' || !Number.isFinite(exactCoords.top)) {
                            console.error(`PaginationController: exactCoords.top não-finito em exactPos=${exactProbePos}. Abortando.`);
                            return;
                        }
                        if (isDegenerateZeroRect(exactCoords)) {
                            const recoveredExact = this.findEquivalentValidCoords(
                                exactProbePos,
                                Math.max(1, blockStart),
                                Math.max(1, candidateBlockEnd),
                                SCAN_STRIDE,
                                manualBreaks,
                                currentStructural,
                                null,
                                dom
                            );
                            if (recoveredExact && 'fatalNonFinite' in recoveredExact) {
                                console.error(`PaginationController: exactCoords.top não-finito em exactPos=${recoveredExact.fatalNonFinite.pos}. Abortando.`);
                                return;
                            }
                            if (!recoveredExact) {
                                if (!inDegenerateRegion) {
                                    inDegenerateRegion = true;
                                    diagnostics.push({
                                        code: LAYOUT_DEGENERATE_COORDS_CODE,
                                        pos: exactProbePos,
                                        message: `Coordenadas degeneradas {0,0,0,0} irrecuperáveis em exactPos=${exactProbePos}. Seleção de linha K abortada; paginação da região afetada permaneceu incompleta.`
                                    });
                                }
                                if (atPendingManual) {
                                    const manualResult = emitPendingManualBreakInDegenerateRegion(exactProbePos, false);
                                    if (manualResult === 'fatal') return;
                                    continue;
                                }
                                pos = advanceSafelyWithoutSkippingManual(Math.max(pos, coordsPos), SCAN_STRIDE);
                                continue;
                            }
                            exactCoords = recoveredExact.coords;
                            exactMeasuredPos = recoveredExact.pos;
                        }

                        if (lines.length > 0) {
                            const exactMidY =
                                typeof exactCoords.bottom === 'number' && exactCoords.bottom > exactCoords.top
                                    ? (exactCoords.top + exactCoords.bottom) / 2
                                    : exactCoords.top;
                            let closestDist = Infinity;

                            for (let i = 0; i < lines.length; i++) {
                                const l = lines[i];
                                const midY = l.top + l.height / 2;
                                const dist = Math.abs(midY - exactMidY);
                                if (dist < closestDist) {
                                    closestDist = dist;
                                    K = i;
                                }
                            }

                            const exactDisp = getCumulativeDisplacement(exactMeasuredPos);
                            const lineNeutralBottom = lines[K].bottom - exactDisp;
                            const exactNeutralBottom =
                                typeof exactCoords.bottom === 'number' && exactCoords.bottom > exactCoords.top
                                    ? exactCoords.bottom - exactDisp
                                    : lineNeutralBottom;
                            const exactAtEmptyNewline =
                                exactPosForLinear < candidateBlockEnd &&
                                this.view.state.doc.textBetween(exactPosForLinear, exactPosForLinear + 1) === '\n' &&
                                (exactPosForLinear === blockStart || this.view.state.doc.textBetween(exactPosForLinear - 1, exactPosForLinear) === '\n') &&
                                exactNeutralBottom > targetNeutralY;
                            if (exactAtEmptyNewline) {
                                lines = [];
                            } else if (lineNeutralBottom > targetNeutralY) {
                                while (
                                    K > 0 &&
                                    (lines[K].top - lines[K - 1].bottom) <= totalGapSize * 0.5 &&
                                    (lines[K - 1].bottom - exactDisp) > targetNeutralY
                                ) {
                                    K--;
                                }
                            } else if (K + 1 < lines.length && exactPosForLinear < candidateBlockEnd) {
                                K = K + 1;
                            }
                        }
                    }

                    candidate = {
                        kind: 'linear', exactPos: exactPosForLinear, naturalPos: exactPosForLinear, targetNeutralY,
                        isParagraph, blockStart, blockEnd: candidateBlockEnd,
                        dom: dom || undefined, lines, naturalLineIndex: K, hasHeadingBefore, headingPos, headingNode,
                        lastBreakPos: currentLastBreakPos
                    };
                }

                if (!candidate) {
                    pos = advanceSafelyWithoutSkippingManual(pos, SCAN_STRIDE);
                    continue;
                }

                let decision: BreakDecision;
                if (candidate.kind === 'linear') {
                    decision = evaluateLinearPolicies(candidate, this.view, this.layout);
                } else {
                    decision = evaluateTablePolicies(candidate, this.view, this.layout);
                }

                // B-R2: Validar forma de posição/renderer/origin/reasons ao receber decisão de política,
                // antes de join ou normalização, inclusive no diagnóstico blocked
                validatePolicyDecision(decision, docSize);

                let pendingIntraparTablePos: number | null = null;
                let pendingTransportTablePos: number | null = null;

                if (decision.status === 'blocked') {
                    let resolvedIntrapar = false;
                    let overrideDiagMessage: string | null = null;
                    let effectiveLastBreakPos = currentLastBreakPos;

                    if (
                        candidate.kind === 'table' &&
                        decision.code === 'ROWSPAN_GROUP_EXCEEDS_PAGE' &&
                        candidate.tablePos !== undefined &&
                        candidate.tableNode &&
                        this.isEligibleFlatSingleCellTable(candidate)
                    ) {
                        const tableStart = candidate.tablePos;
                        const tableEnd = tableStart + candidate.tableNode.nodeSize;
                        const existingCellIntrapars = breaks.filter(
                            b => b.pos > tableStart && b.pos < tableEnd && b.reasons.includes('table_cell_intrapar_split')
                        ).length;
                        if (existingCellIntrapars === 0 && !tableEntryTargets.has(tableStart)) {
                            tableEntryTargets.set(tableStart, targetNeutralY);
                        }

                        const outcome = this.resolveIntraparCellBreak(
                            candidate,
                            currentStructural,
                            targetNeutralY,
                            currentLastBreakPos,
                            usableHeight,
                            existingCellIntrapars,
                            getCumulativeDisplacement
                        );

                        if (outcome.status === 'accepted') {
                            decision = outcome.decision;
                            resolvedIntrapar = true;
                            if (outcome.kind === 'transport') {
                                pendingTransportTablePos = tableStart;
                            } else {
                                pendingIntraparTablePos = tableStart;
                            }
                        } else if (outcome.status === 'limit_exceeded' || existingCellIntrapars > 0) {
                            // Rollback de quebras internas parciais da célula ao exceder limite ou falhar fragmentação posterior
                            for (let bi = breaks.length - 1; bi >= 0; bi--) {
                                if (breaks[bi].pos > tableStart && breaks[bi].pos < tableEnd && breaks[bi].reasons.includes('table_cell_intrapar_split')) {
                                    breaks.splice(bi, 1);
                                }
                            }
                            intraparTableBreakMeta.delete(tableStart);
                            const entryTarget = tableEntryTargets.get(tableStart);
                            if (entryTarget !== undefined) {
                                targetNeutralY = entryTarget;
                            }
                            effectiveLastBreakPos = breaks.length > 0 ? breaks[breaks.length - 1].pos : 0;
                            if (outcome.status === 'limit_exceeded') {
                                overrideDiagMessage = outcome.message;
                            }
                        }
                    } else if (
                        candidate.kind === 'table' &&
                        decision.code === 'ROWSPAN_GROUP_EXCEEDS_PAGE' &&
                        candidate.tablePos !== undefined &&
                        candidate.tableNode &&
                        this.isEligibleFlatSingleRowMultiCellTable(candidate)
                    ) {
                        const integralOutcome = this.resolveIntegralTableTransport(
                            candidate,
                            targetNeutralY,
                            currentLastBreakPos,
                            usableHeight,
                            getCumulativeDisplacement
                        );
                        if (integralOutcome.status === 'accepted') {
                            decision = integralOutcome.decision;
                            resolvedIntrapar = true;
                        }
                    }

                    if (!resolvedIntrapar) {
                        const alreadyBlockedTable =
                            candidate.kind === 'table' &&
                            blockedRegions.some(
                                r =>
                                    r.start === candidate.tablePos! &&
                                    r.end === candidate.tablePos! + candidate.tableNode.nodeSize &&
                                    Math.abs(r.targetNeutralY - targetNeutralY) < 0.01 &&
                                    r.lastBreakPos === effectiveLastBreakPos
                            );
                        if (!alreadyBlockedTable) {
                            diagnostics.push({
                                code: decision.code || 'BLOCKED',
                                pos: decision.pos,
                                message: overrideDiagMessage || decision.reasons.join(', ')
                            });
                        }

                        if (candidate.kind === 'table') {
                            blockedRegionStart = candidate.tablePos!;
                            blockedRegionEnd = candidate.tablePos! + candidate.tableNode.nodeSize;
                        } else {
                            blockedRegionStart = candidate.exactPos;
                            blockedRegionEnd = candidate.exactPos + 10;
                        }
                        blockedRegions.push({
                            start: blockedRegionStart,
                            end: blockedRegionEnd,
                            targetNeutralY,
                            lastBreakPos: effectiveLastBreakPos,
                        });
                        if (atPendingManual) {
                            const manualResult = emitManualBreakAtNeutralY(neutralY, true);
                            if (manualResult === 'fatal') return;
                            continue;
                        }
                        pos = guardManualStep(Math.max(pos + 1, blockedRegionEnd));
                        continue;
                    }
                }

                // ── Regra de Progresso (RET-02: compatibilidade estrita posição <-> renderer) ──
                const { isStale, lastBreakPos } = checkProgressRule(decision, breaks);
                if (isStale) {
                    if (candidate.kind === 'table') {
                        // R2-02: Recover stale table decision ONLY via policy-validated tableRow > lastBreakPos
                        // within the same table and before any pending manual break.
                        let recoveredPolicyDecision: BreakDecision | null = null;
                        let blockedPolicyDecision: BreakDecision | null = null;

                        if (candidate.tablePos !== undefined && candidate.tableNode) {
                            const nextCandidateRowPos = findNextAdmissibleTableRowPos(
                                this.view.state.doc,
                                candidate.tablePos,
                                candidate.tableNode,
                                lastBreakPos
                            );
                            if (nextCandidateRowPos !== null) {
                                const rowNode = this.view.state.doc.nodeAt(nextCandidateRowPos);
                                const rowFirstCell = rowNode
                                    ? findFirstTableCellPos(this.view.state.doc, nextCandidateRowPos, rowNode)
                                    : null;
                                if (rowFirstCell !== null) {
                                    const reevalCandidate: BreakCandidate = {
                                        ...candidate,
                                        exactPos: rowFirstCell,
                                        naturalPos: rowFirstCell,
                                    };
                                    const reevalDecision = evaluateTablePolicies(reevalCandidate, this.view, this.layout);
                                    validatePolicyDecision(reevalDecision, docSize);
                                    const respectsManualCeiling =
                                        nextManualPos === Infinity ||
                                        reevalDecision.pos <= nextManualPos;
                                    if (
                                        reevalDecision.status === 'accepted' &&
                                        reevalDecision.pos > lastBreakPos &&
                                        isAdmissibleTableRowBreakPos(this.view.state.doc, reevalDecision.pos)
                                    ) {
                                        if (respectsManualCeiling) {
                                            recoveredPolicyDecision = {
                                                ...reevalDecision,
                                                reasons: [...reevalDecision.reasons, 'stale_break_recovered_via_table_policy'],
                                            };
                                        } else {
                                            // MF-P04 / MF-ACC-02: Alternative crosses pending manual break;
                                            // abort automatic alternative and process/reach pending manual break first.
                                            if (atPendingManual) {
                                                const manualResult = emitManualBreakAtNeutralY(neutralY, true);
                                                if (manualResult === 'fatal') return;
                                                continue;
                                            }
                                            if (pos < nextManualPos) {
                                                pos = Math.min(docSize, nextManualPos);
                                                continue;
                                            }
                                            const manualResult = emitPendingManualBreakInDegenerateRegion(nextManualPos, false);
                                            if (manualResult === 'fatal') return;
                                            continue;
                                        }
                                    } else if (reevalDecision.status === 'blocked') {
                                        blockedPolicyDecision = reevalDecision;
                                    }
                                }
                            }
                        }

                        if (recoveredPolicyDecision) {
                            diagnostics.push({
                                code: 'STALE_BREAK',
                                pos: recoveredPolicyDecision.pos,
                                message: `Break decision at pos=${decision.pos} não avançou além da última quebra em ${lastBreakPos}. Recuperada sob política tabular para pos=${recoveredPolicyDecision.pos}.`
                            });
                            decision = recoveredPolicyDecision;
                        } else {
                            if (blockedPolicyDecision) {
                                diagnostics.push({
                                    code: blockedPolicyDecision.code || 'BLOCKED',
                                    pos: blockedPolicyDecision.pos,
                                    message: blockedPolicyDecision.reasons.join(', ')
                                });
                                if (candidate.tablePos !== undefined && candidate.tableNode) {
                                    const tableEnd = candidate.tablePos + candidate.tableNode.nodeSize;
                                    blockedRegions.push({
                                        start: candidate.tablePos,
                                        end: tableEnd,
                                        targetNeutralY,
                                        lastBreakPos,
                                    });
                                }
                            } else {
                                diagnostics.push({
                                    code: 'STALE_BREAK',
                                    pos,
                                    message: `Break decision at pos=${decision.pos} e exactPos=${candidate.exactPos} sem tableRow admissível pelas políticas além de ${lastBreakPos}. Avançando sem fabricar quebra.`
                                });
                            }
                            if (atPendingManual) {
                                const manualResult = emitManualBreakAtNeutralY(neutralY, true);
                                if (manualResult === 'fatal') return;
                                continue;
                            }
                            pos = guardManualStep(Math.max(pos + SCAN_STRIDE, lastBreakPos + 1));
                            continue;
                        }
                    } else if (candidate.exactPos > lastBreakPos) {
                        diagnostics.push({
                            code: 'STALE_BREAK',
                            pos: candidate.exactPos,
                            message: `Break decision at pos=${decision.pos} não avançou além da última quebra em ${lastBreakPos}. Recuperada para candidate.exactPos=${candidate.exactPos}.`
                        });
                        decision = {
                            status: 'accepted',
                            pos: candidate.exactPos,
                            effectiveDisplacement: 0,
                            reasons: [...decision.reasons, 'stale_break_recovered_to_exact_pos'],
                            renderer: 'linear-widget',
                            origin: 'automatic'
                        };
                    } else {
                        diagnostics.push({
                            code: 'STALE_BREAK',
                            pos,
                            message: `Break decision at pos=${decision.pos} e exactPos=${candidate.exactPos} não avançaram além de ${lastBreakPos}. Avançando forçadamente.`
                        });
                        if (atPendingManual) {
                            const manualResult = emitManualBreakAtNeutralY(neutralY, true);
                            if (manualResult === 'fatal') return;
                            continue;
                        }
                        pos = guardManualStep(Math.max(pos + SCAN_STRIDE, lastBreakPos + 1));
                        continue;
                    }
                }

                if (decision.renderer === 'table-row-spacer' && !isAdmissibleTableRowBreakPos(this.view.state.doc, decision.pos)) {
                    diagnostics.push({
                        code: 'STALE_BREAK',
                        pos: decision.pos,
                        message: `Decisão table-row-spacer em pos=${decision.pos} rejeitada por incompatibilidade estrutural com nó tableRow.`
                    });
                    if (atPendingManual) {
                        const manualResult = emitManualBreakAtNeutralY(neutralY, true);
                        if (manualResult === 'fatal') return;
                        continue;
                    }
                    pos = guardManualStep(Math.max(pos + SCAN_STRIDE, decision.pos + 1));
                    continue;
                }

                if (!decision.origin) {
                    decision.origin = 'automatic';
                }

                if (decision.pos < docSize && this.view.state.doc.textBetween(decision.pos, decision.pos + 1) === '\n') {
                    const nlProbePos = Math.max(1, decision.pos);
                    let nlCoordsPos = nlProbePos;
                    let nlCoords = this.view.coordsAtPos(nlProbePos) as CoordsRectLike;
                    if (typeof nlCoords.top !== 'number' || !Number.isFinite(nlCoords.top)) {
                        console.error(`PaginationController: nlCoords.top não-finito em pos=${decision.pos}. Abortando.`);
                        return;
                    }
                    if (isDegenerateZeroRect(nlCoords)) {
                        const floorPos = Math.max(1, breaks.length > 0 ? breaks[breaks.length - 1].pos + 1 : 1);
                        const recoveredNl = this.findEquivalentValidCoords(
                            nlProbePos,
                            floorPos,
                            docSize,
                            SCAN_STRIDE,
                            manualBreaks,
                            currentStructural,
                            null,
                            candidate.dom || null
                        );
                        if (recoveredNl && 'fatalNonFinite' in recoveredNl) {
                            console.error(`PaginationController: nlCoords.top não-finito em pos=${recoveredNl.fatalNonFinite.pos}. Abortando.`);
                            return;
                        }
                        if (!recoveredNl) {
                            diagnostics.push({
                                code: LAYOUT_DEGENERATE_COORDS_CODE,
                                pos: decision.pos,
                                message: `Coordenadas degeneradas {0,0,0,0} sem vizinho equivalente em fronteira \\n pos=${decision.pos}. Quebra ignorada sem inventar spaceLeft.`
                            });
                            if (atPendingManual) {
                                const manualResult = emitPendingManualBreakInDegenerateRegion(decision.pos, false);
                                if (manualResult === 'fatal') return;
                                continue;
                            }
                            pos = advanceSafelyWithoutSkippingManual(Math.max(pos, coordsPos, decision.pos), SCAN_STRIDE);
                            continue;
                        }
                        nlCoords = recoveredNl.coords;
                        nlCoordsPos = recoveredNl.pos;
                    }
                    const nlDisp = getCumulativeDisplacement(nlCoordsPos);
                    const prevChar = decision.pos > 0 ? this.view.state.doc.textBetween(decision.pos - 1, decision.pos) : '';
                    const isEmptyNewlineStart =
                        prevChar === '\n' ||
                        (candidate.kind === 'linear' && candidate.blockStart !== undefined && decision.pos === candidate.blockStart);
                    const nlCrossesTarget =
                        typeof nlCoords.bottom === 'number' &&
                        nlCoords.bottom > nlCoords.top &&
                        (nlCoords.bottom - nlDisp) > targetNeutralY &&
                        isEmptyNewlineStart;
                    if (!nlCrossesTarget) {
                        decision.pos++;
                    }
                }

                // Não permitir que uma decisão automática pendente ultrapasse uma obrigação manual ainda pendente
                if (nextManualPos !== Infinity && decision.pos > nextManualPos) {
                    if (atPendingManual) {
                        const manualResult = emitManualBreakAtNeutralY(neutralY, true);
                        if (manualResult === 'fatal') return;
                        continue;
                    }
                    if (pos < nextManualPos) {
                        pos = Math.min(docSize, nextManualPos);
                        continue;
                    }
                    const manualResult = emitPendingManualBreakInDegenerateRegion(nextManualPos, false);
                    if (manualResult === 'fatal') return;
                    continue;
                }

                const beforeProbePos = Math.max(1, decision.pos);
                let coordsBefore: CoordsRectLike = this.view.coordsAtPos(beforeProbePos) as CoordsRectLike;
                let measuredBeforePos = beforeProbePos;
                const isTableStartTransport = decision.reasons.includes('table_cell_start_transport');
                const isTableIntegralTransport = decision.reasons.includes('table_integral_transport');
                const isIntraparSplit = decision.reasons.includes('table_cell_intrapar_split');
                const decisionNode = isIntraparSplit ? this.view.state.doc.nodeAt(decision.pos) : null;
                const isIntracellInterblock = Boolean(isIntraparSplit && decisionNode && decisionNode.type.name === 'paragraph');

                if (isTableStartTransport || isTableIntegralTransport) {
                    const tableEl = resolveTableDomElement(this.view.nodeDOM(decision.pos) as HTMLElement | null);
                    if (tableEl) {
                        const tRect = tableEl.getBoundingClientRect();
                        if (tRect.height > 0 && Number.isFinite(tRect.top)) {
                            coordsBefore = { top: tRect.top, bottom: tRect.bottom, left: tRect.left, right: tRect.right };
                            measuredBeforePos = Math.min(docSize, decision.pos + 1);
                        }
                    }
                } else if (isIntracellInterblock) {
                    const paraDom = this.view.nodeDOM(decision.pos) as HTMLElement | null;
                    if (paraDom) {
                        const pLines = decisionNode!.content.size === 0 ? [] : getVisualLines(paraDom);
                        if (pLines.length > 0 && Number.isFinite(pLines[0].top)) {
                            coordsBefore = { top: pLines[0].top, bottom: pLines[0].bottom };
                        } else {
                            const pRect = paraDom.getBoundingClientRect();
                            if (pRect.height > 0 && Number.isFinite(pRect.top)) {
                                coordsBefore = { top: pRect.top, bottom: pRect.bottom, left: pRect.left, right: pRect.right };
                            }
                        }
                        measuredBeforePos = Math.min(docSize, decision.pos + 1);
                    }
                }

                if (typeof coordsBefore.top !== 'number' || !Number.isFinite(coordsBefore.top)) {
                    console.error(`PaginationController: coordsBefore.top não-finito em pos=${decision.pos}. Abortando.`);
                    return;
                }
                if (!isTableStartTransport && !isTableIntegralTransport && !isIntracellInterblock && isDegenerateZeroRect(coordsBefore)) {
                    const floorPos = Math.max(1, breaks.length > 0 ? breaks[breaks.length - 1].pos + 1 : 1);
                    const recoveredBefore = this.findEquivalentValidCoords(
                        beforeProbePos,
                        floorPos,
                        docSize,
                        SCAN_STRIDE,
                        manualBreaks,
                        currentStructural,
                        null,
                        candidate.dom || null
                    );
                    if (recoveredBefore && 'fatalNonFinite' in recoveredBefore) {
                        console.error(`PaginationController: coordsBefore.top não-finito em pos=${recoveredBefore.fatalNonFinite.pos}. Abortando.`);
                        return;
                    }
                    if (!recoveredBefore) {
                        diagnostics.push({
                            code: LAYOUT_DEGENERATE_COORDS_CODE,
                            pos: decision.pos,
                            message: `Coordenadas degeneradas {0,0,0,0} sem vizinho equivalente em decision.pos=${decision.pos}. Quebra ignorada sem inventar spaceLeft.`
                        });
                        if (nextManualPos !== Infinity && pos >= nextManualPos && pos < nextManualPos + manualNodeSize) {
                            const manualResult = emitPendingManualBreakInDegenerateRegion(decision.pos, false);
                            if (manualResult === 'fatal') return;
                            continue;
                        }
                        pos = advanceSafelyWithoutSkippingManual(Math.max(pos, coordsPos, decision.pos), SCAN_STRIDE);
                        continue;
                    }
                    coordsBefore = recoveredBefore.coords;
                    measuredBeforePos = recoveredBefore.pos;
                }
                let dispBefore = getCumulativeDisplacement(measuredBeforePos);
                if (
                    (candidate.kind === 'linear' && candidate.lines && candidate.lines.length > 0) ||
                    (isIntraparSplit && !isIntracellInterblock)
                ) {
                    const installedAtSamePos = currentStructural.find(
                        d => d.from === decision.pos && d.spec?.renderer !== 'table-row-spacer'
                    );
                    const coordsSpanHeight =
                        typeof coordsBefore.bottom === 'number' && coordsBefore.bottom > coordsBefore.top
                            ? coordsBefore.bottom - coordsBefore.top
                            : 0;
                    if (
                        installedAtSamePos &&
                        coordsSpanHeight < installedAtSamePos.spec.effectiveDisplacement * 0.5 &&
                        (coordsBefore.top - dispBefore) > targetNeutralY
                    ) {
                        dispBefore += installedAtSamePos.spec.effectiveDisplacement;
                    }
                }
                const breakNeutralY = coordsBefore.top - dispBefore;
                if (!Number.isFinite(breakNeutralY)) {
                    console.error(`PaginationController: breakNeutralY não-finito em pos=${decision.pos}. Abortando.`);
                    return;
                }
                const difference = targetNeutralY - breakNeutralY;
                if (!Number.isFinite(difference)) {
                    console.error(`PaginationController: diferença T-n não-finita em quebra aceita (pos=${decision.pos}). Abortando.`);
                    return;
                }
                const spaceLeft = Math.max(0, difference); // r_i = max(0, T_i - n_i)
                const effectiveDisplacement = totalGapSize + spaceLeft; // D_i = G + r_i
                const intermediate = targetNeutralY + usableHeight;
                const nextTarget = intermediate - spaceLeft; // T_{i+1} = T_i + U - r_i

                // Validação estrita antes de incorporar a quebra aceita
                if (!Number.isFinite(spaceLeft) || !Number.isFinite(effectiveDisplacement) || !Number.isFinite(intermediate) || !Number.isFinite(nextTarget)) {
                    console.error(`PaginationController: derivação não-finita em quebra aceita (pos=${decision.pos}). Abortando rodada.`);
                    return;
                }
                decision.effectiveDisplacement = effectiveDisplacement;

                breaks.push(decision);

                if (pendingTransportTablePos !== null) {
                    tableEntryTargets.set(pendingTransportTablePos, nextTarget);
                } else if (pendingIntraparTablePos !== null && candidate.tableNode) {
                    const tStart = pendingIntraparTablePos;
                    let meta = intraparTableBreakMeta.get(tStart);
                    if (!meta) {
                        meta = { tableEnd: tStart + candidate.tableNode.nodeSize, breaks: [] };
                        intraparTableBreakMeta.set(tStart, meta);
                    }
                    meta.breaks.push({
                        pos: decision.pos,
                        targetNeutralY,
                        spaceLeft,
                        disp: effectiveDisplacement,
                    });
                }

                targetNeutralY = nextTarget;
                // MF-P03: If automatic break landed exactly at nextManualPos (coincident boundary),
                // keep pos at nextManualPos so the next iteration processes the pending manual break
                // instead of advancing pos past [nextManualPos, nextManualPos + manualNodeSize - 1].
                pos = (nextManualPos !== Infinity && decision.pos === nextManualPos)
                    ? Math.min(docSize, nextManualPos)
                    : guardManualStep(decision.pos + 1);
                continue;
            }

            pos = advanceSafelyWithoutSkippingManual(pos, SCAN_STRIDE);
        }

        // O laço só termina com pos < docSize se o orçamento de iterações foi esgotado.
        // O resultado (quebras até pos) é publicado, mas explicitamente marcado como incompleto.
        if (pos < docSize) {
            diagnostics.push({
                code: LAYOUT_ITERATION_LIMIT_CODE,
                pos,
                message: `Paginação interrompida em pos=${pos} de ${docSize} após ${failsafe} iterações (orçamento ${iterationBudget}). O restante do documento NÃO foi paginado.`
            });
            console.warn(`PaginationController: ${LAYOUT_ITERATION_LIMIT_CODE} pos=${pos}/${docSize} iterações=${failsafe}`);
        }

        // Guarda de reentrância: verificar se doc ou conjunto instalado mudaram durante o laço
        if (this.view.state.doc !== initialDoc || this.getActiveDecorations() !== initialInstalledSet) {
            console.error("PaginationController: documento ou conjunto instalado foi modificado durante o cálculo do layout. Abortando publicação reentrante.");
            return;
        }

        // B-R2: Validar ambas as coleções antes do comparador e toda a lista nova antes da fábrica,
        // inclusive quando o resultado seria changed=false
        for (let i = 0; i < currentStructural.length; i++) {
            validateStructuralDecoration(currentStructural[i], docSize);
        }
        for (let i = 0; i < breaks.length; i++) {
            const b = breaks[i];
            validatePolicyDecision(b, docSize);
            const disp = b.effectiveDisplacement;
            if (typeof disp !== 'number' || !Number.isFinite(disp) || disp < 0) {
                throw new PaginationCorruptedSpecError(b.pos, `Carrier estrutural com effectiveDisplacement corrompido: ${disp}`);
            }
        }

        // Comparação canônica estável e ordenada por posição
        let changed = breaks.length !== currentStructural.length;
        if (!changed) {
            for (let i = 0; i < breaks.length; i++) {
                const b = breaks[i];
                const cur = currentStructural[i];
                const curSpec = cur.spec;

                if (b.pos !== cur.from ||
                    b.effectiveDisplacement !== curSpec.effectiveDisplacement ||
                    b.origin !== curSpec.origin ||
                    b.renderer !== curSpec.renderer) {
                    changed = true; break;
                }

                // B-R1: Sem fallback `reasons || []`. Coleções previamente validadas por comprimento e valor ordenado
                const bReasons = b.reasons;
                const curReasons = curSpec.reasons;
                if (bReasons.length !== curReasons.length) {
                    changed = true; break;
                }
                for (let rIdx = 0; rIdx < bReasons.length; rIdx++) {
                    if (bReasons[rIdx] !== curReasons[rIdx]) {
                        changed = true; break;
                    }
                }
                if (changed) break;
            }
        }

        const { decorations: cellVisualDecos, signature: cellFrameSignature } =
            intraparTableBreakMeta.size > 0
                ? this.buildFragmentedCellDecorations(intraparTableBreakMeta, totalGapSize, usableHeight, getCumulativeDisplacement)
                : { decorations: [] as Decoration[], signature: '' };

        if (cellFrameSignature !== this.prevFragmentedCellSignature) {
            changed = true;
        }

        if (changed) {
            this.prevFragmentedCellSignature = cellFrameSignature;
            const decos = [
                ...breaks.flatMap(b => createDecorationFromDecision(b, this.layout, totalGapSize, this.view.state.doc, this.visualMode)),
                ...cellVisualDecos,
            ];
            const newSet = DecorationSet.create(this.view.state.doc, decos);
            let publicationResult: PaginationPublicationResult | void;
            if (this.decorationBridge) {
                publicationResult = this.decorationBridge.publish(this.view, newSet, this.view.state.doc);
            } else {
                this.currentDecorations = newSet;
                this.view.dispatch(this.view.state.tr.setMeta('pagination', true));
            }
            if (this.isDestroyed) {
                throw new Error('PaginationController: controller was destroyed during layout publication.');
            }
            this.pendingCyclePublishedChanges = true;

            if (publicationResult && publicationResult.status === 'invalidated_by_doc_change') {
                this.publicationInvalidationsInAttempt += 1;
                this.lastPassOutcome = 'aborted';
                if (this.publicationInvalidationsInAttempt < MAX_CONVERGENCE_PASSES) {
                    this.scheduleRender();
                } else {
                    this.publicationRecoveryExhausted = true;
                    console.warn(
                        `${LAYOUT_CONVERGENCE_LIMIT_CODE}: publication repeatedly invalidated by concurrent document changes (${this.publicationInvalidationsInAttempt}/${MAX_CONVERGENCE_PASSES}); stopping controlled reschedule.`
                    );
                }
                return;
            }
        }

        if (this.isDestroyed) {
            return;
        }

        this.lastPassOutcome = changed ? 'changed' : 'unchanged';
        if (this.deferStableIfChanged && changed) {
            return;
        }

        // Estabilização efetivamente concluída (convergência ou passe final de estabilização parcial):
        // encerra a tentativa atual e reinicializa o orçamento de invalidações.
        this.publicationInvalidationsInAttempt = 0;
        this.publicationRecoveryExhausted = false;

        if (this.pendingCyclePublishedChanges) {
            this.revision++;
            this.pendingCyclePublishedChanges = false;
        }

        if (this.inConvergenceCycle && this.isFinalConvergencePass && changed) {
            this.setInternalConvergenceState(false, false, this.currentCyclePasses || MAX_CONVERGENCE_PASSES);
            const diagPos = breaks.length > 0 ? breaks[breaks.length - 1].pos : this.view.state.doc.content.size;
            const message = `PaginationController: layout did not converge within ${MAX_CONVERGENCE_PASSES} passes; snapshot emitted with partial stabilization.`;
            diagnostics.push({
                code: LAYOUT_CONVERGENCE_LIMIT_CODE,
                pos: diagPos,
                message,
            });
            console.warn(`${LAYOUT_CONVERGENCE_LIMIT_CODE} pos=${diagPos} passes=${MAX_CONVERGENCE_PASSES}: ${message}`);
        } else if (this.inConvergenceCycle) {
            this.setInternalConvergenceState(true, false, this.currentCyclePasses || 1);
        }

        const projections = calculatePageProjections(breaks, this.layout);

        const snapshot: LayoutSnapshot = {
            revision: this.revision,
            pages: projections,
            breaks,
            diagnostics
        };

        if (this.onLayoutStable) {
            this.onLayoutStable(snapshot);
        }

        const listeners = [...this.stableListeners];
        this.stableListeners = [];
        for (const listener of listeners) {
            listener(snapshot);
        }
    }

    private isEligibleFlatSingleCellTable(candidate: BreakCandidate): boolean {
        if (
            candidate.kind !== 'table' ||
            candidate.tablePos === undefined ||
            !candidate.tableNode ||
            !candidate.map ||
            candidate.map.width !== 1 ||
            candidate.map.height !== 1
        ) {
            return false;
        }
        // RC-02: Recusar tabelas aninhadas (qualquer ancestral tabular acima de tablePos)
        if (hasTabularAncestor(this.view.state.doc, candidate.tablePos)) {
            return false;
        }
        const tableNode = candidate.tableNode;
        if (tableNode.childCount !== 1) return false;
        const rowNode = tableNode.firstChild;
        if (!rowNode || rowNode.type.name !== 'tableRow' || rowNode.childCount !== 1) return false;
        return isFlatParagraphCell(rowNode.firstChild, ADMITTED_VISUAL_TEXT_MARKS);
    }

    private isEligibleFlatSingleRowMultiCellTable(candidate: BreakCandidate): boolean {
        if (
            candidate.kind !== 'table' ||
            candidate.tablePos === undefined ||
            !candidate.tableNode ||
            !candidate.map ||
            candidate.map.height !== 1 ||
            candidate.map.width < 2
        ) {
            return false;
        }
        if (hasTabularAncestor(this.view.state.doc, candidate.tablePos)) {
            return false;
        }
        const tableNode = candidate.tableNode;
        if (tableNode.childCount !== 1) return false;
        const rowNode = tableNode.firstChild;
        if (!rowNode || rowNode.type.name !== 'tableRow' || rowNode.childCount !== candidate.map.width || rowNode.childCount < 2) {
            return false;
        }
        for (let c = 0; c < rowNode.childCount; c++) {
            if (!isFlatParagraphCell(rowNode.child(c))) {
                return false;
            }
        }
        return true;
    }

    private measureTableUnitBox(
        tablePos: number,
        targetNeutralY: number,
        usableHeight: number,
        getCumulativeDisplacement: (atPos: number) => number
    ): {
        tableEl: HTMLElement;
        tableTopNeutral: number;
        tableBottomNeutral: number;
        tableHeightH: number;
        pageTopNeutral: number;
        residualR: number;
    } | null {
        const rawDom = this.view.nodeDOM(tablePos) as HTMLElement | null;
        const tableEl = resolveTableDomElement(rawDom);
        if (!tableEl) return null;

        const tRect = tableEl.getBoundingClientRect();
        if (
            !Number.isFinite(tRect.top) ||
            !Number.isFinite(tRect.bottom) ||
            !Number.isFinite(tRect.height) ||
            tRect.height <= 0 ||
            isDegenerateZeroRect(tRect)
        ) {
            return null;
        }

        const docSize = this.view.state.doc.content.size;
        const priorBeforeTable = getCumulativeDisplacement(Math.min(docSize, tablePos + 1));
        if (!Number.isFinite(priorBeforeTable)) return null;

        const tableTopNeutral = tRect.top - priorBeforeTable;
        const tableBottomNeutral = tRect.bottom - priorBeforeTable;
        const pageTopNeutral = targetNeutralY - usableHeight;
        const residualR = targetNeutralY - tableTopNeutral;
        if (
            !Number.isFinite(tableTopNeutral) ||
            !Number.isFinite(tableBottomNeutral) ||
            !Number.isFinite(pageTopNeutral) ||
            !Number.isFinite(residualR)
        ) {
            return null;
        }

        return {
            tableEl,
            tableTopNeutral,
            tableBottomNeutral,
            tableHeightH: tRect.height,
            pageTopNeutral,
            residualR,
        };
    }

    private resolveIntegralTableTransport(
        candidate: BreakCandidate,
        targetNeutralY: number,
        currentLastBreakPos: number,
        usableHeight: number,
        getCumulativeDisplacement: (atPos: number) => number
    ): { status: 'accepted'; decision: BreakDecision } | { status: 'none' } {
        const tablePos = candidate.tablePos!;
        if (tablePos <= 0 || tablePos <= currentLastBreakPos) {
            return { status: 'none' };
        }

        const box = this.measureTableUnitBox(tablePos, targetNeutralY, usableHeight, getCumulativeDisplacement);
        if (!box) {
            return { status: 'none' };
        }

        const { tableTopNeutral, tableHeightH, pageTopNeutral, residualR } = box;
        // Já no topo útil da folha atual: não repetir transporte
        if (tableTopNeutral <= pageTopNeutral + 1) {
            return { status: 'none' };
        }
        // Condição R < H <= U: precisa exceder o residual e caber integralmente em uma área útil
        if (tableHeightH <= Math.max(0, residualR) + 0.5 || tableHeightH > usableHeight) {
            return { status: 'none' };
        }

        return {
            status: 'accepted',
            decision: {
                status: 'accepted',
                pos: tablePos,
                effectiveDisplacement: 0,
                reasons: ['table_integral_transport'],
                renderer: 'linear-widget',
                origin: 'automatic',
            },
        };
    }

    private findFirstPosOnVisualLine(
        paraDom: HTMLElement,
        targetLine: { top: number; bottom: number }
    ): number | null {
        const walker = document.createTreeWalker(paraDom, NodeFilter.SHOW_TEXT, {
            acceptNode(n) {
                const parent = n.parentElement;
                if (parent && parent.closest('.page-break-widget')) return NodeFilter.FILTER_REJECT;
                return n.textContent && n.textContent.length > 0 ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
            }
        });
        let tn = walker.nextNode() as Text | null;
        const chRange = document.createRange();
        while (tn) {
            for (let ci = 0; ci < tn.length; ci++) {
                chRange.setStart(tn, ci);
                chRange.setEnd(tn, ci + 1);
                const rcs = chRange.getClientRects();
                for (let ri = 0; ri < rcs.length; ri++) {
                    const rc = rcs[ri];
                    if (rc.height <= 0) continue;
                    const mid = (rc.top + rc.bottom) / 2;
                    if (mid >= targetLine.top - 0.5 && mid <= targetLine.bottom + 0.5) {
                        return this.view.posAtDOM(tn, ci);
                    }
                }
            }
            tn = walker.nextNode() as Text | null;
        }
        return null;
    }

    private resolveIntraparCellBreak(
        candidate: BreakCandidate,
        currentStructural: readonly any[],
        targetNeutralY: number,
        currentLastBreakPos: number,
        usableHeight: number,
        existingCellIntrapars: number,
        getCumulativeDisplacement: (atPos: number) => number
    ):
        | { status: 'accepted'; kind: 'transport' | 'intracell'; decision: BreakDecision }
        | { status: 'limit_exceeded'; message: string }
        | { status: 'none' } {
        const tablePos = candidate.tablePos!;
        const tableNode = candidate.tableNode!;
        const cellNode = tableNode.firstChild?.firstChild;
        if (!cellNode) return { status: 'none' };

        const tableEnd = tablePos + tableNode.nodeSize;
        const installedIntrapars = currentStructural
            .filter(d => d.from > tablePos && d.from < tableEnd && d.spec?.reasons?.includes('table_cell_intrapar_split'))
            .sort((a, b) => a.from - b.from);

        let childPos = tablePos + 3;
        for (let childIdx = 0; childIdx < cellNode.childCount; childIdx++) {
            const child = cellNode.child(childIdx);
            const childSize = child.nodeSize;
            const childEnd = childPos + childSize;

            if (childEnd > currentLastBreakPos) {
                const paraDom = this.view.nodeDOM(childPos) as HTMLElement | null;
                if (paraDom) {
                    const lines = child.content.size === 0 ? [] : getVisualLines(paraDom);
                    // RC-01: Neutralizar integralmente todos os deslocamentos estruturais instalados até childPos
                    // (precedentes à tabela, transporte na entrada da tabela e splits intraparágrafo anteriores a childPos)
                    const priorDisplacementsSum = getCumulativeDisplacement(childPos + 1);
                    const installedInPara = installedIntrapars.filter(d => d.from > childPos && d.from < childEnd);
                    const spacerEls = Array.from(
                        paraDom.querySelectorAll('.page-break-widget[data-intrapar-spacer="true"]')
                    ) as HTMLElement[];
                    const spacerBottoms = spacerEls.map(el => el.getBoundingClientRect().bottom);

                    const getSubForLineTop = (lineTop: number): number => {
                        let sub = priorDisplacementsSum;
                        const count = Math.min(installedInPara.length, spacerBottoms.length);
                        for (let si = 0; si < count; si++) {
                            if (lineTop >= spacerBottoms[si] - 1) {
                                sub += installedInPara[si].spec.effectiveDisplacement;
                            }
                        }
                        return sub;
                    };

                    // Transporte admissível da tabela para a próxima área útil quando nem a 1ª unidade da célula cabe
                    if (childIdx === 0 && existingCellIntrapars === 0 && currentLastBreakPos < tablePos) {
                        let firstBottomNeutral = 0;
                        let firstHeight = 0;
                        let firstFound = false;
                        if (lines.length > 0) {
                            const l0 = lines[0];
                            firstBottomNeutral = l0.bottom - getSubForLineTop(l0.top);
                            firstHeight = l0.bottom - l0.top;
                            firstFound = true;
                        } else {
                            const pRect = paraDom.getBoundingClientRect();
                            if (pRect.height > 0) {
                                firstBottomNeutral = pRect.bottom - getSubForLineTop(pRect.top);
                                firstHeight = pRect.height;
                                firstFound = true;
                            }
                        }
                        if (firstFound && firstBottomNeutral > targetNeutralY) {
                            const tableDom = this.view.nodeDOM(tablePos) as HTMLElement | null;
                            const priorBeforeTable = getCumulativeDisplacement(tablePos + 1);
                            const tableTopNeutral = tableDom
                                ? (tableDom.getBoundingClientRect().top - priorBeforeTable)
                                : (firstBottomNeutral - firstHeight);
                            const pageTopNeutral = targetNeutralY - usableHeight;
                            if (tableTopNeutral > pageTopNeutral + 1 && firstHeight <= usableHeight) {
                                return {
                                    status: 'accepted',
                                    kind: 'transport',
                                    decision: {
                                        status: 'accepted',
                                        pos: tablePos,
                                        effectiveDisplacement: 0,
                                        reasons: ['table_cell_start_transport'],
                                        renderer: 'linear-widget',
                                        origin: 'automatic',
                                    }
                                };
                            }
                            return { status: 'none' };
                        }
                    }

                    if (lines.length === 0) {
                        // Parágrafo vazio (ou sem conteúdo de texto medido)
                        const pRect = paraDom.getBoundingClientRect();
                        if (pRect.height > 0) {
                            const sub = getSubForLineTop(pRect.top);
                            const neutralBottom = pRect.bottom - sub;
                            if (neutralBottom > targetNeutralY) {
                                if (childIdx > 0 && childPos > currentLastBreakPos) {
                                    if (existingCellIntrapars >= MAX_INTRAPAR_BREAKS_PER_CELL) {
                                        return {
                                            status: 'limit_exceeded',
                                            message: `Célula 1x1 excedeu o limite de ${MAX_INTRAPAR_BREAKS_PER_CELL} fronteiras internas (até 3 áreas úteis).`
                                        };
                                    }
                                    return {
                                        status: 'accepted',
                                        kind: 'intracell',
                                        decision: {
                                            status: 'accepted',
                                            pos: childPos,
                                            effectiveDisplacement: 0,
                                            reasons: ['table_cell_intrapar_split'],
                                            renderer: 'linear-widget',
                                            origin: 'automatic',
                                        }
                                    };
                                }
                                return { status: 'none' };
                            }
                        }
                    } else {
                        let extraTdBottom = 0;
                        if (childIdx === cellNode.childCount - 1) {
                            const cellDom = this.view.nodeDOM(tablePos + 2) as HTMLElement | null;
                            if (cellDom) {
                                const tdBottom = cellDom.getBoundingClientRect().bottom;
                                const lastTextBottom = lines[lines.length - 1].bottom;
                                if (Number.isFinite(tdBottom) && Number.isFinite(lastTextBottom) && tdBottom > lastTextBottom) {
                                    extraTdBottom = tdBottom - lastTextBottom;
                                }
                            }
                        }

                        let lastFittingIdx = -1;
                        for (let li = 0; li < lines.length; li++) {
                            const l = lines[li];
                            const effectiveExtra = li === lines.length - 1 ? extraTdBottom : 0;
                            const neutralBottom = (l.bottom + effectiveExtra) - getSubForLineTop(l.top);
                            if (neutralBottom <= targetNeutralY) {
                                lastFittingIdx = li;
                            } else {
                                break;
                            }
                        }

                        if (lastFittingIdx === -1) {
                            if (childIdx > 0 && childPos > currentLastBreakPos) {
                                if (existingCellIntrapars >= MAX_INTRAPAR_BREAKS_PER_CELL) {
                                    return {
                                        status: 'limit_exceeded',
                                        message: `Célula 1x1 excedeu o limite de ${MAX_INTRAPAR_BREAKS_PER_CELL} fronteiras internas (até 3 áreas úteis).`
                                    };
                                }
                                return {
                                    status: 'accepted',
                                    kind: 'intracell',
                                    decision: {
                                        status: 'accepted',
                                        pos: childPos,
                                        effectiveDisplacement: 0,
                                        reasons: ['table_cell_intrapar_split'],
                                        renderer: 'linear-widget',
                                        origin: 'automatic',
                                    }
                                };
                            }
                            return { status: 'none' };
                        }

                        if (lastFittingIdx >= 0 && lastFittingIdx + 1 < lines.length) {
                            const splitPos = this.findFirstPosOnVisualLine(paraDom, lines[lastFittingIdx + 1]);
                            if (splitPos !== null && splitPos > currentLastBreakPos) {
                                if (existingCellIntrapars >= MAX_INTRAPAR_BREAKS_PER_CELL) {
                                    return {
                                        status: 'limit_exceeded',
                                        message: `Célula 1x1 excedeu o limite de ${MAX_INTRAPAR_BREAKS_PER_CELL} fronteiras internas (até 3 áreas úteis).`
                                    };
                                }
                                return {
                                    status: 'accepted',
                                    kind: 'intracell',
                                    decision: {
                                        status: 'accepted',
                                        pos: splitPos,
                                        effectiveDisplacement: 0,
                                        reasons: ['table_cell_intrapar_split'],
                                        renderer: 'linear-widget',
                                        origin: 'automatic',
                                    }
                                };
                            }
                        }
                    }
                }
            }
            childPos += childSize;
        }
        return { status: 'none' };
    }

    private buildFragmentedCellDecorations(
        intraparTableBreakMeta: Map<number, { tableEnd: number; breaks: IntraparBreakRecord[] }>,
        totalGapSize: number,
        usableHeight: number,
        getCumulativeDisplacement: (atPos: number) => number
    ): { decorations: Decoration[]; signature: string } {
        const decorations: Decoration[] = [];
        const sigParts: string[] = [];
        const doc = this.view.state.doc;

        for (const [tablePos, meta] of intraparTableBreakMeta.entries()) {
            const cellBreaks = meta.breaks;
            if (cellBreaks.length === 0) continue;

            const cellPos = tablePos + 2;
            const cellNode = doc.nodeAt(cellPos);
            if (!cellNode || cellNode.type.name !== 'tableCell') continue;

            const cellDom = this.view.nodeDOM(cellPos) as HTMLElement | null;
            if (!cellDom) continue;

            const cs = window.getComputedStyle(cellDom);
            const topWidth = parseFloat(cs.borderTopWidth) || 0;
            const rightWidth = parseFloat(cs.borderRightWidth) || 0;
            const bottomWidth = parseFloat(cs.borderBottomWidth) || 0;
            const leftWidth = parseFloat(cs.borderLeftWidth) || 0;
            const topStyle = cs.borderTopStyle || 'none';
            const rightStyle = cs.borderRightStyle || 'none';
            const bottomStyle = cs.borderBottomStyle || 'none';
            const leftStyle = cs.borderLeftStyle || 'none';

            const isTransparentColor = (c: string | null | undefined): boolean =>
                !c || c === 'transparent' || c === 'rgba(0, 0, 0, 0)';

            const prevCached = this.cellOriginalBorderCache.get(cellDom);
            const isCurrentlyFragmented = cellDom.classList.contains('document-fragmented-cell');
            const computedColorsVisible =
                !isTransparentColor(cs.borderTopColor) ||
                !isTransparentColor(cs.borderRightColor) ||
                !isTransparentColor(cs.borderBottomColor) ||
                !isTransparentColor(cs.borderLeftColor);

            const cached: CachedCellBorder = (!prevCached || !isCurrentlyFragmented || computedColorsVisible)
                ? {
                    topWidth,
                    rightWidth,
                    bottomWidth,
                    leftWidth,
                    topStyle,
                    rightStyle,
                    bottomStyle,
                    leftStyle,
                    topColor: cs.borderTopColor || 'transparent',
                    rightColor: cs.borderRightColor || 'transparent',
                    bottomColor: cs.borderBottomColor || 'transparent',
                    leftColor: cs.borderLeftColor || 'transparent',
                }
                : {
                    ...prevCached,
                    topWidth,
                    rightWidth,
                    bottomWidth,
                    leftWidth,
                    topStyle,
                    rightStyle,
                    bottomStyle,
                    leftStyle,
                };
            this.cellOriginalBorderCache.set(cellDom, cached);

            const visibleEdges = [
                { w: cached.topWidth, s: cached.topStyle, c: cached.topColor },
                { w: cached.rightWidth, s: cached.rightStyle, c: cached.rightColor },
                { w: cached.bottomWidth, s: cached.bottomStyle, c: cached.bottomColor },
                { w: cached.leftWidth, s: cached.leftStyle, c: cached.leftColor },
            ].filter(e => e.w > 0 && e.s !== 'none' && !isTransparentColor(e.c));

            if (visibleEdges.length === 0) {
                continue;
            }
            const fallbackSplitColor = visibleEdges[0].c;
            const splitBottomColor = !isTransparentColor(cached.bottomColor) ? cached.bottomColor : fallbackSplitColor;
            const splitTopColor = !isTransparentColor(cached.topColor) ? cached.topColor : fallbackSplitColor;

            const tdRect = cellDom.getBoundingClientRect();
            const priorDispBeforeCell = getCumulativeDisplacement(cellPos);
            const tdTopScreen = tdRect.top;
            const tdTopNeutral = tdTopScreen - priorDispBeforeCell;
            const originY = tdTopScreen + cached.topWidth;

            const nodeDeco = Decoration.node(
                cellPos,
                cellPos + cellNode.nodeSize,
                { class: 'document-fragmented-cell' },
                { structural: false }
            );
            decorations.push(nodeDeco);

            const overlayRoot = document.createElement('div');
            overlayRoot.className = 'document-cell-fragment-overlay';
            overlayRoot.setAttribute('data-cell-fragments', String(cellBreaks.length + 1));
            overlayRoot.style.position = 'absolute';
            overlayRoot.style.top = '0';
            overlayRoot.style.left = '0';
            overlayRoot.style.width = '100%';
            overlayRoot.style.height = '100%';
            overlayRoot.style.pointerEvents = 'none';
            overlayRoot.style.userSelect = 'none';

            let accBeforeBreak = 0;
            const fragSpecs: string[] = [];

            // Fragmento 0 (entrada da célula até usableBottom_0)
            const firstBreak = cellBreaks[0];
            const firstBottomY = firstBreak.targetNeutralY + priorDispBeforeCell;
            const h0 = Math.max(0, firstBottomY - tdTopScreen);
            const frame0 = document.createElement('div');
            frame0.className = 'document-cell-fragment-frame';
            frame0.setAttribute('data-fragment-index', '0');
            frame0.style.top = `-${cached.topWidth}px`;
            frame0.style.left = `-${cached.leftWidth}px`;
            frame0.style.right = `-${cached.rightWidth}px`;
            frame0.style.height = `${h0}px`;
            frame0.style.borderTop = `${cached.topWidth}px ${cached.topStyle} ${cached.topColor}`;
            frame0.style.borderLeft = `${cached.leftWidth}px ${cached.leftStyle} ${cached.leftColor}`;
            frame0.style.borderRight = `${cached.rightWidth}px ${cached.rightStyle} ${cached.rightColor}`;
            frame0.style.borderBottom = `${Math.max(1, cached.bottomWidth)}px dashed ${splitBottomColor}`;
            overlayRoot.appendChild(frame0);
            fragSpecs.push(`0:${h0.toFixed(2)}`);

            // Fragmentos intermediários (quando houver >= 2 quebras internas)
            for (let bi = 1; bi < cellBreaks.length; bi++) {
                const prevB = cellBreaks[bi - 1];
                const curB = cellBreaks[bi];
                const fragTopScreenY = prevB.targetNeutralY + priorDispBeforeCell + accBeforeBreak + totalGapSize;
                accBeforeBreak += prevB.disp;
                const fragBottomScreenY = curB.targetNeutralY + priorDispBeforeCell + accBeforeBreak;
                const relTop = fragTopScreenY - originY;
                const fragHeight = Math.max(0, fragBottomScreenY - fragTopScreenY);
                const frameMid = document.createElement('div');
                frameMid.className = 'document-cell-fragment-frame';
                frameMid.setAttribute('data-fragment-index', String(bi));
                frameMid.style.top = `${relTop}px`;
                frameMid.style.left = `-${cached.leftWidth}px`;
                frameMid.style.right = `-${cached.rightWidth}px`;
                frameMid.style.height = `${fragHeight}px`;
                frameMid.style.borderTop = `${Math.max(1, cached.topWidth)}px dashed ${splitTopColor}`;
                frameMid.style.borderLeft = `${cached.leftWidth}px ${cached.leftStyle} ${cached.leftColor}`;
                frameMid.style.borderRight = `${cached.rightWidth}px ${cached.rightStyle} ${cached.rightColor}`;
                frameMid.style.borderBottom = `${Math.max(1, cached.bottomWidth)}px dashed ${splitBottomColor}`;
                overlayRoot.appendChild(frameMid);
                fragSpecs.push(`${bi}:${relTop.toFixed(2)}:${fragHeight.toFixed(2)}`);
            }

            // Último fragmento (ancorado até a borda inferior real do td via bottom)
            const lastBreak = cellBreaks[cellBreaks.length - 1];
            const lastTopScreenY = lastBreak.targetNeutralY + priorDispBeforeCell + accBeforeBreak + totalGapSize;
            const lastRelTop = lastTopScreenY - originY;
            const frameLast = document.createElement('div');
            frameLast.className = 'document-cell-fragment-frame';
            frameLast.setAttribute('data-fragment-index', String(cellBreaks.length));
            frameLast.style.top = `${lastRelTop}px`;
            frameLast.style.bottom = `-${cached.bottomWidth}px`;
            frameLast.style.left = `-${cached.leftWidth}px`;
            frameLast.style.right = `-${cached.rightWidth}px`;
            frameLast.style.borderTop = `${Math.max(1, cached.topWidth)}px dashed ${splitTopColor}`;
            frameLast.style.borderLeft = `${cached.leftWidth}px ${cached.leftStyle} ${cached.leftColor}`;
            frameLast.style.borderRight = `${cached.rightWidth}px ${cached.rightStyle} ${cached.rightColor}`;
            frameLast.style.borderBottom = `${cached.bottomWidth}px ${cached.bottomStyle} ${cached.bottomColor}`;
            overlayRoot.appendChild(frameLast);
            fragSpecs.push(`last:${lastRelTop.toFixed(2)}`);

            // Garantir que usableHeight/totalGapSize foram validados
            void usableHeight;

            const overlayDeco = Decoration.widget(
                cellPos + cellNode.nodeSize - 1,
                overlayRoot,
                { side: 1, ignoreSelection: true, structural: false } as any
            );
            decorations.push(overlayDeco);
            const borderSig = `${cached.topWidth}:${cached.rightWidth}:${cached.bottomWidth}:${cached.leftWidth}:${cached.topStyle}:${cached.rightStyle}:${cached.bottomStyle}:${cached.leftStyle}:${cached.topColor}:${cached.rightColor}:${cached.bottomColor}:${cached.leftColor}:g${totalGapSize.toFixed(2)}:p${priorDispBeforeCell.toFixed(2)}`;
            sigParts.push(`${cellPos}@${tdTopNeutral.toFixed(2)}{${borderSig}}[${fragSpecs.join(',')}]`);
        }

        return { decorations, signature: sigParts.join('|') };
    }
}
