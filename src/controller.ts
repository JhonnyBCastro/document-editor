// src/pagination/controller.ts
import { EditorView, Decoration, DecorationSet } from '@tiptap/pm/view';
import { TableMap } from '@tiptap/pm/tables';
import { BreakCandidate, BreakDecision, LayoutConfig, LayoutSnapshot, LayoutDiagnostic, PaginationVisualMode } from './types';
import { getVisualLines } from './measurement';
import {
    evaluateLinearPolicies,
    evaluateTablePolicies,
    checkProgressRule,
    resolveBlockLinePosition,
    resolveTableStructuralPosition,
    findFirstTableCellPos,
    isAdmissibleTableRowBreakPos,
    findNextAdmissibleTableRowPos,
} from './policies';
import { createDecorationFromDecision, createIntraparSpacerElement } from './decorations';
import { calculatePageProjections } from './projection';
import { createTextProbe } from './text-probe';
import {
    BlockedRegionRecord,
    BreakIncorporationSpec,
    CoordinatedCellSplit,
    CoordinatedRowBoundaryRecord,
    CoordinatedRowEvaluationRecord,
    CoordinatedRowMeta,
    OpenRowEvaluationRecord,
    PlanningContext,
    RefusedUnitContinuityRecord,
} from './planning-context';
import {
    CoordinatedIntrarowOutcome,
    CoordinatedRowTarget,
    IntraparCellOutcome,
    TabularAdapter,
    TabularBreakPlan,
    TabularCoordinator,
} from './tabular-coordinator';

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

interface TopLevelBlockInfo {
    index: number;
    start: number;
    end: number;
    isTable: boolean;
    hasTable: boolean;
    isTextblock: boolean;
    isManualBreak: boolean;
    isHeading: boolean;
}

interface DocStructureCache {
    manualBreaks: number[];
    docHasTables: boolean;
    blocks: TopLevelBlockInfo[];
}

interface BreakCheckpoint {
    decision: BreakDecision;
    targetNeutralYRel: number; // relativo a startY (invariante a scroll)
    resumePos: number;
    dependencyEnd: number;
    anchorBlockIdx: number;
    anchorBlockStart: number;
    anchorBlockTopRel: number;
    anchorBlockBottomRel: number;
}

interface PrefixCacheState {
    lastDoc: any;
    docSize: number;
    blockCount: number;
    layoutSignature: string;
    editorWidth: number;
    fontSignature: string;
    fontsStatus: string;
    fontsCount: number;
    dpr: number;
    converged: boolean;
    firstBlockTopRel: number;
    firstBlockBottomRel: number;
    lastBlockTopRel: number;
    lastBlockBottomRel: number;
    checkpoints: BreakCheckpoint[];
    dirtyStartPos: number;
    dirtyEndPos: number;
}

function findBlockIndexAtPos(blocks: readonly TopLevelBlockInfo[], pos: number): number {
    const len = blocks.length;
    if (len === 0) return -1;
    let lo = 0;
    let hi = len - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const b = blocks[mid];
        if (pos < b.start) {
            hi = mid - 1;
        } else if (pos >= b.end) {
            lo = mid + 1;
        } else {
            return mid;
        }
    }
    return Math.min(lo, len - 1);
}

function areBreakAndDecorationEqual(b: BreakDecision, cur: any): boolean {
    const curSpec = cur.spec;
    if (
        b.pos !== cur.from ||
        b.effectiveDisplacement !== curSpec.effectiveDisplacement ||
        b.origin !== curSpec.origin ||
        b.renderer !== curSpec.renderer
    ) {
        return false;
    }
    const bReasons = b.reasons;
    const curReasons = curSpec.reasons;
    if (bReasons.length !== curReasons.length) return false;
    for (let rIdx = 0; rIdx < bReasons.length; rIdx++) {
        if (bReasons[rIdx] !== curReasons[rIdx]) return false;
    }
    return true;
}

function cloneBreakDecision(b: BreakDecision): BreakDecision {
    return {
        ...b,
        reasons: [...b.reasons],
    };
}

function areReasonsEqual(a: readonly string[], b: readonly string[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return false;
    }
    return true;
}

function findCheckpointByMappedPos(
    checkpoints: readonly BreakCheckpoint[],
    targetPos: number,
    docDelta: number
): number {
    let lo = 0;
    let hi = checkpoints.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const mapped = checkpoints[mid].decision.pos + docDelta;
        if (mapped < targetPos) lo = mid + 1;
        else if (mapped > targetPos) hi = mid - 1;
        else return mid;
    }
    return -1;
}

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

function isFlatParagraphCell(
    cellNode: any,
    admittedMarks?: ReadonlySet<string>,
    options?: { allowHardBreak?: boolean }
): boolean {
    if (!cellNode || cellNode.type.name !== 'tableCell') return false;
    const colspan = cellNode.attrs?.colspan ?? 1;
    const rowspan = cellNode.attrs?.rowspan ?? 1;
    if (colspan !== 1 || rowspan !== 1 || cellNode.childCount < 1) return false;

    const allowHardBreak = Boolean(options?.allowHardBreak);
    for (let i = 0; i < cellNode.childCount; i++) {
        const child = cellNode.child(i);
        if (child.type.name !== 'paragraph' || !child.isTextblock) {
            return false;
        }
        for (let j = 0; j < child.childCount; j++) {
            const inlineNode = child.child(j);
            const isAdmittedInline =
                inlineNode.isText ||
                (allowHardBreak && inlineNode.type.name === 'hardBreak');
            if (!isAdmittedInline) {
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
    private lastRowEvaluationState: {
        rowEvaluations: CoordinatedRowEvaluationRecord[];
        openRowEvaluations: OpenRowEvaluationRecord[];
        refusedUnitContinuities: RefusedUnitContinuityRecord[];
        blockedRegions: BlockedRegionRecord[];
    } = {
        rowEvaluations: [],
        openRowEvaluations: [],
        refusedUnitContinuities: [],
        blockedRegions: [],
    };

    public getLastRowEvaluationState(): {
        rowEvaluations: CoordinatedRowEvaluationRecord[];
        openRowEvaluations: OpenRowEvaluationRecord[];
        refusedUnitContinuities: RefusedUnitContinuityRecord[];
        blockedRegions: BlockedRegionRecord[];
    } {
        return {
            rowEvaluations: this.lastRowEvaluationState.rowEvaluations.map(ev => ({ ...ev })),
            openRowEvaluations: this.lastRowEvaluationState.openRowEvaluations.map(o => ({ ...o })),
            refusedUnitContinuities: this.lastRowEvaluationState.refusedUnitContinuities.map(r => ({ ...r })),
            blockedRegions: this.lastRowEvaluationState.blockedRegions.map(b => ({ ...b })),
        };
    }
    private publicationInvalidationsInAttempt: number = 0;
    private publicationRecoveryExhausted: boolean = false;
    private manualBreakNodeName: string;
    private readonly visualMode: PaginationVisualMode;
    private cellOriginalBorderCache = new WeakMap<HTMLElement, CachedCellBorder>();
    private prevFragmentedCellSignature: string = '';
    private readonly tabularCoordinator = new TabularCoordinator();
    private docStructureCache = new WeakMap<object, DocStructureCache>();
    private prefixCache: PrefixCacheState | null = null;
    private lastPublishedLayoutSignature: string = '';
    private externalStyleDrift: boolean = false;
    private styleObserver: MutationObserver | null = null;
    private yieldResumeTimeout: any = null;
    private pendingRafId: number | null = null;
    private awaitingFontsReady: boolean = false;
    private activeCycleToken: number = 0;
    private activeConvergencePassesExecuted: number = 0;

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

        if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
            this.styleObserver = new MutationObserver((muts) => {
                for (let i = 0; i < muts.length; i++) {
                    const m = muts[i];
                    if (m.type === 'attributes' && m.target === this.view.dom) {
                        this.externalStyleDrift = true;
                        this.prefixCache = null;
                        break;
                    }
                    if (document.head && (m.target === document.head || document.head.contains(m.target))) {
                        this.externalStyleDrift = true;
                        this.prefixCache = null;
                        break;
                    }
                }
            });
            try {
                if (this.view?.dom) {
                    this.styleObserver.observe(this.view.dom, { attributes: true, attributeFilter: ['style'] });
                }
                if (document.head) {
                    this.styleObserver.observe(document.head, { childList: true, subtree: true, characterData: true });
                }
            } catch {
                // Ignora em ambientes sintéticos sem DOM completo
            }
        }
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
        this.prefixCache = null;
        if (this.isDestroyed) return;
        this.cancelYieldedConvergenceCycle();
        this.publicationInvalidationsInAttempt = 0;
        this.publicationRecoveryExhausted = false;
        this.scheduleRender();
    }

    private cancelYieldedConvergenceCycle(): void {
        const hadPendingCycle = Boolean(this.yieldResumeTimeout || this.pendingRafId !== null || this.awaitingFontsReady);
        if (this.pendingRafId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(this.pendingRafId);
        }
        this.pendingRafId = null;
        this.awaitingFontsReady = false;
        if (this.yieldResumeTimeout) {
            clearTimeout(this.yieldResumeTimeout);
            this.yieldResumeTimeout = null;
        }
        if (hadPendingCycle) {
            this.activeCycleToken++;
            if (this.inConvergenceCycle && !this.isDestroyed) {
                this.setInternalConvergenceState(false, false, this.activeConvergencePassesExecuted);
            }
            this.inConvergenceCycle = false;
            this.isFinalConvergencePass = false;
            this.deferStableIfChanged = false;
            this.currentCyclePasses = 0;
            this.activeConvergencePassesExecuted = 0;
            this.isCalculating = false;
        }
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

    public notifyExternalDocumentChange(dirtyPos: number = 0, forceFullInvalidation: boolean = false) {
        if (this.isDestroyed) return;
        this.cancelYieldedConvergenceCycle();
        if (forceFullInvalidation) {
            this.prefixCache = null;
        } else if (this.prefixCache) {
            if (!this.prefixCache.converged) {
                this.prefixCache = null;
            } else {
                if (dirtyPos < this.prefixCache.dirtyStartPos) {
                    this.prefixCache.dirtyStartPos = dirtyPos;
                }
                this.prefixCache.dirtyEndPos = Math.max(this.prefixCache.dirtyEndPos, dirtyPos);
            }
        }
        this.publicationInvalidationsInAttempt = 0;
        this.publicationRecoveryExhausted = false;
        this.scheduleRender();
    }

    public scheduleRender() {
        if (this.isDestroyed || this.publicationRecoveryExhausted) return;
        this.cancelYieldedConvergenceCycle();
        if (this.renderTimeout) clearTimeout(this.renderTimeout);
        this.renderTimeout = setTimeout(() => {
            this.renderTimeout = null;
            if (this.isDestroyed || this.publicationRecoveryExhausted) return;
            this.renderVirtualPages();
        }, 100);
    }

    public destroy() {
        this.isDestroyed = true;
        this.prefixCache = null;
        this.activeCycleToken++;
        this.awaitingFontsReady = false;
        if (this.pendingRafId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(this.pendingRafId);
        }
        this.pendingRafId = null;
        if (this.renderTimeout) {
            clearTimeout(this.renderTimeout);
            this.renderTimeout = null;
        }
        if (this.yieldResumeTimeout) {
            clearTimeout(this.yieldResumeTimeout);
            this.yieldResumeTimeout = null;
        }
        if (this.styleObserver) {
            this.styleObserver.disconnect();
            this.styleObserver = null;
        }
        this.inConvergenceCycle = false;
        this.isFinalConvergencePass = false;
        this.deferStableIfChanged = false;
        this.currentCyclePasses = 0;
        this.activeConvergencePassesExecuted = 0;
        this.isCalculating = false;
        this.pendingCyclePublishedChanges = false;
        this.publicationInvalidationsInAttempt = 0;
        this.publicationRecoveryExhausted = false;
        this.currentDecorations = DecorationSet.empty;
    }

    private getDocStructure(doc: any): DocStructureCache {
        const cached = this.docStructureCache.get(doc);
        if (cached) return cached;

        const manualBreaks: number[] = [];
        let docHasTables = false;
        const blocks: TopLevelBlockInfo[] = [];
        const manualName = this.manualBreakNodeName;
        const manualIsInline = Boolean(doc.type?.schema?.nodes?.[manualName]?.isInline);

        let offset = 0;
        for (let i = 0; i < doc.childCount; i++) {
            const child = doc.child(i);
            const start = offset;
            const end = offset + child.nodeSize;
            const typeName = child.type.name;
            const isManualBreak = typeName === manualName;
            const isTable = typeName === 'table';
            const isHeading = typeName === 'heading';
            const isTextblock = Boolean(child.isTextblock);
            let hasTable = isTable;

            if (isManualBreak) {
                manualBreaks.push(start);
            } else if (isTable) {
                docHasTables = true;
                child.descendants((node: any, relPos: number) => {
                    if (node.type.name === manualName) {
                        manualBreaks.push(start + 1 + relPos);
                    }
                });
            } else if (!isTextblock || manualIsInline) {
                child.descendants((node: any, relPos: number) => {
                    if (node.type.name === manualName) {
                        manualBreaks.push(start + 1 + relPos);
                    } else if (node.type.name === 'table') {
                        docHasTables = true;
                        hasTable = true;
                    }
                });
            }
            blocks.push({ index: i, start, end, isTable, hasTable, isTextblock, isManualBreak, isHeading });
            offset = end;
        }

        const entry: DocStructureCache = { manualBreaks, docHasTables, blocks };
        this.docStructureCache.set(doc, entry);
        return entry;
    }

    private computeLayoutSignature(): string {
        const p = this.layout.page;
        const pol = this.layout.policies;
        return `${p.width}|${p.height}|${p.marginTop}|${p.marginRight}|${p.marginBottom}|${p.marginLeft}|${p.pageGap}|${pol.keepWithNext ? 1 : 0}|${pol.widowOrphan ? 1 : 0}|${pol.minLinesBeforeBreak}|${pol.minLinesAfterBreak}|${pol.keepWithNextMinLines}|${this.manualBreakNodeName}`;
    }

    private computeFontSignature(editorEl: HTMLElement): string {
        if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return '';
        const cs = window.getComputedStyle(editorEl);
        return `${cs.fontFamily}|${cs.fontSize}|${cs.lineHeight}|${cs.letterSpacing}|${cs.wordSpacing}|${cs.paddingLeft}|${cs.paddingRight}|${cs.paddingTop}|${cs.paddingBottom}`;
    }

    private measureTopLevelBlockRel(
        blockStart: number,
        blockEnd: number,
        docSize: number,
        startY: number,
        ctx: PlanningContext
    ): { topRel: number; bottomRel: number } | null {
        const dom = this.view.nodeDOM(blockStart) as HTMLElement | null;
        if (!dom || dom.nodeType !== 1 || !(dom.offsetHeight > 0)) return null;
        const rect = dom.getBoundingClientRect();
        if (
            !Number.isFinite(rect.top) ||
            !Number.isFinite(rect.bottom) ||
            rect.bottom <= rect.top ||
            isDegenerateZeroRect(rect)
        ) {
            return null;
        }
        const dispStart = ctx.getInstalledDisplacementBefore(Math.min(docSize, blockStart + 1));
        const dispEnd = ctx.getInstalledDisplacementBefore(Math.min(docSize, blockEnd));
        if (!Number.isFinite(dispStart) || !Number.isFinite(dispEnd)) return null;
        return {
            topRel: rect.top - dispStart - startY,
            bottomRel: rect.bottom - dispEnd - startY,
        };
    }

    private setInternalConvergenceState(converged: boolean, aborted: boolean, passes: number): void {
        Object.defineProperty(this, CONVERGENCE_STATE_SYMBOL, {
            value: { converged, aborted, passes },
            enumerable: false,
            configurable: true,
            writable: true,
        });
    }

    private finalizeConvergenceCycle(converged: boolean, aborted: boolean, passesExecuted: number): void {
        if (!this.isDestroyed) {
            this.setInternalConvergenceState(converged, aborted, passesExecuted);
        }
        this.inConvergenceCycle = false;
        this.isFinalConvergencePass = false;
        this.deferStableIfChanged = false;
        this.currentCyclePasses = 0;
        this.activeConvergencePassesExecuted = 0;
        this.isCalculating = false;
    }

    private executeConvergenceCycleFrom(startPassIdx: number, maxPasses: number, cycleStartMs: number, cycleToken: number = this.activeCycleToken): void {
        let passesExecuted = this.activeConvergencePassesExecuted;
        let converged = false;
        let aborted = false;
        try {
            for (let pass = startPassIdx; pass < maxPasses; pass++) {
                if (this.isDestroyed || cycleToken !== this.activeCycleToken) {
                    aborted = true;
                    break;
                }
                passesExecuted = pass + 1;
                this.activeConvergencePassesExecuted = passesExecuted;
                this.currentCyclePasses = passesExecuted;
                this.lastPassOutcome = 'aborted';
                this.isFinalConvergencePass = pass === maxPasses - 1;
                this.deferStableIfChanged = !this.isFinalConvergencePass;
                this.performLayout();
                if (this.isDestroyed || cycleToken !== this.activeCycleToken || this.lastPassOutcome === 'aborted') {
                    aborted = true;
                    break;
                }
                if (this.lastPassOutcome === 'unchanged') {
                    converged = true;
                    break;
                }
                // Cedência cooperativa condicionada entre passes mutantes para preservar responsividade de entrada
                const curDocSize = this.view?.state?.doc?.content?.size ?? 0;
                const elapsedMs = performance.now() - cycleStartMs;
                if (pass + 1 < maxPasses && curDocSize > 20000 && elapsedMs >= 12) {
                    this.yieldResumeTimeout = setTimeout(() => {
                        this.yieldResumeTimeout = null;
                        if (this.isDestroyed || !this.view || this.publicationRecoveryExhausted || cycleToken !== this.activeCycleToken) {
                            if (cycleToken === this.activeCycleToken) {
                                this.finalizeConvergenceCycle(false, true, this.activeConvergencePassesExecuted);
                            }
                            return;
                        }
                        this.executeConvergenceCycleFrom(pass + 1, maxPasses, cycleStartMs, cycleToken);
                    }, 0);
                    return;
                }
            }
        } catch (cycleError) {
            aborted = true;
            this.finalizeConvergenceCycle(false, true, passesExecuted);
            console.error("Error in PaginationController:", cycleError);
            return;
        }
        if (cycleToken === this.activeCycleToken) {
            this.finalizeConvergenceCycle(converged, aborted, passesExecuted);
        }
    }

    private renderVirtualPages() {
        if (this.isDestroyed || !this.view || this.isCalculating || this.publicationRecoveryExhausted) return;
        this.isCalculating = true;
        const cycleToken = this.activeCycleToken;

        if (document.fonts && document.fonts.status === 'loading') {
            this.awaitingFontsReady = true;
            document.fonts.ready.then(() => {
                if (this.isDestroyed || this.publicationRecoveryExhausted || cycleToken !== this.activeCycleToken) return;
                this.awaitingFontsReady = false;
                this.isCalculating = false;
                this.scheduleRender();
            });
            return;
        }

        this.pendingRafId = requestAnimationFrame(() => {
            this.pendingRafId = null;
            if (this.isDestroyed || this.publicationRecoveryExhausted || cycleToken !== this.activeCycleToken) {
                if (cycleToken === this.activeCycleToken) {
                    this.isCalculating = false;
                }
                return;
            }
            this.inConvergenceCycle = true;
            this.activeConvergencePassesExecuted = 0;
            this.executeConvergenceCycleFrom(0, MAX_CONVERGENCE_PASSES, performance.now(), cycleToken);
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
        const initialTargetNeutralY = startY + usableHeight; // T_1 = A + U
        if (!Number.isFinite(initialTargetNeutralY)) {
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

        const ctx = new PlanningContext({
            installedStructural: currentStructural,
            docSize,
            startY,
            usableHeight,
            totalGapSize,
            initialTargetNeutralY,
        });

        // Acumulador usando a lista validada de decorações já instaladas no DOM
        const getCumulativeDisplacement = (atPos: number): number => {
            const total = ctx.getInstalledDisplacementBefore(atPos);
            if (!Number.isFinite(total)) {
                throw new PaginationCorruptedSpecError(atPos, `Estouro numérico no somatório cumulativo em pos=${atPos}.`);
            }
            return total;
        };

        const breaks = ctx.breaks;
        const diagnostics: LayoutDiagnostic[] = [];
        const visualLinesCache = new Map<HTMLElement, DOMRect[]>();

        const hasRealCssLayout = typeof editorEl.offsetHeight === 'number' && editorEl.offsetHeight > 0;
        const docStruct = this.getDocStructure(initialDoc);
        const manualBreaks = docStruct.manualBreaks;
        const docHasTables = docStruct.docHasTables;
        const blocks = docStruct.blocks;
        let nextManualIdx = 0;

        let pos = 0;
        let failsafe = 0;
        let blockedRegionStart = -1;
        let blockedRegionEnd = -1;
        let inDegenerateRegion = false;
        let nextManualPos = Infinity;
        let manualNodeSize = 2;
        let atPendingManual = false;
        const iterationBudget = this.getIterationBudget(docSize);

        // ── Reaproveitamento verificado de prefixo e preparação de convergência de sufixo ──
        const layoutSignature = hasRealCssLayout ? this.computeLayoutSignature() : '';
        const fontSignature = hasRealCssLayout ? this.computeFontSignature(editorEl) : '';
        const fontsStatus = typeof document !== 'undefined' && document.fonts ? document.fonts.status : 'unknown';
        const fontsCount = typeof document !== 'undefined' && document.fonts ? document.fonts.size : 0;
        const dpr = typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number' ? window.devicePixelRatio : 1;
        const newCheckpoints: BreakCheckpoint[] = [];
        let canRecordCheckpoints = hasRealCssLayout && blocks.length > 0;
        let maxProbedPosSinceLastBreak = 0;

        let tailCache: PrefixCacheState | null = null;
        let tailDocDelta = 0;
        let tailBlockDelta = 0;
        let safeTailStartPos = Infinity;

        const hadExternalStyleDrift = this.externalStyleDrift;
        this.externalStyleDrift = false;
        // Reaproveitamento de planejamento (prefixo e sufixo) estritamente restrito a caches convergidos.
        if (hasRealCssLayout && this.prefixCache && this.prefixCache.converged && !hadExternalStyleDrift && blocks.length > 0) {
            const cache = this.prefixCache;
            const envMatches =
                cache.checkpoints.length > 0 &&
                cache.layoutSignature === layoutSignature &&
                Math.abs(cache.editorWidth - editorRect.width) <= 0.1 &&
                cache.fontSignature === fontSignature &&
                cache.fontsStatus === fontsStatus &&
                cache.fontsCount === fontsCount &&
                cache.dpr === dpr;

            if (envMatches) {
                let effectiveDirtyStart = cache.dirtyStartPos;
                let effectiveDirtyEndNew = cache.dirtyEndPos;

                if (initialDoc !== cache.lastDoc) {
                    const diffStart = cache.lastDoc?.content?.findDiffStart?.(initialDoc.content);
                    const diffEnd = cache.lastDoc?.content?.findDiffEnd?.(initialDoc.content);
                    if (diffStart === null) {
                        if (cache.dirtyStartPos === Infinity) {
                            effectiveDirtyStart = Infinity;
                            effectiveDirtyEndNew = -1;
                        }
                    } else if (typeof diffStart === 'number' && Number.isFinite(diffStart)) {
                        effectiveDirtyStart = Math.min(effectiveDirtyStart, diffStart);
                        const endFromDiff = diffEnd && typeof diffEnd.b === 'number' && Number.isFinite(diffEnd.b)
                            ? diffEnd.b
                            : docSize;
                        effectiveDirtyEndNew = Math.max(effectiveDirtyEndNew, endFromDiff, effectiveDirtyStart);
                    } else {
                        effectiveDirtyStart = 0;
                        effectiveDirtyEndNew = docSize;
                    }
                }

                // Preparar convergência de sufixo (Tail Convergence) somente quando a base em cache estava convergida
                if (cache.converged && effectiveDirtyEndNew < docSize) {
                    tailCache = cache;
                    tailDocDelta = docSize - cache.docSize;
                    tailBlockDelta = blocks.length - cache.blockCount;
                    if (effectiveDirtyEndNew < 0) {
                        safeTailStartPos = -1;
                    } else {
                        const endBlkIdx = findBlockIndexAtPos(blocks, Math.min(docSize - 1, effectiveDirtyEndNew));
                        if (endBlkIdx >= 0) {
                            safeTailStartPos = blocks[endBlkIdx].end;
                            if (blocks[endBlkIdx].isHeading && endBlkIdx + 1 < blocks.length) {
                                safeTailStartPos = blocks[endBlkIdx + 1].end;
                            }
                        } else {
                            safeTailStartPos = docSize;
                        }
                    }
                }

                if (effectiveDirtyStart > 0) {
                    // Determinar fronteira segura (início do bloco editado; recua 1 bloco se precedido por heading)
                    let safeBoundaryPos = docSize;
                    if (effectiveDirtyStart < docSize) {
                        const dirtyBlkIdx = findBlockIndexAtPos(blocks, effectiveDirtyStart);
                        if (dirtyBlkIdx >= 0) {
                            safeBoundaryPos = blocks[dirtyBlkIdx].start;
                            if (dirtyBlkIdx > 0 && blocks[dirtyBlkIdx - 1].isHeading) {
                                safeBoundaryPos = blocks[dirtyBlkIdx - 1].start;
                            }
                        } else {
                            safeBoundaryPos = 0;
                        }
                    }

                    // Maior k cujo dependencyEnd e resumePos precedem estritamente safeBoundaryPos
                    let k = -1;
                    const maxK = Math.min(cache.checkpoints.length, currentStructural.length) - 1;
                    for (let i = 0; i <= maxK; i++) {
                        const cp = cache.checkpoints[i];
                        if (cp.dependencyEnd >= safeBoundaryPos || cp.resumePos >= safeBoundaryPos) {
                            break;
                        }
                        if (!areBreakAndDecorationEqual(cp.decision, currentStructural[i])) {
                            break;
                        }
                        k = i;
                    }

                    // Spot-check geométrico O(1): bloco 0, ponto médio e bloco âncora de k
                    if (k >= 0) {
                        const b0 = this.measureTopLevelBlockRel(blocks[0].start, blocks[0].end, docSize, startY, ctx);
                        let geomOk = Boolean(
                            b0 &&
                            Math.abs(b0.topRel - cache.firstBlockTopRel) <= 0.1 &&
                            Math.abs(b0.bottomRel - cache.firstBlockBottomRel) <= 0.1
                        );
                        if (geomOk) {
                            const checkIndices = k >= 2 ? [k >> 1, k] : [k];
                            for (let ci = 0; ci < checkIndices.length; ci++) {
                                const cp = cache.checkpoints[checkIndices[ci]];
                                const blk = blocks[cp.anchorBlockIdx];
                                if (!blk || blk.start !== cp.anchorBlockStart) {
                                    geomOk = false;
                                    break;
                                }
                                const m = this.measureTopLevelBlockRel(blk.start, blk.end, docSize, startY, ctx);
                                if (
                                    !m ||
                                    Math.abs(m.topRel - cp.anchorBlockTopRel) > 0.1 ||
                                    Math.abs(m.bottomRel - cp.anchorBlockBottomRel) > 0.1
                                ) {
                                    geomOk = false;
                                    break;
                                }
                            }
                        }

                        if (geomOk) {
                            const reusedDecisions: BreakDecision[] = [];
                            for (let i = 0; i <= k; i++) {
                                const cp = cache.checkpoints[i];
                                reusedDecisions.push(cloneBreakDecision(cp.decision));
                                newCheckpoints.push(cp);
                            }
                            const lastCp = cache.checkpoints[k];
                            ctx.seedPrefixBreaks(reusedDecisions, startY + lastCp.targetNeutralYRel);
                            pos = Math.min(docSize, lastCp.resumePos);
                            maxProbedPosSinceLastBreak = pos;
                            while (nextManualIdx < manualBreaks.length) {
                                const bPos = manualBreaks[nextManualIdx];
                                const bNode = initialDoc.nodeAt(bPos);
                                const bSize = bNode ? bNode.nodeSize : 2;
                                if (pos > bPos + bSize - 1) {
                                    nextManualIdx++;
                                } else {
                                    break;
                                }
                            }
                        }
                    }
                }
            }
        }

        const tryTailConvergence = (latest: BreakDecision, resumePos: number): boolean => {
            if (!tailCache || !canRecordCheckpoints) return false;
            if (latest.pos <= safeTailStartPos) return false;
            if (
                ctx.blockedRegions.length > 0 ||
                ctx.refusedUnitContinuities.length > 0 ||
                ctx.openRowEvaluations.length > 0 ||
                ctx.intraparTableBreakMeta.size > 0 ||
                ctx.intrarowTableMeta.size > 0 ||
                inDegenerateRegion
            ) {
                return false;
            }
            const oldIdx = findCheckpointByMappedPos(tailCache.checkpoints, latest.pos, tailDocDelta);
            if (oldIdx < 0 || oldIdx + 1 >= tailCache.checkpoints.length) return false;

            const oldCp = tailCache.checkpoints[oldIdx];
            if (
                oldCp.decision.renderer !== latest.renderer ||
                oldCp.decision.origin !== latest.origin ||
                !areReasonsEqual(oldCp.decision.reasons, latest.reasons) ||
                oldCp.resumePos + tailDocDelta !== resumePos
            ) {
                return false;
            }

            const newTargetRel = ctx.targetNeutralY - startY;
            const dy = newTargetRel - oldCp.targetNeutralYRel;
            if (!Number.isFinite(dy)) return false;

            // Verificar que todas as quebras restantes do sufixo já estão exatamente instaladas em currentStructural
            const firstSuffixMappedPos = tailCache.checkpoints[oldIdx + 1].decision.pos + tailDocDelta;
            const structStartIdx = ctx.findFirstInstalledIndexAtOrAfter(firstSuffixMappedPos);
            const remainingCount = tailCache.checkpoints.length - (oldIdx + 1);
            if (structStartIdx + remainingCount !== currentStructural.length) {
                return false;
            }
            for (let i = 0; i < remainingCount; i++) {
                const cp = tailCache.checkpoints[oldIdx + 1 + i];
                const cur = currentStructural[structStartIdx + i];
                const mappedPos = cp.decision.pos + tailDocDelta;
                if (
                    cur.from !== mappedPos ||
                    cur.spec.effectiveDisplacement !== cp.decision.effectiveDisplacement ||
                    cur.spec.origin !== cp.decision.origin ||
                    cur.spec.renderer !== cp.decision.renderer ||
                    !areReasonsEqual(cur.spec.reasons, cp.decision.reasons)
                ) {
                    return false;
                }
            }

            // Spot-check geométrico do sufixo (último checkpoint e último bloco do documento)
            const lastOldCp = tailCache.checkpoints[tailCache.checkpoints.length - 1];
            const mappedLastAnchorIdx = lastOldCp.anchorBlockIdx + tailBlockDelta;
            const mappedLastAnchorBlk = blocks[mappedLastAnchorIdx];
            if (!mappedLastAnchorBlk || mappedLastAnchorBlk.start !== lastOldCp.anchorBlockStart + tailDocDelta) {
                return false;
            }
            const mAnchor = this.measureTopLevelBlockRel(mappedLastAnchorBlk.start, mappedLastAnchorBlk.end, docSize, startY, ctx);
            if (
                !mAnchor ||
                Math.abs((mAnchor.topRel - lastOldCp.anchorBlockTopRel) - dy) > 0.1 ||
                Math.abs((mAnchor.bottomRel - lastOldCp.anchorBlockBottomRel) - dy) > 0.1
            ) {
                return false;
            }
            const lastBlk = blocks[blocks.length - 1];
            const mLast = this.measureTopLevelBlockRel(lastBlk.start, lastBlk.end, docSize, startY, ctx);
            if (
                !mLast ||
                Math.abs((mLast.topRel - tailCache.lastBlockTopRel) - dy) > 0.1 ||
                Math.abs((mLast.bottomRel - tailCache.lastBlockBottomRel) - dy) > 0.1
            ) {
                return false;
            }

            // Convergência de sufixo verificada: anexar todas as quebras restantes mapeadas
            const suffixDecisions: BreakDecision[] = [];
            for (let i = oldIdx + 1; i < tailCache.checkpoints.length; i++) {
                const cp = tailCache.checkpoints[i];
                const mappedDec: BreakDecision = {
                    ...cp.decision,
                    pos: cp.decision.pos + tailDocDelta,
                    reasons: [...cp.decision.reasons],
                };
                suffixDecisions.push(mappedDec);
                newCheckpoints.push({
                    decision: cloneBreakDecision(mappedDec),
                    targetNeutralYRel: cp.targetNeutralYRel + dy,
                    resumePos: cp.resumePos + tailDocDelta,
                    dependencyEnd: cp.dependencyEnd + tailDocDelta,
                    anchorBlockIdx: cp.anchorBlockIdx + tailBlockDelta,
                    anchorBlockStart: cp.anchorBlockStart + tailDocDelta,
                    anchorBlockTopRel: cp.anchorBlockTopRel + dy,
                    anchorBlockBottomRel: cp.anchorBlockBottomRel + dy,
                });
            }
            ctx.appendSuffixBreaks(suffixDecisions, startY + lastOldCp.targetNeutralYRel + dy);
            return true;
        };

        const recordCheckpointForLatestBreak = (resumePos: number, extraDepEnd: number): void => {
            if (!canRecordCheckpoints) return;
            if (
                ctx.blockedRegions.length > 0 ||
                ctx.refusedUnitContinuities.length > 0 ||
                ctx.openRowEvaluations.length > 0 ||
                ctx.intraparTableBreakMeta.size > 0 ||
                ctx.intrarowTableMeta.size > 0 ||
                inDegenerateRegion
            ) {
                canRecordCheckpoints = false;
                return;
            }
            const latest = breaks[breaks.length - 1];
            if (!latest) return;
            const rawDepEnd = Math.max(maxProbedPosSinceLastBreak, extraDepEnd, latest.pos, resumePos);
            const depBlkIdx = findBlockIndexAtPos(blocks, Math.min(Math.max(0, docSize - 1), rawDepEnd));
            const dependencyEnd = depBlkIdx >= 0 ? Math.max(rawDepEnd, blocks[depBlkIdx].end) : rawDepEnd;

            const anchorBlkIdx = findBlockIndexAtPos(blocks, Math.min(Math.max(0, docSize - 1), latest.pos));
            if (anchorBlkIdx < 0) {
                canRecordCheckpoints = false;
                return;
            }
            const anchorBlk = blocks[anchorBlkIdx];
            const m = this.measureTopLevelBlockRel(anchorBlk.start, anchorBlk.end, docSize, startY, ctx);
            if (!m) {
                canRecordCheckpoints = false;
                return;
            }
            newCheckpoints.push({
                decision: cloneBreakDecision(latest),
                targetNeutralYRel: ctx.targetNeutralY - startY,
                resumePos,
                dependencyEnd,
                anchorBlockIdx: anchorBlkIdx,
                anchorBlockStart: anchorBlk.start,
                anchorBlockTopRel: m.topRel,
                anchorBlockBottomRel: m.bottomRel,
            });
            maxProbedPosSinceLastBreak = resumePos;
        };

        // ── Acelerador de varredura por blocos top-level (busca exponencial + binária sob CSS real) ──
        const textProbe = createTextProbe(this.view);
        let lastCheckedFrontierBlockIdx = -1;
        let lastCheckedFrontierTarget = NaN;
        let lastCheckedFrontierBreakPos = -1;
        let lastNonOverflowPos = -1;
        let lastNonOverflowTarget = NaN;
        let lastNonOverflowBreakPos = -1;
        let lastNonOverflowIter = -1;

        const probeNeutralYFast = (p: number): number | null => {
            try {
                const c = textProbe(p) as CoordsRectLike;
                if (typeof c?.top !== 'number' || !Number.isFinite(c.top) || isDegenerateZeroRect(c)) {
                    return null;
                }
                const d = getCumulativeDisplacement(p);
                const ny = c.top - d;
                return Number.isFinite(ny) ? ny : null;
            } catch (e: any) {
                if (e instanceof PaginationCorruptedSpecError) {
                    throw e;
                }
                return null;
            }
        };

        const canSkipTopLevelBlock = (idx: number): { ok: boolean; topNeutral: number; bottomNeutral: number } => {
            const blk = blocks[idx];
            if (!blk || blk.isManualBreak) return { ok: false, topNeutral: 0, bottomNeutral: 0 };
            if (nextManualPos !== Infinity && blk.end > nextManualPos) return { ok: false, topNeutral: 0, bottomNeutral: 0 };
            if (blockedRegionEnd !== -1 && blk.end > blockedRegionStart && blk.start <= blockedRegionEnd) {
                return { ok: false, topNeutral: 0, bottomNeutral: 0 };
            }
            const dispAtStart = ctx.getInstalledDisplacementBefore(Math.min(docSize, blk.start + 1));
            const dispAtEnd = ctx.getInstalledDisplacementBefore(Math.min(docSize, blk.end));
            if (!Number.isFinite(dispAtStart) || !Number.isFinite(dispAtEnd) || dispAtStart !== dispAtEnd) {
                return { ok: false, topNeutral: 0, bottomNeutral: 0 };
            }
            const dom = this.view.nodeDOM(blk.start) as HTMLElement | null;
            if (!dom || dom.nodeType !== 1 || !(dom.offsetHeight > 0)) {
                return { ok: false, topNeutral: 0, bottomNeutral: 0 };
            }
            const rect = dom.getBoundingClientRect();
            if (!Number.isFinite(rect.top) || !Number.isFinite(rect.bottom) || rect.bottom <= rect.top || isDegenerateZeroRect(rect)) {
                return { ok: false, topNeutral: 0, bottomNeutral: 0 };
            }
            const topNeutral = rect.top - dispAtStart;
            const bottomNeutral = rect.bottom - dispAtStart;
            const margin = blk.isTable ? 2.0 : 0.5;
            if (bottomNeutral <= ctx.targetNeutralY - margin) {
                return { ok: true, topNeutral, bottomNeutral };
            }
            return { ok: false, topNeutral, bottomNeutral };
        };

        const guardManualStep = (target: number): number => {
            if (nextManualPos !== Infinity && pos < nextManualPos && target >= nextManualPos) {
                return Math.min(docSize, nextManualPos);
            }
            return target;
        };

        const trailingBlockAllowsEndProbe =
            hasRealCssLayout &&
            docSize > 1 &&
            blocks.length > 0 &&
            !blocks[blocks.length - 1].hasTable &&
            !blocks[blocks.length - 1].isManualBreak &&
            blocks[blocks.length - 1].isTextblock;

        const advanceSafelyWithoutSkippingManual = (fromPos: number, stride = SCAN_STRIDE, allowEndClamp = true): number => {
            const safeFrom = Math.max(pos, fromPos);
            if (nextManualPos !== Infinity && pos < nextManualPos && safeFrom >= nextManualPos) {
                return Math.min(docSize, nextManualPos);
            }
            let target = Math.min(docSize, Math.max(pos + 1, safeFrom + stride));
            if (allowEndClamp && trailingBlockAllowsEndProbe && pos < docSize - 1 && target >= docSize) {
                target = docSize - 1;
            }
            return guardManualStep(target);
        };

        const emitManualBreakAtNeutralY = (manualNeutralY: number, forceAdvanceOnStale: boolean): 'emitted' | 'stale' | 'fatal' => {
            const difference = ctx.targetNeutralY - manualNeutralY;
            if (!Number.isFinite(difference)) {
                console.error(`PaginationController: diferença T-n não-finita em quebra manual (pos=${nextManualPos}). Abortando rodada.`);
                return 'fatal';
            }
            const naturalSpaceLeft = Math.max(0, difference);
            let spaceLeft = naturalSpaceLeft;
            if (
                difference < -0.5 &&
                nextManualPos !== Infinity &&
                ctx.refusedUnitContinuities.some(r => r.status === 'pending' && nextManualPos >= r.unitEnd)
            ) {
                const plannedDispBeforeManual = ctx.getPlannedDisplacementBefore(nextManualPos, false);
                const manualScreenTop = manualNeutralY + plannedDispBeforeManual;
                const sheetStride = usableHeight + totalGapSize;
                if (sheetStride > 0 && Number.isFinite(manualScreenTop)) {
                    const physSheetIdx = Math.floor((manualScreenTop - startY) / sheetStride);
                    if (physSheetIdx > breaks.length) {
                        const physUTop = startY + physSheetIdx * sheetStride;
                        const physUBot = physUTop + usableHeight;
                        if (manualScreenTop >= physUTop - 0.5 && manualScreenTop <= physUBot + 0.5) {
                            spaceLeft = Math.max(0, physUBot - manualScreenTop);
                        }
                    }
                }
            }
            const effectiveDisplacement = totalGapSize + spaceLeft;
            const intermediate = ctx.targetNeutralY + usableHeight;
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
                ctx.incorporateManualBreak(decision, nextTarget);
                ctx.onBreakIncorporatedAfterRefusal(decision.pos, naturalSpaceLeft > 0);
                pos = decision.pos;
                nextManualIdx++;
                lastNonOverflowPos = -1;
                recordCheckpointForLatestBreak(pos, nextManualPos + manualNodeSize);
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
            const nextTarget = ctx.targetNeutralY + usableHeight;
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
                ctx.incorporateManualBreak(decision, nextTarget);
                ctx.onBreakIncorporatedAfterRefusal(decision.pos, false);
                pos = decision.pos;
                nextManualIdx++;
                lastNonOverflowPos = -1;
                return 'emitted';
            }
            pos = Math.max(pos + 1, nextManualPos + manualNodeSize);
            nextManualIdx++;
            return 'stale';
        };

        const handleManualPreemption = (
            preemptNeutralY: number,
            isAtPendingManual: boolean,
            blockStart?: number,
            blockEnd?: number
        ): 'continue' | 'fatal' => {
            if (blockStart !== undefined && blockEnd !== undefined) {
                blockedRegionStart = blockStart;
                blockedRegionEnd = blockEnd;
            }
            if (isAtPendingManual) {
                const manualResult = emitManualBreakAtNeutralY(preemptNeutralY, true);
                return manualResult === 'fatal' ? 'fatal' : 'continue';
            }
            if (pos < nextManualPos) {
                pos = Math.min(docSize, nextManualPos);
                return 'continue';
            }
            const manualResult = emitPendingManualBreakInDegenerateRegion(nextManualPos, false);
            return manualResult === 'fatal' ? 'fatal' : 'continue';
        };

        const tabularAdapter: TabularAdapter = {
            doc: this.view.state.doc,
            docSize,
            admittedMarks: ADMITTED_VISUAL_TEXT_MARKS,
            isEligibleFlatSingleCellTable: (c) => this.isEligibleFlatSingleCellTable(c),
            isEligibleFlatSingleRowMultiCellTable: (c, marks) => this.isEligibleFlatSingleRowMultiCellTable(c, marks),
            isEligibleFlatMultiRowMultiCellTable: (c, marks) => this.isEligibleFlatMultiRowMultiCellTable(c, marks),
            resolveRowTargetFromCandidate: (c) => this.resolveRowTargetFromCandidate(c),
            resolveIntegralTableTransport: (c) =>
                this.resolveIntegralTableTransport(c, ctx.targetNeutralY, ctx.getLastBreakPos(), usableHeight, getCumulativeDisplacement),
            resolveCoordinatedIntrarowBreak: (c, existingRowIntrapars, targetRow) =>
                this.resolveCoordinatedIntrarowBreak(
                    c,
                    ctx.targetNeutralY,
                    ctx.getLastBreakPos(),
                    usableHeight,
                    totalGapSize,
                    existingRowIntrapars,
                    targetRow
                        ? ctx.intrarowTableMeta.get(c.tablePos!)?.rows?.get(targetRow.rowPos)
                        : ctx.intrarowTableMeta.get(c.tablePos!),
                    getCumulativeDisplacement,
                    targetRow
                ),
            resolveIntraparCellBreak: (c, existingCellIntrapars) =>
                this.resolveIntraparCellBreak(
                    c,
                    ctx.installedStructural,
                    ctx.targetNeutralY,
                    ctx.getLastBreakPos(),
                    usableHeight,
                    existingCellIntrapars,
                    getCumulativeDisplacement
                ),
            findNextAdmissibleTableRowPos: (tPos, tNode, minPos) =>
                findNextAdmissibleTableRowPos(this.view.state.doc, tPos, tNode, minPos),
            findFirstTableCellPos: (rPos, rNode) =>
                findFirstTableCellPos(this.view.state.doc, rPos, rNode),
            isAdmissibleTableRowBreakPos: (p) =>
                isAdmissibleTableRowBreakPos(this.view.state.doc, p),
            evaluateBaseTablePolicy: (c) => evaluateTablePolicies(c, this.view, this.layout),
            validatePolicyDecision: (d) => validatePolicyDecision(d, docSize),
        };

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
            nextManualPos = nextManualIdx < manualBreaks.length ? manualBreaks[nextManualIdx] : Infinity;
            const manualNode = nextManualPos !== Infinity ? this.view.state.doc.nodeAt(nextManualPos) : null;
            manualNodeSize = manualNode ? manualNode.nodeSize : 2;
            atPendingManual =
                nextManualPos !== Infinity &&
                pos >= nextManualPos &&
                pos < nextManualPos + manualNodeSize;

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

            // Aceleração por busca exponencial + binária em blocos top-level (sob layout CSS real)
            if (
                hasRealCssLayout &&
                !atPendingManual &&
                ctx.refusedUnitContinuities.length === 0 &&
                blocks.length > 0 &&
                pos < docSize
            ) {
                const bIdx = findBlockIndexAtPos(blocks, pos);
                const curLastBreakPos = ctx.getLastBreakPos();
                if (
                    bIdx >= 0 &&
                    !(
                        bIdx === lastCheckedFrontierBlockIdx &&
                        lastCheckedFrontierTarget === ctx.targetNeutralY &&
                        lastCheckedFrontierBreakPos === curLastBreakPos
                    )
                ) {
                    const firstCheck = canSkipTopLevelBlock(bIdx);
                    if (firstCheck.ok) {
                        // Teto seguro do salto: nunca ultrapassar manualBreak ou próxima decoração estrutural instalada
                        let maxBlkIdx = blocks.length - 1;
                        if (nextManualPos !== Infinity) {
                            const manualBlkIdx = findBlockIndexAtPos(blocks, Math.min(docSize - 1, nextManualPos));
                            if (manualBlkIdx >= 0) {
                                maxBlkIdx = Math.min(maxBlkIdx, manualBlkIdx - 1);
                            }
                        }
                        const nextStructIdx = ctx.findFirstInstalledIndexAtOrAfter(blocks[bIdx].end);
                        if (nextStructIdx < currentStructural.length) {
                            const nextStructFrom = currentStructural[nextStructIdx].from;
                            const structBlkIdx = findBlockIndexAtPos(blocks, Math.min(docSize - 1, nextStructFrom));
                            if (structBlkIdx >= 0) {
                                maxBlkIdx = Math.min(maxBlkIdx, structBlkIdx - 1);
                            }
                        }

                        let lo = bIdx;
                        let loTop = firstCheck.topNeutral;
                        let hi = -1;
                        if (maxBlkIdx > bIdx) {
                            let step = 1;
                            while (lo < maxBlkIdx) {
                                const probeIdx = Math.min(maxBlkIdx, lo + step);
                                const chk = canSkipTopLevelBlock(probeIdx);
                                if (chk.ok && chk.topNeutral >= loTop - 0.5) {
                                    lo = probeIdx;
                                    loTop = chk.topNeutral;
                                    step <<= 1;
                                } else {
                                    hi = probeIdx;
                                    break;
                                }
                            }
                            if (hi > lo + 1) {
                                while (lo + 1 < hi) {
                                    const mid = (lo + hi) >>> 1;
                                    const chk = canSkipTopLevelBlock(mid);
                                    if (chk.ok && chk.topNeutral >= loTop - 0.5) {
                                        lo = mid;
                                        loTop = chk.topNeutral;
                                    } else {
                                        hi = mid;
                                    }
                                }
                            }
                        }

                        if (blocks[lo].end > maxProbedPosSinceLastBreak) {
                            maxProbedPosSinceLastBreak = blocks[lo].end;
                        }
                        lastNonOverflowPos = -1;
                        const nextPos = guardManualStep(Math.min(docSize, Math.max(pos + 1, blocks[lo].end)));
                        if (nextPos > pos) {
                            pos = nextPos;
                            continue;
                        }
                    } else {
                        lastCheckedFrontierBlockIdx = bIdx;
                        lastCheckedFrontierTarget = ctx.targetNeutralY;
                        lastCheckedFrontierBreakPos = curLastBreakPos;

                        // Busca binária intra-bloco (blocos sem tabelas nem regiões bloqueadas) sob layout CSS real
                        const blk = blocks[bIdx];
                        const intersectsBlocked =
                            blockedRegionEnd !== -1 && blk && blk.end > blockedRegionStart && blk.start <= blockedRegionEnd;
                        if (
                            blk &&
                            !blk.hasTable &&
                            !blk.isManualBreak &&
                            !intersectsBlocked &&
                            (nextManualPos === Infinity || blk.end <= nextManualPos)
                        ) {
                            const loStart = Math.max(1, pos);
                            let hiBound = blk.end - 1;
                            const nextStructIdx = ctx.findFirstInstalledIndexAtOrAfter(loStart + 1);
                            if (nextStructIdx < currentStructural.length) {
                                const nextStructFrom = currentStructural[nextStructIdx].from;
                                if (nextStructFrom < blk.end) {
                                    hiBound = Math.min(hiBound, nextStructFrom - 1);
                                }
                            }
                            if (hiBound - loStart > SCAN_STRIDE) {
                                const nyLo = probeNeutralYFast(loStart);
                                const nyHi = probeNeutralYFast(hiBound);
                                if (nyLo !== null && nyHi !== null && nyLo <= ctx.targetNeutralY) {
                                    if (nyHi <= ctx.targetNeutralY) {
                                        if (hiBound > maxProbedPosSinceLastBreak) {
                                            maxProbedPosSinceLastBreak = hiBound;
                                        }
                                        lastNonOverflowPos = hiBound;
                                        lastNonOverflowTarget = ctx.targetNeutralY;
                                        lastNonOverflowBreakPos = curLastBreakPos;
                                        lastNonOverflowIter = failsafe;
                                        const skipPos = guardManualStep(Math.min(docSize, hiBound + 1));
                                        if (skipPos > pos) {
                                            pos = skipPos;
                                            continue;
                                        }
                                    } else {
                                        let loP = loStart;
                                        let hiP = hiBound;
                                        let binComplete = true;
                                        while (hiP - loP > 1) {
                                            const midP = (loP + hiP) >>> 1;
                                            const nyMid = probeNeutralYFast(midP);
                                            if (nyMid === null) {
                                                binComplete = false;
                                                break;
                                            }
                                            if (nyMid <= ctx.targetNeutralY) loP = midP;
                                            else hiP = midP;
                                        }
                                        if (binComplete) {
                                            if (hiP > maxProbedPosSinceLastBreak) {
                                                maxProbedPosSinceLastBreak = hiP;
                                            }
                                            lastNonOverflowPos = loP;
                                            lastNonOverflowTarget = ctx.targetNeutralY;
                                            lastNonOverflowBreakPos = curLastBreakPos;
                                            lastNonOverflowIter = failsafe - 1;
                                            pos = hiP;
                                        } else if (loP > pos) {
                                            if (loP > maxProbedPosSinceLastBreak) {
                                                maxProbedPosSinceLastBreak = loP;
                                            }
                                            pos = loP;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            const probePos = Math.max(1, pos);
            if (probePos > maxProbedPosSinceLastBreak) {
                maxProbedPosSinceLastBreak = probePos;
            }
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
            if (atPendingManual && neutralY <= ctx.targetNeutralY) {
                const manualResult = emitManualBreakAtNeutralY(neutralY, false);
                if (manualResult === 'fatal') return;
                if (manualResult === 'emitted') continue;
            }

            const tableExitClosingPos = (docHasTables && neutralY <= ctx.targetNeutralY)
                ? this.findTableClosingOverflowOnStep(
                      ctx,
                      Math.min(docSize, Math.max(pos, coordsPos)),
                      advanceSafelyWithoutSkippingManual(pos, SCAN_STRIDE, false),
                      nextManualPos,
                      usableHeight,
                      getCumulativeDisplacement
                  )
                : null;

            if (neutralY <= ctx.targetNeutralY && tableExitClosingPos === null) {
                const caughtUpRefusal = ctx.getActiveRefusedContinuityForPos(coordsPos);
                if (caughtUpRefusal) {
                    ctx.onBreakIncorporatedAfterRefusal(coordsPos, true);
                }
            }

            if (neutralY > ctx.targetNeutralY || tableExitClosingPos !== null) {
                const currentLastBreakPos = ctx.getLastBreakPos();
                let resolvedExactPos = tableExitClosingPos ?? coordsPos;
                if (tableExitClosingPos === null) {
                    const scanMinFloor = ctx.getBlockedScanFloor(ctx.targetNeutralY, currentLastBreakPos);
                    let exactPos = coordsPos;
                    let exactNeutralY = neutralY;

                    // Refinamento binário na janela imediatamente contígua [lastNonOverflowPos, coordsPos] sob CSS real
                    const canBinaryRefineBackward =
                        hasRealCssLayout &&
                        lastNonOverflowIter === failsafe - 1 &&
                        lastNonOverflowTarget === ctx.targetNeutralY &&
                        lastNonOverflowBreakPos === currentLastBreakPos &&
                        lastNonOverflowPos >= scanMinFloor &&
                        lastNonOverflowPos < coordsPos &&
                        (coordsPos - lastNonOverflowPos) > 2 &&
                        (!docHasTables || (() => {
                            const bLoIdx = findBlockIndexAtPos(blocks, lastNonOverflowPos);
                            const bHiIdx = findBlockIndexAtPos(blocks, coordsPos);
                            if (bLoIdx < 0 || bHiIdx < 0) return false;
                            for (let bi = bLoIdx; bi <= bHiIdx; bi++) {
                                if (blocks[bi].hasTable) return false;
                            }
                            return true;
                        })());

                    if (canBinaryRefineBackward) {
                        let bLo = lastNonOverflowPos;
                        let bHi = coordsPos;
                        let binValid = true;
                        while (bHi - bLo > 1) {
                            const bMid = (bLo + bHi) >>> 1;
                            const nyMid = probeNeutralYFast(bMid);
                            if (nyMid === null) {
                                binValid = false;
                                break;
                            }
                            if (nyMid <= ctx.targetNeutralY) {
                                bLo = bMid;
                            } else {
                                bHi = bMid;
                            }
                        }
                        if (binValid) {
                            exactPos = bHi;
                        }
                    }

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
                            if (exactNeutralY <= ctx.targetNeutralY) break;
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
                    // Preserva teto manual imediato após região bloqueada.
                    resolvedExactPos = exactPos;
                    if (
                        scanMinFloor > currentLastBreakPos &&
                        exactPos <= scanMinFloor &&
                        exactNeutralY > ctx.targetNeutralY &&
                        !atPendingManual
                    ) {
                        if (scanMinFloor >= docSize) {
                            pos = docSize;
                            continue;
                        }
                        const floorAdvance = Math.min(docSize, scanMinFloor + 1);
                        if (nextManualPos !== Infinity && floorAdvance >= nextManualPos) {
                            pos = Math.min(docSize, nextManualPos);
                            continue;
                        }
                        resolvedExactPos = floorAdvance;
                    } else if (
                        exactPos <= currentLastBreakPos &&
                        exactNeutralY > ctx.targetNeutralY &&
                        !atPendingManual
                    ) {
                        const activeRefusal = ctx.getActiveRefusedContinuityForPos(coordsPos);
                        if (activeRefusal) {
                            const nextPostRefusal = this.resolveNextAdmissiblePostRefusalBoundary(
                                currentLastBreakPos,
                                nextManualPos,
                                docSize,
                                ctx.targetNeutralY,
                                visualLinesCache,
                                activeRefusal.unitEnd
                            );
                            if (nextPostRefusal.kind === 'candidate') {
                                resolvedExactPos = nextPostRefusal.exactPos;
                            } else if (nextPostRefusal.kind === 'hit_manual') {
                                pos = Math.min(docSize, nextPostRefusal.manualPos);
                                continue;
                            } else {
                                ctx.markRefusedContinuityInsufficient(activeRefusal.unitPos);
                                pos = docSize;
                                continue;
                            }
                        }
                    }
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
                        candidate = this.resolveOverflowingTableClosingCandidate(
                            ctx,
                            tablePos,
                            tableNode,
                            resolvedExactPos,
                            currentLastBreakPos,
                            usableHeight,
                            getCumulativeDisplacement
                        );
                        if (!candidate) {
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
                                        kind: 'table', exactPos: nextExact, naturalPos: nextExact, targetNeutralY: ctx.targetNeutralY,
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
                            kind: 'table', exactPos: boundary.cellPos, naturalPos: resolvedExactPos, targetNeutralY: ctx.targetNeutralY,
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
                            kind: 'table', exactPos: resolvedExactPos, naturalPos: resolvedExactPos, targetNeutralY: ctx.targetNeutralY,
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
                                exactNeutralBottom > ctx.targetNeutralY;
                            if (exactAtEmptyNewline) {
                                lines = [];
                            } else if (lineNeutralBottom > ctx.targetNeutralY) {
                                let minAllowedK = 0;
                                if (blockStart <= currentLastBreakPos) {
                                    const guardCand: BreakCandidate = {
                                        kind: 'linear',
                                        exactPos: exactPosForLinear,
                                        naturalPos: exactPosForLinear,
                                        targetNeutralY: ctx.targetNeutralY,
                                        isParagraph,
                                        blockStart,
                                        blockEnd: candidateBlockEnd,
                                        dom: dom || undefined,
                                        lines,
                                    };
                                    while (minAllowedK < lines.length) {
                                        const lp = resolveBlockLinePosition(guardCand, minAllowedK, this.view);
                                        if (lp !== null && lp > currentLastBreakPos) break;
                                        minAllowedK++;
                                    }
                                    if (K < minAllowedK && minAllowedK < lines.length) {
                                        K = minAllowedK;
                                    }
                                }
                                while (
                                    K > minAllowedK &&
                                    (lines[K].top - lines[K - 1].bottom) <= totalGapSize * 0.5 &&
                                    (lines[K - 1].bottom - exactDisp) > ctx.targetNeutralY
                                ) {
                                    K--;
                                }
                            } else if (K + 1 < lines.length && exactPosForLinear < candidateBlockEnd) {
                                K = K + 1;
                            }
                        }
                    }

                    candidate = {
                        kind: 'linear', exactPos: exactPosForLinear, naturalPos: exactPosForLinear, targetNeutralY: ctx.targetNeutralY,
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

                let activePlan: TabularBreakPlan | null = null;
                if (candidate.kind === 'table' && candidate.tablePos !== undefined && candidate.tableNode) {
                    const stepRes = this.tabularCoordinator.resolveInitialTableDecision(
                        ctx,
                        tabularAdapter,
                        candidate,
                        decision,
                        diagnostics,
                        atPendingManual,
                        neutralY,
                        guardManualStep,
                        pos
                    );
                    if (stepRes.kind === 'blocked_advance') {
                        blockedRegionStart = stepRes.blockStart;
                        blockedRegionEnd = stepRes.blockEnd;
                        pos = stepRes.advanceToPos;
                        continue;
                    }
                    if (stepRes.kind === 'contained_advance' || stepRes.kind === 'inconclusive_advance') {
                        pos = stepRes.advanceToPos;
                        continue;
                    }
                    if (stepRes.kind === 'manual_preemption') {
                        if (handleManualPreemption(stepRes.neutralY, stepRes.atPendingManual, stepRes.blockStart, stepRes.blockEnd) === 'fatal') return;
                        continue;
                    }
                    activePlan = stepRes.plan;
                    decision = activePlan.decision;
                } else if (decision.status === 'blocked') {
                    blockedRegionStart = candidate.exactPos;
                    blockedRegionEnd = candidate.exactPos + 10;
                    diagnostics.push({
                        code: decision.code || 'BLOCKED',
                        pos: decision.pos,
                        message: decision.reasons.join(', ')
                    });
                    ctx.recordBlockedRegion(blockedRegionStart, blockedRegionEnd);
                    if (atPendingManual) {
                        const manualResult = emitManualBreakAtNeutralY(neutralY, true);
                        if (manualResult === 'fatal') return;
                        continue;
                    }
                    pos = guardManualStep(Math.max(pos + 1, blockedRegionEnd));
                    continue;
                } else {
                    activePlan = {
                        decision,
                        fingerprint: ctx.captureFingerprint(decision.pos),
                        scopePos: decision.pos,
                    };
                }

                // ── Regra de Progresso (RET-02: compatibilidade estrita posição <-> renderer) ──
                const { isStale, lastBreakPos } = checkProgressRule(decision, breaks);
                if (isStale) {
                    if (candidate.kind === 'table') {
                        const recoveryRes = this.tabularCoordinator.resolveStaleTableRecovery(
                            ctx,
                            tabularAdapter,
                            candidate,
                            decision,
                            lastBreakPos,
                            nextManualPos,
                            atPendingManual,
                            neutralY,
                            diagnostics,
                            guardManualStep,
                            pos
                        );
                        if (recoveryRes.kind === 'blocked_advance') {
                            blockedRegionStart = recoveryRes.blockStart;
                            blockedRegionEnd = recoveryRes.blockEnd;
                            pos = recoveryRes.advanceToPos;
                            continue;
                        }
                        if (recoveryRes.kind === 'contained_advance' || recoveryRes.kind === 'inconclusive_advance') {
                            pos = recoveryRes.advanceToPos;
                            continue;
                        }
                        if (recoveryRes.kind === 'manual_preemption') {
                            if (handleManualPreemption(recoveryRes.neutralY, recoveryRes.atPendingManual, recoveryRes.blockStart, recoveryRes.blockEnd) === 'fatal') return;
                            continue;
                        }
                        activePlan = recoveryRes.plan;
                        decision = activePlan.decision;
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
                        activePlan = {
                            decision,
                            fingerprint: ctx.captureFingerprint(decision.pos),
                            scopePos: decision.pos,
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
                        (nlCoords.bottom - nlDisp) > ctx.targetNeutralY &&
                        isEmptyNewlineStart;
                    if (!nlCrossesTarget) {
                        decision.pos++;
                        if (activePlan) {
                            activePlan.scopePos = decision.pos;
                        }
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
                let installedBlockDisp = 0;
                const isPostRefusalBlockStart =
                    decision.pos === candidate.blockStart &&
                    ctx.refusedUnitContinuities.some(r => r.status !== 'catchup_achieved' && decision.pos >= r.unitEnd);
                if (
                    (candidate.kind === 'linear' && ((candidate.lines && candidate.lines.length > 0) || isPostRefusalBlockStart)) ||
                    (isIntraparSplit && !isIntracellInterblock)
                ) {
                    const structLookupIdx = ctx.findFirstInstalledIndexAtOrAfter(decision.pos);
                    const structCand = structLookupIdx < currentStructural.length ? currentStructural[structLookupIdx] : undefined;
                    const installedAtSamePos =
                        structCand && structCand.from === decision.pos && structCand.spec?.renderer !== 'table-row-spacer'
                            ? structCand
                            : undefined;
                    if (installedAtSamePos) {
                        installedBlockDisp = installedAtSamePos.spec.effectiveDisplacement;
                    }
                    const coordsSpanHeight =
                        typeof coordsBefore.bottom === 'number' && coordsBefore.bottom > coordsBefore.top
                            ? coordsBefore.bottom - coordsBefore.top
                            : 0;
                    if (
                        installedAtSamePos &&
                        coordsSpanHeight < installedAtSamePos.spec.effectiveDisplacement * 0.5 &&
                        (coordsBefore.top - dispBefore) > ctx.targetNeutralY
                    ) {
                        dispBefore += installedAtSamePos.spec.effectiveDisplacement;
                    } else if (
                        !installedAtSamePos &&
                        candidate.kind === 'linear' &&
                        candidate.blockStart !== undefined &&
                        candidate.blockStart > 1 &&
                        decision.pos === candidate.blockStart &&
                        candidate.dom &&
                        candidate.dom.nodeType === 1
                    ) {
                        const blockRect = candidate.dom.getBoundingClientRect();
                        if (
                            blockRect.bottom > blockRect.top &&
                            Number.isFinite(blockRect.top) &&
                            Math.abs(coordsBefore.top - blockRect.top) <= 8
                        ) {
                            coordsBefore = {
                                ...coordsBefore,
                                top: blockRect.top,
                            };
                        }
                    }
                }
                const breakNeutralY = coordsBefore.top - dispBefore;
                if (!Number.isFinite(breakNeutralY)) {
                    console.error(`PaginationController: breakNeutralY não-finito em pos=${decision.pos}. Abortando.`);
                    return;
                }
                const difference = ctx.targetNeutralY - breakNeutralY;
                if (!Number.isFinite(difference)) {
                    console.error(`PaginationController: diferença T-n não-finita em quebra aceita (pos=${decision.pos}). Abortando.`);
                    return;
                }

                // Sob overshoot pós-recusa (physSheetIdx > breaks.length e spaceLeft === 0), um bloco linear
                // que cabe integralmente na folha física corrente (elemBottom <= uBot) não deve ser empurrado
                // por D=totalGapSize diretamente para a banda inter-folhas/margem (uBot, nextUTop).
                if (
                    !activePlan?.intrarowBoundary &&
                    decision.renderer === 'linear-widget' &&
                    difference < -0.5 &&
                    candidate.kind === 'linear' &&
                    candidate.blockStart !== undefined &&
                    candidate.blockStart > 0 &&
                    candidate.dom &&
                    candidate.dom.nodeType === 1
                ) {
                    const domRect = candidate.dom.getBoundingClientRect();
                    if (domRect.bottom > domRect.top && Number.isFinite(domRect.bottom)) {
                        let plannedDispBefore = 0;
                        for (let bi = 0; bi < breaks.length; bi++) {
                            plannedDispBefore += breaks[bi].effectiveDisplacement;
                        }
                        const screenTop = breakNeutralY + plannedDispBefore;
                        const sheetStride = usableHeight + totalGapSize;
                        const physSheetIdx = Math.floor((screenTop - startY) / sheetStride);
                        if (physSheetIdx > breaks.length) {
                            const uTop = startY + physSheetIdx * sheetStride;
                            const uBot = uTop + usableHeight;
                            const nextUTop = uTop + sheetStride;
                            const elemHeight = Math.max(0, (domRect.bottom - domRect.top) - installedBlockDisp);
                            const elemBottom = screenTop + elemHeight;
                            const projectedStart = screenTop + totalGapSize;
                            const projectedEnd = projectedStart + elemHeight;
                            const curRes = this.view.state.doc.resolve(decision.pos);
                            const afterBlockPos = curRes.parent.isTextblock
                                ? curRes.after(curRes.depth)
                                : Math.min(docSize, decision.pos + 1);
                            const postRefusalActive = ctx.getActiveRefusedContinuityForPos(decision.pos) !== null;
                            const crossesBottomIntoGap = postRefusalActive
                                ? projectedEnd > uBot + 0.5
                                : projectedStart > uBot + 0.5;
                            if (
                                screenTop >= uTop - 0.5 &&
                                screenTop < uBot - 0.5 &&
                                elemBottom <= uBot + 0.5 &&
                                crossesBottomIntoGap &&
                                projectedStart < nextUTop - 0.5
                            ) {
                                const allowsTerminalOrPreManual = postRefusalActive
                                    ? (afterBlockPos <= docSize && (nextManualPos === Infinity || afterBlockPos <= nextManualPos))
                                    : (afterBlockPos < docSize && (nextManualPos === Infinity || afterBlockPos < nextManualPos));
                                if (allowsTerminalOrPreManual) {
                                    blockedRegionStart = candidate.blockStart;
                                    blockedRegionEnd = afterBlockPos;
                                    ctx.recordBlockedRegion(blockedRegionStart, blockedRegionEnd);
                                    pos = guardManualStep(Math.min(docSize, Math.max(pos + 1, afterBlockPos + 1)));
                                    continue;
                                }
                            }
                        }
                    }
                }

                const incorporationSpec: BreakIncorporationSpec = {
                    decision,
                    breakNeutralY,
                    fingerprint: activePlan?.fingerprint ?? ctx.captureFingerprint(decision.pos),
                    scopePos: activePlan?.scopePos ?? decision.pos,
                    tableEntry: activePlan?.tableEntry,
                    rowEntry: activePlan?.rowEntry,
                    intrarowBoundary: activePlan?.intrarowBoundary,
                    intracellSplit: activePlan?.intracellSplit,
                };
                const incResult = ctx.incorporateBreak(incorporationSpec);
                if (!incResult.applied) {
                    if (incResult.reason === 'invalid_numbers') {
                        console.error(`PaginationController: derivação não-finita em quebra aceita (pos=${decision.pos}). Abortando rodada.`);
                        return;
                    }
                    pos = advanceSafelyWithoutSkippingManual(Math.max(pos + 1, decision.pos), SCAN_STRIDE);
                    continue;
                }
                ctx.onBreakIncorporatedAfterRefusal(decision.pos, incResult.spaceLeft > 0);

                // MF-P03: If automatic break landed exactly at nextManualPos (coincident boundary),
                // keep pos at nextManualPos so the next iteration processes the pending manual break
                // instead of advancing pos past [nextManualPos, nextManualPos + manualNodeSize - 1].
                pos = (nextManualPos !== Infinity && decision.pos === nextManualPos)
                    ? Math.min(docSize, nextManualPos)
                    : guardManualStep(decision.pos + 1);
                const candidateDepEnd =
                    candidate.kind === 'linear'
                        ? Math.max(candidate.blockEnd ?? decision.pos, resolvedExactPos, coordsPos)
                        : Math.max(
                              candidate.tablePos !== undefined && candidate.tableNode
                                  ? candidate.tablePos + candidate.tableNode.nodeSize
                                  : decision.pos,
                              resolvedExactPos,
                              coordsPos
                          );
                recordCheckpointForLatestBreak(pos, candidateDepEnd);
                lastNonOverflowPos = -1;
                if (tryTailConvergence(decision, pos)) {
                    pos = docSize;
                    break;
                }
                continue;
            }

            if (neutralY <= ctx.targetNeutralY) {
                lastNonOverflowPos = coordsPos;
                lastNonOverflowTarget = ctx.targetNeutralY;
                lastNonOverflowBreakPos = ctx.getLastBreakPos();
                lastNonOverflowIter = failsafe;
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
        let commonPrefix = 0;
        const minCompareLen = Math.min(breaks.length, currentStructural.length);
        while (commonPrefix < minCompareLen && areBreakAndDecorationEqual(breaks[commonPrefix], currentStructural[commonPrefix])) {
            commonPrefix++;
        }
        let changed = commonPrefix !== breaks.length || breaks.length !== currentStructural.length;

        ctx.assertMetadataCoherence();

        this.lastRowEvaluationState = {
            rowEvaluations: Array.from(ctx.rowEvaluations.values()),
            openRowEvaluations: [...ctx.openRowEvaluations],
            refusedUnitContinuities: [...ctx.refusedUnitContinuities],
            blockedRegions: [...ctx.blockedRegions],
        };

        const { decorations: cellVisualDecos, signature: cellFrameSignature } =
            ctx.intraparTableBreakMeta.size > 0
                ? this.buildFragmentedCellDecorations(ctx.intraparTableBreakMeta, totalGapSize, usableHeight, getCumulativeDisplacement)
                : { decorations: [] as Decoration[], signature: '' };

        const { decorations: rowVisualDecos, signature: rowFrameSignature } =
            ctx.intrarowTableMeta.size > 0
                ? this.buildCoordinatedIntrarowDecorations(ctx.intrarowTableMeta, totalGapSize, usableHeight, getCumulativeDisplacement)
                : { decorations: [] as Decoration[], signature: '' };

        const combinedFrameSignature = (cellFrameSignature || rowFrameSignature)
            ? `${cellFrameSignature}||${rowFrameSignature}`
            : '';
        const hadPrevFragmentedSignature = this.prevFragmentedCellSignature !== '';
        if (combinedFrameSignature !== this.prevFragmentedCellSignature) {
            changed = true;
        }

        const firstDiffPos = changed
            ? Math.min(
                  commonPrefix < currentStructural.length ? currentStructural[commonPrefix].from : Infinity,
                  commonPrefix < breaks.length ? breaks[commonPrefix].pos : Infinity
              )
            : Infinity;

        let bTail = breaks.length - 1;
        let sTail = currentStructural.length - 1;
        if (changed) {
            while (bTail >= commonPrefix && sTail >= commonPrefix && areBreakAndDecorationEqual(breaks[bTail], currentStructural[sTail])) {
                bTail--;
                sTail--;
            }
        }
        const commonSuffix = changed ? (breaks.length - 1 - bTail) : 0;

        // Medir âncoras de cache (b0 e bLast) ANTES de qualquer publicação DOM e somente em passes convergidos (`!changed`),
        // eliminando persistência e reaproveitamento de estado intermediário não convergido.
        const canSavePrefixCache =
            !changed &&
            hasRealCssLayout &&
            canRecordCheckpoints &&
            pos >= docSize &&
            newCheckpoints.length === breaks.length &&
            newCheckpoints.length > 0 &&
            blocks.length > 0 &&
            diagnostics.length === 0 &&
            ctx.blockedRegions.length === 0 &&
            ctx.refusedUnitContinuities.length === 0 &&
            ctx.openRowEvaluations.length === 0 &&
            ctx.intraparTableBreakMeta.size === 0 &&
            ctx.intrarowTableMeta.size === 0;

        const prePublishB0 = canSavePrefixCache
            ? this.measureTopLevelBlockRel(blocks[0].start, blocks[0].end, docSize, startY, ctx)
            : null;
        const prePublishBLast = canSavePrefixCache && prePublishB0
            ? this.measureTopLevelBlockRel(blocks[blocks.length - 1].start, blocks[blocks.length - 1].end, docSize, startY, ctx)
            : null;

        if (changed) {
            this.prevFragmentedCellSignature = combinedFrameSignature;
            let newSet: DecorationSet;
            const canIncrementalDecoUpdate =
                (commonPrefix > 0 || commonSuffix > 0) &&
                layoutSignature !== '' &&
                layoutSignature === this.lastPublishedLayoutSignature &&
                cellVisualDecos.length === 0 &&
                rowVisualDecos.length === 0 &&
                !hadPrevFragmentedSignature &&
                combinedFrameSignature === '';

            let usedIncremental = false;
            if (canIncrementalDecoUpdate) {
                const lastKeptPrefixMaxFrom = commonPrefix > 0
                    ? (breaks[commonPrefix - 1].renderer === 'table-row-spacer'
                          ? breaks[commonPrefix - 1].pos + 2
                          : breaks[commonPrefix - 1].pos)
                    : -1;
                const firstKeptSuffixFrom = commonSuffix > 0 ? currentStructural[sTail + 1].from : Infinity;
                const lastChangedBreakMax = bTail >= commonPrefix
                    ? (breaks[bTail].renderer === 'table-row-spacer' ? breaks[bTail].pos + 2 : breaks[bTail].pos)
                    : -1;
                const lastChangedStructMax = sTail >= commonPrefix
                    ? (currentStructural[sTail].spec?.renderer === 'table-row-spacer'
                          ? currentStructural[sTail].from + 2
                          : currentStructural[sTail].from)
                    : -1;
                const changedMaxFrom = Math.max(lastChangedBreakMax, lastChangedStructMax);

                let preservedRowSpacersValid = true;
                for (let i = 0; i < commonPrefix; i++) {
                    const br = breaks[i];
                    if (br.renderer === 'table-row-spacer') {
                        const st = currentStructural[i];
                        const trNode = this.view.state.doc.nodeAt(br.pos);
                        const trSize = trNode ? trNode.nodeSize : 0;
                        if (st.to - st.from !== trSize) {
                            preservedRowSpacersValid = false;
                            break;
                        }
                    }
                }
                if (preservedRowSpacersValid && commonSuffix > 0) {
                    for (let i = 0; i < commonSuffix; i++) {
                        const br = breaks[bTail + 1 + i];
                        if (br.renderer === 'table-row-spacer') {
                            const st = currentStructural[sTail + 1 + i];
                            const trNode = this.view.state.doc.nodeAt(br.pos);
                            const trSize = trNode ? trNode.nodeSize : 0;
                            if (st.to - st.from !== trSize) {
                                preservedRowSpacersValid = false;
                                break;
                            }
                        }
                    }
                }

                if (
                    preservedRowSpacersValid &&
                    lastKeptPrefixMaxFrom < firstDiffPos &&
                    changedMaxFrom < firstKeptSuffixFrom &&
                    firstDiffPos <= firstKeptSuffixFrom
                ) {
                    const allInstalled = initialInstalledSet.find();
                    // Garantir correspondência 1:1 das decorações não-estruturais no prefixo e no sufixo preservados
                    const expectedAuxPositions = new Set<number>();
                    for (let i = 0; i < commonPrefix; i++) {
                        if (breaks[i].renderer === 'table-row-spacer') {
                            expectedAuxPositions.add(breaks[i].pos + 2);
                        }
                    }
                    for (let i = bTail + 1; i < breaks.length; i++) {
                        if (breaks[i].renderer === 'table-row-spacer') {
                            expectedAuxPositions.add(breaks[i].pos + 2);
                        }
                    }
                    let preservedNonStructuralClean = true;
                    let matchedAuxCount = 0;
                    const toRemove: Decoration[] = [];
                    for (let i = 0; i < allInstalled.length; i++) {
                        const d = allInstalled[i];
                        if (d.from >= firstDiffPos && d.from < firstKeptSuffixFrom) {
                            toRemove.push(d);
                        } else if (!d.spec || d.spec.structural !== true) {
                            if (expectedAuxPositions.has(d.from)) {
                                matchedAuxCount++;
                            } else {
                                preservedNonStructuralClean = false;
                                break;
                            }
                        }
                    }
                    if (preservedNonStructuralClean && matchedAuxCount === expectedAuxPositions.size) {
                        const toAdd = breaks
                            .slice(commonPrefix, bTail + 1)
                            .flatMap(b => createDecorationFromDecision(b, this.layout, totalGapSize, this.view.state.doc, this.visualMode));
                        newSet = initialInstalledSet.remove(toRemove).add(this.view.state.doc, toAdd);
                        usedIncremental = true;
                    }
                }
            }
            if (!usedIncremental) {
                const decos = [
                    ...breaks.flatMap(b => createDecorationFromDecision(b, this.layout, totalGapSize, this.view.state.doc, this.visualMode)),
                    ...cellVisualDecos,
                    ...rowVisualDecos,
                ];
                newSet = DecorationSet.create(this.view.state.doc, decos);
            }
            let publicationResult: PaginationPublicationResult | void = undefined;
            if (this.decorationBridge) {
                publicationResult = this.decorationBridge.publish(this.view, newSet!, this.view.state.doc);
            } else {
                this.currentDecorations = newSet!;
                this.view.dispatch(this.view.state.tr.setMeta('pagination', true));
            }
            if (this.isDestroyed) {
                throw new Error('PaginationController: controller was destroyed during layout publication.');
            }
            this.pendingCyclePublishedChanges = true;
            this.lastPublishedLayoutSignature = layoutSignature;

            if (publicationResult && publicationResult.status === 'invalidated_by_doc_change') {
                this.prefixCache = null;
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

        // Atualizar cache de prefixo/sufixo somente em passes convergidos e íntegros (sem mutações, anomalias, bloqueios ou recusas)
        if (canSavePrefixCache && prePublishB0 && prePublishBLast) {
            this.prefixCache = {
                lastDoc: initialDoc,
                docSize,
                blockCount: blocks.length,
                layoutSignature,
                editorWidth: editorRect.width,
                fontSignature,
                fontsStatus,
                fontsCount,
                dpr,
                converged: true,
                firstBlockTopRel: prePublishB0.topRel,
                firstBlockBottomRel: prePublishB0.bottomRel,
                lastBlockTopRel: prePublishBLast.topRel,
                lastBlockBottomRel: prePublishBLast.bottomRel,
                checkpoints: newCheckpoints,
                dirtyStartPos: Infinity,
                dirtyEndPos: -1,
            };
        } else {
            this.prefixCache = null;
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

        const minPostRefusalPages = this.computePostRefusalMinPageCount(
            ctx,
            docSize,
            startY,
            usableHeight,
            totalGapSize,
            visualLinesCache
        );
        const projections = calculatePageProjections(breaks, this.layout, minPostRefusalPages);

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
        return isFlatParagraphCell(rowNode.firstChild, ADMITTED_VISUAL_TEXT_MARKS, { allowHardBreak: true });
    }

    private isEligibleFlatSingleRowMultiCellTable(candidate: BreakCandidate, admittedMarks?: ReadonlySet<string>): boolean {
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
            if (!isFlatParagraphCell(rowNode.child(c), admittedMarks, { allowHardBreak: true })) {
                return false;
            }
        }
        return true;
    }

    private isEligibleFlatMultiRowMultiCellTable(candidate: BreakCandidate, admittedMarks?: ReadonlySet<string>): boolean {
        if (
            candidate.kind !== 'table' ||
            candidate.tablePos === undefined ||
            !candidate.tableNode ||
            !candidate.map ||
            candidate.map.height < 2 ||
            candidate.map.width < 1
        ) {
            return false;
        }
        if (hasTabularAncestor(this.view.state.doc, candidate.tablePos)) {
            return false;
        }
        const tableNode = candidate.tableNode;
        if (tableNode.childCount !== candidate.map.height) return false;
        const allowHardBreak = true;
        for (let r = 0; r < tableNode.childCount; r++) {
            const rowNode = tableNode.child(r);
            if (!rowNode || rowNode.type.name !== 'tableRow' || rowNode.childCount !== candidate.map.width || rowNode.childCount < 1) {
                return false;
            }
            for (let c = 0; c < rowNode.childCount; c++) {
                if (!isFlatParagraphCell(rowNode.child(c), admittedMarks, { allowHardBreak })) {
                    return false;
                }
            }
        }
        return true;
    }

    private resolveRowTargetFromCandidate(candidate: BreakCandidate): CoordinatedRowTarget | null {
        const tablePos = candidate.tablePos;
        const tableNode = candidate.tableNode;
        if (tablePos === undefined || !tableNode || tableNode.childCount === 0) return null;
        let rowPos = tablePos + 1;
        for (let r = 0; r < tableNode.childCount; r++) {
            const rowNode = tableNode.child(r);
            const rowEnd = rowPos + rowNode.nodeSize;
            if (r === 0 && candidate.exactPos <= rowEnd) {
                return { rowIndex: 0, rowPos, rowEnd, rowNode };
            }
            if (candidate.exactPos >= rowPos && candidate.exactPos < rowEnd) {
                return { rowIndex: r, rowPos, rowEnd, rowNode };
            }
            if (r === tableNode.childCount - 1) {
                return { rowIndex: r, rowPos, rowEnd, rowNode };
            }
            rowPos = rowEnd;
        }
        return null;
    }

    private measureTableRowHeight(rowPos: number, rowNode: any): number {
        const rowDom = this.view.nodeDOM(rowPos) as HTMLElement | null;
        const hasRealCssLayout = Boolean(rowDom && rowDom.nodeType === 1 && typeof rowDom.offsetHeight === 'number' && rowDom.offsetHeight > 0);
        const hasInstanceRectMock = Boolean(rowDom && rowDom.nodeType === 1 && Object.prototype.hasOwnProperty.call(rowDom, 'getBoundingClientRect'));
        const rawAppliedRowGap = (rowDom && rowDom.nodeType === 1 && rowDom.classList?.contains('page-break-row'))
            ? parseFloat(rowDom.getAttribute('data-displacement') || '0')
            : 0;
        const appliedRowGap = (hasRealCssLayout && Number.isFinite(rawAppliedRowGap) && rawAppliedRowGap > 0)
            ? rawAppliedRowGap
            : 0;

        let minTop = Infinity;
        let maxBottom = -Infinity;
        let scanCellPos = rowPos + 1;
        const rowEnd = rowPos + rowNode.nodeSize;
        for (let c = 0; c < rowNode.childCount; c++) {
            const cellNode = rowNode.child(c);
            const cellFirst = Math.min(rowEnd - 1, scanCellPos + 1);
            const cellLast = Math.max(cellFirst, scanCellPos + cellNode.nodeSize - 2);
            try {
                const cTop = this.view.coordsAtPos(cellFirst);
                const cBot = this.view.coordsAtPos(cellLast);
                if (typeof cTop.top === 'number' && Number.isFinite(cTop.top) && (cTop.top !== 0 || cTop.bottom !== 0)) {
                    minTop = Math.min(minTop, cTop.top);
                }
                if (typeof cBot.bottom === 'number' && Number.isFinite(cBot.bottom) && (cBot.top !== 0 || cBot.bottom !== 0)) {
                    maxBottom = Math.max(maxBottom, cBot.bottom);
                }
            } catch {
                // Ignora posição não-mensurável em célula vazia/muda
            }
            scanCellPos += cellNode.nodeSize;
        }

        let rowHeight = (Number.isFinite(minTop) && Number.isFinite(maxBottom) && maxBottom > minTop)
            ? (maxBottom - minTop)
            : 0;
        if (rowDom && rowDom.nodeType === 1 && (hasRealCssLayout || hasInstanceRectMock)) {
            if (hasRealCssLayout) {
                rowHeight = Math.max(rowHeight, rowDom.offsetHeight - appliedRowGap);
            }
            if (typeof rowDom.getBoundingClientRect === 'function') {
                const rRect = rowDom.getBoundingClientRect();
                if (rRect.height > 0 && Number.isFinite(rRect.height)) {
                    rowHeight = Math.max(rowHeight, rRect.height - appliedRowGap);
                }
            }
        }
        return rowHeight;
    }

    private resolveOverflowingTableClosingCandidate(
        ctx: PlanningContext,
        tablePos: number,
        tableNode: any,
        closingPos: number,
        currentLastBreakPos: number,
        usableHeight: number,
        getCumulativeDisplacement: (atPos: number) => number
    ): BreakCandidate | null {
        const doc = this.view.state.doc;
        const docSize = doc.content.size;
        const tableEnd = tablePos + tableNode.nodeSize;
        const closingFirstCell = findFirstTableCellPos(doc, tablePos, tableNode);
        const closingMultiCellCandidate: BreakCandidate = {
            kind: 'table',
            exactPos: closingFirstCell ?? closingPos,
            naturalPos: closingPos,
            targetNeutralY: ctx.targetNeutralY,
            tableNode,
            tablePos,
            map: TableMap.get(tableNode),
            dom: this.view.nodeDOM(tablePos) as HTMLElement,
            lastBreakPos: currentLastBreakPos,
        };
        const isSingleEligible =
            (tablePos > currentLastBreakPos && this.isEligibleFlatSingleRowMultiCellTable(closingMultiCellCandidate)) ||
            this.isEligibleFlatSingleRowMultiCellTable(closingMultiCellCandidate, ADMITTED_VISUAL_TEXT_MARKS) ||
            this.isEligibleFlatSingleCellTable(closingMultiCellCandidate);

        if (isSingleEligible) {
            const closingBox = this.measureTableUnitBox(tablePos, ctx.targetNeutralY, usableHeight, getCumulativeDisplacement);
            if (closingBox) {
                const installedInsideTable =
                    getCumulativeDisplacement(Math.min(docSize, tableEnd)) -
                    getCumulativeDisplacement(Math.min(docSize, tablePos + 1));
                if (closingBox.tableBottomNeutral - installedInsideTable > ctx.targetNeutralY + 0.5) {
                    return closingMultiCellCandidate;
                }
            }
        }

        if (this.isEligibleFlatMultiRowMultiCellTable(closingMultiCellCandidate, ADMITTED_VISUAL_TEXT_MARKS)) {
            let rowPos = tablePos + 1;
            for (let r = 0; r < tableNode.childCount; r++) {
                const rowNode = tableNode.child(r);
                const rowEnd = rowPos + rowNode.nodeSize;
                if (
                    !ctx.isRegionBlockedInCurrentContext(rowPos, rowEnd) &&
                    currentLastBreakPos < rowEnd - 1 &&
                    rowEnd >= closingPos
                ) {
                    const rowDom = this.view.nodeDOM(rowPos) as HTMLElement | null;
                    if (rowDom && rowDom.nodeType === 1 && typeof rowDom.offsetHeight === 'number' && rowDom.offsetHeight > 0) {
                        const rRect = rowDom.getBoundingClientRect();
                        if (rRect.bottom > rRect.top && Number.isFinite(rRect.bottom)) {
                            const priorBeforeRow = getCumulativeDisplacement(Math.min(docSize, rowPos + 1));
                            const installedInRow =
                                getCumulativeDisplacement(Math.min(docSize, rowEnd)) - priorBeforeRow;
                            const rowBottomNeutral = rRect.bottom - priorBeforeRow - installedInRow;
                            if (rowBottomNeutral > ctx.targetNeutralY + 0.5) {
                                const rFirstCell = findFirstTableCellPos(doc, rowPos, rowNode);
                                return {
                                    ...closingMultiCellCandidate,
                                    exactPos: rFirstCell ?? closingPos,
                                    naturalPos: closingPos,
                                };
                            }
                        }
                    }
                }
                rowPos = rowEnd;
            }
        }
        return null;
    }

    private findTableClosingOverflowOnStep(
        ctx: PlanningContext,
        checkPos: number,
        nextScanPos: number,
        nextManualPos: number,
        usableHeight: number,
        getCumulativeDisplacement: (atPos: number) => number
    ): number | null {
        const res = this.view.state.doc.resolve(checkPos);
        let insideTableDepth = -1;
        for (let d = 1; d <= res.depth; d++) {
            if (res.node(d).type.name === 'table') {
                insideTableDepth = d;
                break;
            }
        }
        if (insideTableDepth <= 0) return null;

        const tablePos = res.before(insideTableDepth);
        const tableNode = res.node(insideTableDepth);
        const tableEnd = tablePos + tableNode.nodeSize;
        const closingPos = tableEnd - 1;
        const currentLastBreakPos = ctx.getLastBreakPos();

        if (
            ctx.isRegionBlockedInCurrentContext(tablePos, tableEnd) ||
            currentLastBreakPos >= closingPos
        ) {
            return null;
        }
        const crossingTableExit = nextScanPos >= tableEnd;
        const crossingManualCeiling =
            nextManualPos !== Infinity && nextManualPos > tablePos && nextScanPos >= nextManualPos;
        if (!crossingTableExit && !crossingManualCeiling) {
            // Para M×N assimétrica, verificar saída iminente de uma linha intermediária cujo início/final curto
            // ainda está abaixo de targetNeutralY enquanto outra célula da mesma linha já excedeu targetNeutralY.
            let rPos = tablePos + 1;
            for (let r = 0; r < tableNode.childCount - 1; r++) {
                const rNode = tableNode.child(r);
                const rEnd = rPos + rNode.nodeSize;
                if (
                    checkPos >= rPos &&
                    checkPos < rEnd &&
                    nextScanPos >= rEnd &&
                    currentLastBreakPos < rEnd - 1 &&
                    !ctx.isRegionBlockedInCurrentContext(rPos, rEnd)
                ) {
                    const rowCandidate: BreakCandidate = {
                        kind: 'table',
                        exactPos: rPos + 1,
                        naturalPos: rEnd - 1,
                        targetNeutralY: ctx.targetNeutralY,
                        tableNode,
                        tablePos,
                        map: TableMap.get(tableNode),
                        dom: this.view.nodeDOM(tablePos) as HTMLElement,
                        lastBreakPos: currentLastBreakPos,
                    };
                    if (this.isEligibleFlatMultiRowMultiCellTable(rowCandidate, ADMITTED_VISUAL_TEXT_MARKS)) {
                        const docSize = this.view.state.doc.content.size;
                        const rowDom = this.view.nodeDOM(rPos) as HTMLElement | null;
                        if (rowDom && rowDom.nodeType === 1 && typeof rowDom.offsetHeight === 'number' && rowDom.offsetHeight > 0) {
                            const rRect = rowDom.getBoundingClientRect();
                            if (rRect.bottom > rRect.top && Number.isFinite(rRect.bottom)) {
                                const priorBeforeRow = getCumulativeDisplacement(Math.min(docSize, rPos + 1));
                                const installedInRow =
                                    getCumulativeDisplacement(Math.min(docSize, rEnd)) - priorBeforeRow;
                                const rowBottomNeutral = rRect.bottom - priorBeforeRow - installedInRow;
                                if (rowBottomNeutral > ctx.targetNeutralY + 0.5) {
                                    // Evitar retorno inter-célula no fechamento da linha (rEnd - 1), que não pertence a nenhuma
                                    // célula nem à fronteira da linha seguinte; ancorar na última célula da própria linha r.
                                    const lastCellIdx = rNode.childCount - 1;
                                    if (lastCellIdx >= 0) {
                                        let lastCellPos = rPos + 1;
                                        for (let c = 0; c < lastCellIdx; c++) {
                                            lastCellPos += rNode.child(c).nodeSize;
                                        }
                                        const lastCellNode = rNode.child(lastCellIdx);
                                        const rowCellAnchorPos = Math.max(
                                            lastCellPos,
                                            lastCellPos + lastCellNode.nodeSize - 1
                                        );
                                        if (rowCellAnchorPos > currentLastBreakPos) {
                                            return rowCellAnchorPos;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                rPos = rEnd;
            }
            return null;
        }

        const candidate = this.resolveOverflowingTableClosingCandidate(
            ctx,
            tablePos,
            tableNode,
            closingPos,
            currentLastBreakPos,
            usableHeight,
            getCumulativeDisplacement
        );
        return candidate ? closingPos : null;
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
        const hasRealCssLayout =
            (typeof tableEl.offsetHeight === 'number' && tableEl.offsetHeight > 0) ||
            (rawDom !== null && typeof rawDom.offsetHeight === 'number' && rawDom.offsetHeight > 0);
        const hasInstanceRectMock =
            Object.prototype.hasOwnProperty.call(tableEl, 'getBoundingClientRect') ||
            (rawDom !== null && Object.prototype.hasOwnProperty.call(rawDom, 'getBoundingClientRect'));
        if (!hasRealCssLayout && !hasInstanceRectMock) return null;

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
        targetLine: { top: number; bottom: number },
        options?: { includeHardBreak?: boolean }
    ): number | null {
        const includeHardBreak = Boolean(options?.includeHardBreak);
        const walker = document.createTreeWalker(
            paraDom,
            includeHardBreak ? (NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT) : NodeFilter.SHOW_TEXT,
            {
                acceptNode(n) {
                    if (n.nodeType === Node.ELEMENT_NODE) {
                        const el = n as Element;
                        if (el.closest?.('.page-break-widget')) return NodeFilter.FILTER_REJECT;
                        return includeHardBreak &&
                            el.tagName.toUpperCase() === 'BR' &&
                            !el.classList?.contains('ProseMirror-trailingBreak')
                            ? NodeFilter.FILTER_ACCEPT
                            : NodeFilter.FILTER_SKIP;
                    }
                    const parent = n.parentElement;
                    if (parent && parent.closest?.('.page-break-widget')) return NodeFilter.FILTER_REJECT;
                    return n.textContent && n.textContent.length > 0 ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
                }
            }
        );
        let cur = walker.nextNode();
        const chRange = document.createRange();
        while (cur) {
            if (cur.nodeType === Node.TEXT_NODE) {
                const tn = cur as Text;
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
            } else if (includeHardBreak && cur.nodeType === Node.ELEMENT_NODE) {
                const brEl = cur as Element;
                chRange.selectNode(brEl);
                let rcs: ArrayLike<DOMRect> = chRange.getClientRects();
                if (rcs.length === 0 && typeof brEl.getBoundingClientRect === 'function') {
                    const brRect = brEl.getBoundingClientRect();
                    if (brRect.height > 0) rcs = [brRect];
                }
                for (let ri = 0; ri < rcs.length; ri++) {
                    const rc = rcs[ri];
                    if (rc.height <= 0) continue;
                    const mid = (rc.top + rc.bottom) / 2;
                    if (mid >= targetLine.top - 0.5 && mid <= targetLine.bottom + 0.5) {
                        return this.view.posAtDOM(brEl, 0);
                    }
                }
            }
            cur = walker.nextNode();
        }
        return null;
    }

    private getCellVerticalAlignCompensation(cellDom: HTMLElement | null): number {
        if (!cellDom || cellDom.classList.contains('document-fragmented-cell')) return 0;
        const cs = window.getComputedStyle(cellDom);
        if (cs.verticalAlign === 'top') return 0;

        let firstContentEl: HTMLElement | null = null;
        for (let i = 0; i < cellDom.children.length; i++) {
            const ch = cellDom.children[i] as HTMLElement;
            if (
                ch.classList.contains('page-break-widget') ||
                ch.classList.contains('document-cell-fragment-overlay')
            ) {
                continue;
            }
            firstContentEl = ch;
            break;
        }
        if (!firstContentEl) return 0;

        const tdRect = cellDom.getBoundingClientRect();
        const childRect = firstContentEl.getBoundingClientRect();
        if (!Number.isFinite(tdRect.top) || !Number.isFinite(childRect.top)) return 0;

        const tableEl = cellDom.closest('table');
        const collapse = tableEl ? window.getComputedStyle(tableEl).borderCollapse === 'collapse' : false;
        const rawBorderTop = parseFloat(cs.borderTopWidth) || 0;
        const borderTop = collapse ? rawBorderTop * 0.5 : rawBorderTop;
        const padTop = parseFloat(cs.paddingTop) || 0;
        const marginTop = parseFloat(window.getComputedStyle(firstContentEl).marginTop) || 0;
        const expectedTop = tdRect.top + borderTop + padTop + marginTop;
        return Math.max(0, childRect.top - expectedTop);
    }

    private resolveNextAdmissiblePostRefusalBoundary(
        minPosExclusive: number,
        nextManualPos: number,
        docSize: number,
        targetNeutralY: number,
        visualLinesCache: Map<HTMLElement, DOMRect[]>,
        refusedUnitEnd?: number
    ):
        | { kind: 'candidate'; exactPos: number }
        | { kind: 'hit_manual'; manualPos: number }
        | { kind: 'insufficient_exhausted' } {
        const doc = this.view.state.doc;
        const limitPos = nextManualPos !== Infinity ? Math.min(docSize, nextManualPos) : docSize;
        let cursor = 0;

        for (let ci = 0; ci < doc.childCount; ci++) {
            const child = doc.child(ci);
            const nodePos = cursor;
            const nodeEnd = cursor + child.nodeSize;
            cursor = nodeEnd;

            if (nodeEnd <= minPosExclusive) {
                continue;
            }
            if (nextManualPos !== Infinity && nodePos >= nextManualPos) {
                return { kind: 'hit_manual', manualPos: nextManualPos };
            }
            if (nodePos >= limitPos) {
                break;
            }

            if (child.type.name === this.manualBreakNodeName) {
                return { kind: 'hit_manual', manualPos: nodePos };
            }

            if (child.type.name === 'table') {
                if (nodePos > minPosExclusive) {
                    return { kind: 'candidate', exactPos: Math.min(limitPos, nodePos + 1) };
                }
                if (refusedUnitEnd !== undefined && refusedUnitEnd > nodePos && refusedUnitEnd < nodeEnd) {
                    let rowCursor = nodePos + 1;
                    for (let r = 0; r < child.childCount; r++) {
                        const rowChild = child.child(r);
                        const rowEnd = rowCursor + rowChild.nodeSize;
                        if (rowCursor >= refusedUnitEnd && rowCursor > minPosExclusive && rowCursor < limitPos) {
                            const cellPos = findFirstTableCellPos(doc, rowCursor, rowChild);
                            return { kind: 'candidate', exactPos: Math.min(limitPos, cellPos ?? (rowCursor + 1)) };
                        }
                        rowCursor = rowEnd;
                    }
                }
                continue;
            }

            // Não gerar quebra automática apenas para empurrar parágrafo final vazio no fim do documento
            if (child.type.name === 'paragraph' && child.content.size === 0 && nodeEnd === docSize) {
                continue;
            }

            const blockStart = nodePos + 1;
            const blockEnd = nodeEnd - 1;
            if (nodePos > minPosExclusive && blockStart > minPosExclusive) {
                const testCand: BreakCandidate = {
                    kind: 'linear',
                    exactPos: blockStart,
                    naturalPos: blockStart,
                    targetNeutralY,
                    isParagraph: child.type.name === 'paragraph',
                    blockStart,
                    blockEnd,
                    lines: [],
                    naturalLineIndex: 0,
                    hasHeadingBefore: false,
                    headingPos: -1,
                    headingNode: null,
                    lastBreakPos: minPosExclusive,
                };
                const rawBlockDom = this.view.nodeDOM(nodePos);
                if (rawBlockDom && rawBlockDom.nodeType === 1) {
                    testCand.dom = rawBlockDom as HTMLElement;
                }
                const probeDecision = evaluateLinearPolicies(testCand, this.view, this.layout);
                if (probeDecision.status === 'accepted' && probeDecision.pos > minPosExclusive && probeDecision.pos < limitPos) {
                    return { kind: 'candidate', exactPos: blockStart };
                }
            }

            // Se o bloco já começou <= minPosExclusive (ou teve K=0 puxado para trás), só avança se possuir linha interna admissível pelas políticas
            if (child.isTextblock) {
                const rawDom = this.view.nodeDOM(nodePos) || this.view.nodeDOM(blockStart);
                const blockDom = rawDom ? (rawDom.nodeType === 1 ? rawDom : rawDom.parentElement) as HTMLElement | null : null;
                if (blockDom) {
                    let lines = visualLinesCache.get(blockDom) || [];
                    if (lines.length === 0 && !visualLinesCache.has(blockDom)) {
                        lines = getVisualLines(blockDom).map(l => new DOMRect(
                            Math.min(...l.rects.map(r => r.left)),
                            l.top,
                            Math.max(...l.rects.map(r => r.right)) - Math.min(...l.rects.map(r => r.left)),
                            l.bottom - l.top
                        ));
                        visualLinesCache.set(blockDom, lines);
                    }
                    for (let li = 1; li < lines.length; li++) {
                        const linePos = resolveBlockLinePosition(
                            {
                                kind: 'linear',
                                exactPos: blockStart,
                                naturalPos: blockStart,
                                targetNeutralY,
                                isParagraph: child.type.name === 'paragraph',
                                blockStart,
                                blockEnd,
                                dom: blockDom,
                                lines,
                                lastBreakPos: minPosExclusive,
                            },
                            li,
                            this.view
                        );
                        if (linePos === null || linePos <= minPosExclusive || linePos >= limitPos) {
                            continue;
                        }
                        const lineDecision = evaluateLinearPolicies(
                            {
                                kind: 'linear',
                                exactPos: linePos,
                                naturalPos: linePos,
                                targetNeutralY,
                                isParagraph: child.type.name === 'paragraph',
                                blockStart,
                                blockEnd,
                                dom: blockDom,
                                lines,
                                naturalLineIndex: li,
                                hasHeadingBefore: false,
                                headingPos: -1,
                                headingNode: null,
                                lastBreakPos: minPosExclusive,
                            },
                            this.view,
                            this.layout
                        );
                        if (lineDecision.status === 'accepted' && lineDecision.pos > minPosExclusive && lineDecision.pos < limitPos) {
                            return { kind: 'candidate', exactPos: lineDecision.pos };
                        }
                    }
                }
            }
        }

        if (nextManualPos !== Infinity && nextManualPos >= minPosExclusive) {
            return { kind: 'hit_manual', manualPos: nextManualPos };
        }
        return { kind: 'insufficient_exhausted' };
    }

    private hasMeasuredDomLayout(el: HTMLElement | null): boolean {
        if (!el || el.nodeType !== 1) return false;
        const hasRealCssLayout = typeof el.offsetHeight === 'number' && el.offsetHeight > 0;
        const hasInstanceRectMock = Object.prototype.hasOwnProperty.call(el, 'getBoundingClientRect');
        return hasRealCssLayout || hasInstanceRectMock;
    }

    private resolveCoordinatedIntrarowBreak(
        candidate: BreakCandidate,
        targetNeutralY: number,
        currentLastBreakPos: number,
        usableHeight: number,
        totalGapSize: number,
        existingRowIntrapars: number,
        prevMeta: {
            tablePos?: number;
            tableEnd?: number;
            rowPos?: number;
            rowEnd?: number;
            rowIndex?: number;
            cellCount: number;
            boundaries: CoordinatedRowBoundaryRecord[];
        } | undefined,
        getCumulativeDisplacement: (atPos: number) => number,
        targetRow?: CoordinatedRowTarget
    ): CoordinatedIntrarowOutcome {
        const tablePos = candidate.tablePos!;
        const tableNode = candidate.tableNode!;
        const rowIndex = targetRow?.rowIndex ?? 0;
        const rowPos = targetRow?.rowPos ?? (tablePos + 1);
        const rowNode = targetRow?.rowNode ?? tableNode.firstChild;
        const isMultiRow = Boolean(candidate.map && candidate.map.height >= 2);
        const minCells = isMultiRow ? 1 : 2;
        if (!rowNode || rowNode.type.name !== 'tableRow' || rowNode.childCount < minCells) {
            return {
                status: 'inconclusive',
                reason: 'unavailable_row_target',
                missingDetail: 'Nó tableRow alvo ausente ou sem células suficientes para avaliação coordenada.',
            };
        }

        const priorBeforeRow = getCumulativeDisplacement(rowPos + 1);
        const sheetBottomScreen =
            existingRowIntrapars > 0 && prevMeta && prevMeta.boundaries.length >= existingRowIntrapars
                ? prevMeta.boundaries[existingRowIntrapars - 1].sheetBottomScreen + totalGapSize + usableHeight
                : priorBeforeRow + targetNeutralY;
        const nextSheetTopScreen = sheetBottomScreen + totalGapSize;
        if (!Number.isFinite(priorBeforeRow) || !Number.isFinite(sheetBottomScreen) || !Number.isFinite(nextSheetTopScreen)) {
            return {
                status: 'inconclusive',
                reason: 'non_finite_displacement',
                missingDetail: `Deslocamento ou limite de folha não-finito em rowPos=${rowPos}.`,
            };
        }

        const viewDomEl = this.view.dom as HTMLElement | null;
        const viewHasCssLayout = Boolean(viewDomEl && typeof viewDomEl.offsetHeight === 'number' && viewDomEl.offsetHeight > 0);
        const rowDomEl = this.view.nodeDOM(rowPos) as HTMLElement | null;
        let anyRowOrCellDomLayout = this.hasMeasuredDomLayout(rowDomEl);

        // 1. Transporte de entrada da linha (para M×N também cobre R < H_row <= U sem acionar table_integral_transport)
        const entryGuardPos = rowIndex === 0 ? tablePos : rowPos;
        if (existingRowIntrapars === 0 && currentLastBreakPos < entryGuardPos) {
            let anyFirstUnitOverflows = false;
            let maxOverflowFirstHeight = 0;
            let firstOverflowBottom = 0;
            let indivisibleExceedsCell: number | null = null;

            let scanCellPos = rowPos + 1;
            for (let c = 0; c < rowNode.childCount; c++) {
                const cellNode = rowNode.child(c);
                const cellDom = this.view.nodeDOM(scanCellPos) as HTMLElement | null;
                if (this.hasMeasuredDomLayout(cellDom)) {
                    anyRowOrCellDomLayout = true;
                }
                const vAlignComp = this.getCellVerticalAlignCompensation(cellDom);
                const firstChild = cellNode.childCount > 0 ? cellNode.child(0) : null;
                if (firstChild && Number.isFinite(vAlignComp)) {
                    const firstParaPos = scanCellPos + 1;
                    const paraDom = this.view.nodeDOM(firstParaPos) as HTMLElement | null;
                    if (this.hasMeasuredDomLayout(paraDom)) {
                        anyRowOrCellDomLayout = true;
                    }
                    if (paraDom && paraDom.isConnected) {
                        const lines = firstChild.content.size === 0 ? [] : getVisualLines(paraDom);
                        if (lines.length > 0) {
                            const l0 = lines[0];
                            if (Number.isFinite(l0.top) && Number.isFinite(l0.bottom) && l0.bottom >= l0.top) {
                                const lineHeight = l0.bottom - l0.top;
                                if ((l0.bottom - vAlignComp) > sheetBottomScreen + 0.5) {
                                    anyFirstUnitOverflows = true;
                                    firstOverflowBottom = l0.bottom - vAlignComp;
                                    maxOverflowFirstHeight = Math.max(maxOverflowFirstHeight, lineHeight);
                                    if (lineHeight > usableHeight + 0.5 && indivisibleExceedsCell === null) {
                                        indivisibleExceedsCell = c;
                                    }
                                }
                            }
                        } else {
                            const pRect = paraDom.getBoundingClientRect();
                            if (
                                Number.isFinite(pRect.top) &&
                                Number.isFinite(pRect.bottom) &&
                                Number.isFinite(pRect.height) &&
                                pRect.height > 0 &&
                                !isDegenerateZeroRect(pRect) &&
                                (pRect.bottom - vAlignComp) > sheetBottomScreen + 0.5
                            ) {
                                anyFirstUnitOverflows = true;
                                firstOverflowBottom = pRect.bottom - vAlignComp;
                                maxOverflowFirstHeight = Math.max(maxOverflowFirstHeight, pRect.height);
                                if (pRect.height > usableHeight + 0.5 && indivisibleExceedsCell === null) {
                                    indivisibleExceedsCell = c;
                                }
                            }
                        }
                    }
                }
                scanCellPos += cellNode.nodeSize;
            }

            if (indivisibleExceedsCell !== null) {
                return {
                    status: 'conclusive_impediment',
                    reason: 'indivisible_unit_exceeds_usable_height',
                    failingCellIndex: indivisibleExceedsCell,
                    message: `Unidade inicial indivisível da célula c=${indivisibleExceedsCell} excede a altura útil da folha (${usableHeight}px).`,
                };
            }

            const hasMeasurableRowBox = this.hasMeasuredDomLayout(rowDomEl);
            const rowRectBottom = hasMeasurableRowBox ? rowDomEl!.getBoundingClientRect().bottom : NaN;
            let anyRowOverflows = anyFirstUnitOverflows;
            if (!anyRowOverflows && isMultiRow) {
                if (Number.isFinite(rowRectBottom)) {
                    anyRowOverflows = rowRectBottom > sheetBottomScreen + 0.5;
                } else if (!viewHasCssLayout && !anyRowOrCellDomLayout) {
                    const rowEnd = rowPos + rowNode.nodeSize;
                    let maxCoordsBottom = -Infinity;
                    let cPosScan = rowPos + 1;
                    for (let c = 0; c < rowNode.childCount; c++) {
                        const cNode = rowNode.child(c);
                        const cLast = Math.max(cPosScan + 1, Math.min(rowEnd - 1, cPosScan + cNode.nodeSize - 2));
                        try {
                            const cBot = this.view.coordsAtPos(cLast);
                            if (typeof cBot.bottom === 'number' && Number.isFinite(cBot.bottom) && (cBot.top !== 0 || cBot.bottom !== 0)) {
                                maxCoordsBottom = Math.max(maxCoordsBottom, cBot.bottom);
                            }
                        } catch {
                            // Ignora posição não-mensurável em célula vazia
                        }
                        cPosScan += cNode.nodeSize;
                    }
                    anyRowOverflows = Number.isFinite(maxCoordsBottom) && maxCoordsBottom > sheetBottomScreen + 0.5;
                }
            }

            const wholeRowFitsOnePage =
                isMultiRow && anyRowOverflows && this.measureTableRowHeight(rowPos, rowNode) <= usableHeight;
            if (anyFirstUnitOverflows || wholeRowFitsOnePage) {
                const priorBeforeEntry = rowIndex === 0
                    ? getCumulativeDisplacement(tablePos + 1)
                    : getCumulativeDisplacement(rowPos);
                const entryEl = rowIndex === 0
                    ? resolveTableDomElement(this.view.nodeDOM(tablePos) as HTMLElement | null)
                    : (this.view.nodeDOM(rowPos) as HTMLElement | null);
                const rawEntryTop = entryEl ? entryEl.getBoundingClientRect().top : NaN;
                const rowTopNeutral = (entryEl && Number.isFinite(rawEntryTop))
                    ? (rawEntryTop - priorBeforeEntry)
                    : (firstOverflowBottom - maxOverflowFirstHeight - priorBeforeEntry);
                const pageTopNeutral = targetNeutralY - usableHeight;
                if (
                    Number.isFinite(rowTopNeutral) &&
                    Number.isFinite(pageTopNeutral) &&
                    rowTopNeutral > pageTopNeutral + 1 &&
                    (wholeRowFitsOnePage || maxOverflowFirstHeight <= usableHeight)
                ) {
                    if (rowIndex === 0) {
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
                            },
                        };
                    }
                    return {
                        status: 'accepted',
                        kind: 'row_transport',
                        decision: {
                            status: 'accepted',
                            pos: rowPos,
                            effectiveDisplacement: 0,
                            reasons: ['natural_table_row'],
                            renderer: 'table-row-spacer',
                            colspan: rowNode.childCount,
                            origin: 'automatic',
                        },
                    };
                }
            }
        }

        // 2. Planejamento coordenado por célula para a fronteira física k = existingRowIntrapars
        const perCellSplits = new Map<number, CoordinatedCellSplit>();
        let unresolvableOverflow: {
            reason: 'indivisible_unit_exceeds_usable_height' | 'unresolvable_first_unit_overflow';
            failingCellIndex: number;
            message: string;
        } | null = null;
        let unavailableInfo: {
            reason: 'unavailable_cell_dom' | 'unavailable_para_dom' | 'degenerate_or_nonfinite_geometry';
            detail: string;
        } | null = null;
        let measuredCellCount = 0;
        let cellPos = rowPos + 1;

        for (let c = 0; c < rowNode.childCount; c++) {
            const cellNode = rowNode.child(c);
            const cellDom = this.view.nodeDOM(cellPos) as HTMLElement | null;
            if (!cellDom || !cellDom.isConnected) {
                if (!unavailableInfo) {
                    unavailableInfo = {
                        reason: 'unavailable_cell_dom',
                        detail: `DOM da célula c=${c} em pos=${cellPos} ausente ou desconectado.`,
                    };
                }
                cellPos += cellNode.nodeSize;
                continue;
            }
            if (this.hasMeasuredDomLayout(cellDom)) {
                anyRowOrCellDomLayout = true;
            }

            const vAlignComp = this.getCellVerticalAlignCompensation(cellDom);
            if (!Number.isFinite(vAlignComp)) {
                if (!unavailableInfo) {
                    unavailableInfo = {
                        reason: 'degenerate_or_nonfinite_geometry',
                        detail: `Compensação vertical não-finita na célula c=${c}.`,
                    };
                }
                cellPos += cellNode.nodeSize;
                continue;
            }

            const prevBoundary = prevMeta && prevMeta.boundaries.length > 0
                ? prevMeta.boundaries[prevMeta.boundaries.length - 1]
                : null;
            const prevCellSplitPos = prevBoundary?.perCellSplits.get(c)?.pos ?? -1;
            const minAllowedCellPos = Math.max(currentLastBreakPos, prevCellSplitPos);

            const spacerEls = Array.from(cellDom.querySelectorAll('.page-break-widget[data-intrapar-spacer="true"]')) as HTMLElement[];
            const spacerInfos = spacerEls.map(el => {
                const attrDisp = parseFloat(el.getAttribute('data-displacement') || '0');
                const rect = el.getBoundingClientRect();
                return {
                    bottom: rect.bottom,
                    disp: Number.isFinite(attrDisp) && attrDisp > 0 ? attrDisp : rect.height,
                };
            });

            // Deslocamentos planejados neste passe ainda não materializados no DOM (ou delta em relação ao já instalado)
            const getPendingIntraDisp = (linePos: number, rawTop: number): number => {
                if (!prevMeta) return 0;
                let add = 0;
                const installedCount = Math.min(spacerInfos.length, existingRowIntrapars);
                for (let j = 0; j < installedCount; j++) {
                    const prevSplit = prevMeta.boundaries[j]?.perCellSplits.get(c);
                    const installedInfo = spacerInfos[j];
                    if (
                        prevSplit &&
                        installedInfo &&
                        Number.isFinite(installedInfo.bottom) &&
                        Number.isFinite(installedInfo.disp) &&
                        rawTop >= installedInfo.bottom - 1 &&
                        Math.abs(prevSplit.disp - installedInfo.disp) > 0.5
                    ) {
                        add += prevSplit.disp - installedInfo.disp;
                    }
                }
                for (let j = spacerInfos.length; j < existingRowIntrapars; j++) {
                    const prevSplit = prevMeta.boundaries[j]?.perCellSplits.get(c);
                    if (prevSplit && (linePos >= prevSplit.pos || rawTop >= prevSplit.overflowTopScreen - 1)) {
                        add += prevSplit.disp;
                    }
                }
                return add;
            };

            // Neutralizar apenas spacers desta célula instalados em fronteiras posteriores (>= existingRowIntrapars)
            const getFutureDispForTop = (rawTop: number): number => {
                let sub = 0;
                for (let si = existingRowIntrapars; si < spacerInfos.length; si++) {
                    if (rawTop >= spacerInfos[si].bottom - 1) {
                        sub += spacerInfos[si].disp;
                    }
                }
                return sub;
            };

            const cellPadBottom =
                (parseFloat(window.getComputedStyle(cellDom).paddingBottom) || 0) +
                (parseFloat(window.getComputedStyle(cellDom).borderBottomWidth) || 0);

            let cellOverflowed = false;
            let cellSplit: CoordinatedCellSplit | null = null;
            let cellHadUnavailableChild = false;
            let cellOverflowReason: 'indivisible_unit_exceeds_usable_height' | 'unresolvable_first_unit_overflow' =
                'unresolvable_first_unit_overflow';
            let childPos = cellPos + 1;

            for (let childIdx = 0; childIdx < cellNode.childCount; childIdx++) {
                const child = cellNode.child(childIdx);
                const childSize = child.nodeSize;
                const childEnd = childPos + childSize;

                if (childEnd > minAllowedCellPos) {
                    const paraDom = this.view.nodeDOM(childPos) as HTMLElement | null;
                    if (!paraDom || !paraDom.isConnected) {
                        cellHadUnavailableChild = true;
                        if (!unavailableInfo) {
                            unavailableInfo = {
                                reason: 'unavailable_para_dom',
                                detail: `DOM do bloco filho child=${childIdx} na célula c=${c} (pos=${childPos}) ausente ou desconectado.`,
                            };
                        }
                        childPos += childSize;
                        continue;
                    }
                    if (this.hasMeasuredDomLayout(paraDom)) {
                        anyRowOrCellDomLayout = true;
                    }

                    const lines = child.content.size === 0 ? [] : getVisualLines(paraDom);
                    const extraBottom = childIdx === cellNode.childCount - 1 ? cellPadBottom : 0;

                    if (lines.length === 0) {
                        const pRect = paraDom.getBoundingClientRect();
                        if (!Number.isFinite(pRect.top) || !Number.isFinite(pRect.bottom) || !Number.isFinite(pRect.height)) {
                            cellHadUnavailableChild = true;
                            if (!unavailableInfo) {
                                unavailableInfo = {
                                    reason: 'degenerate_or_nonfinite_geometry',
                                    detail: `Geometria não-finita em bloco sem linhas visuais c=${c}, child=${childIdx}.`,
                                };
                            }
                        } else if (pRect.height > 0 && !isDegenerateZeroRect(pRect)) {
                            const rawTop = pRect.top - vAlignComp;
                            const rawBottom = pRect.bottom - vAlignComp;
                            const pendingAdd = getPendingIntraDisp(childPos, rawTop);
                            const sub = getFutureDispForTop(rawTop);
                            const adjTop = rawTop + pendingAdd - sub;
                            const adjBottom = (rawBottom + extraBottom) + pendingAdd - sub;
                            if (adjBottom > sheetBottomScreen + 0.5) {
                                cellOverflowed = true;
                                if (pRect.height > usableHeight + 0.5) {
                                    cellOverflowReason = 'indivisible_unit_exceeds_usable_height';
                                }
                                if (childIdx > 0 && childPos > minAllowedCellPos) {
                                    cellSplit = {
                                        pos: childPos,
                                        overflowTopScreen: adjTop,
                                        disp: Math.max(totalGapSize, nextSheetTopScreen - adjTop),
                                    };
                                }
                                break;
                            }
                        } else if (child.content.size > 0 || viewHasCssLayout || anyRowOrCellDomLayout) {
                            cellHadUnavailableChild = true;
                            if (!unavailableInfo) {
                                unavailableInfo = {
                                    reason: 'degenerate_or_nonfinite_geometry',
                                    detail: `Bloco sem geometria válida (zero/degenerada) em c=${c}, child=${childIdx}.`,
                                };
                            }
                        }
                    } else {
                        const hasInvalidLine = lines.some(
                            l => !Number.isFinite(l.top) || !Number.isFinite(l.bottom) || l.bottom < l.top
                        );
                        if (hasInvalidLine) {
                            cellHadUnavailableChild = true;
                            if (!unavailableInfo) {
                                unavailableInfo = {
                                    reason: 'degenerate_or_nonfinite_geometry',
                                    detail: `Coordenadas de linha visual inválidas em c=${c}, child=${childIdx}.`,
                                };
                            }
                            childPos += childSize;
                            continue;
                        }

                        let lastFittingIdx = -1;
                        let firstOverflowIdx = -1;
                        for (let li = 0; li < lines.length; li++) {
                            const l = lines[li];
                            const rawTop = l.top - vAlignComp;
                            const rawBottom = l.bottom - vAlignComp;
                            if (
                                existingRowIntrapars > 0 &&
                                spacerInfos.length >= existingRowIntrapars &&
                                rawTop < spacerInfos[existingRowIntrapars - 1].bottom - 1
                            ) {
                                lastFittingIdx = li;
                                continue;
                            }
                            const pendingAdd = getPendingIntraDisp(childPos + 1, rawTop);
                            const sub = getFutureDispForTop(rawTop);
                            const effectiveExtra = li === lines.length - 1 ? extraBottom : 0;
                            const adjBottom = (rawBottom + effectiveExtra) + pendingAdd - sub;
                            if (adjBottom <= sheetBottomScreen + 0.5) {
                                lastFittingIdx = li;
                            } else {
                                firstOverflowIdx = li;
                                break;
                            }
                        }

                        if (firstOverflowIdx !== -1) {
                            cellOverflowed = true;
                            const overflowLine = lines[firstOverflowIdx];
                            if ((overflowLine.bottom - overflowLine.top) > usableHeight + 0.5) {
                                cellOverflowReason = 'indivisible_unit_exceeds_usable_height';
                            }
                            const rawOverflowTop = overflowLine.top - vAlignComp;
                            const splitPos = lastFittingIdx === -1
                                ? childPos
                                : this.findFirstPosOnVisualLine(paraDom, overflowLine, { includeHardBreak: true });
                            const pendingAdd = getPendingIntraDisp(splitPos ?? childPos, rawOverflowTop);
                            const overflowSub = getFutureDispForTop(rawOverflowTop);
                            const overflowTopScreen = rawOverflowTop + pendingAdd - overflowSub;

                            if (lastFittingIdx === -1) {
                                if (childIdx > 0 && childPos > minAllowedCellPos) {
                                    cellSplit = {
                                        pos: childPos,
                                        overflowTopScreen,
                                        disp: Math.max(totalGapSize, nextSheetTopScreen - overflowTopScreen),
                                    };
                                }
                            } else if (splitPos !== null && splitPos > minAllowedCellPos) {
                                cellSplit = {
                                    pos: splitPos,
                                    overflowTopScreen,
                                    disp: Math.max(totalGapSize, nextSheetTopScreen - overflowTopScreen),
                                };
                            }
                            break;
                        }
                    }
                }
                childPos += childSize;
            }

            if (cellOverflowed) {
                if (!cellSplit) {
                    unresolvableOverflow = {
                        reason: cellOverflowReason,
                        failingCellIndex: c,
                        message: cellOverflowReason === 'indivisible_unit_exceeds_usable_height'
                            ? `Unidade visual da célula c=${c} excede a altura útil (${usableHeight}px) e impede divisão.`
                            : `Transbordamento inicial sem fronteira divisível válida na célula c=${c}.`,
                    };
                    break;
                }
                perCellSplits.set(c, cellSplit);
            } else if (!cellHadUnavailableChild) {
                measuredCellCount++;
            }

            cellPos += cellNode.nodeSize;
        }

        if (unresolvableOverflow) {
            return {
                status: 'conclusive_impediment',
                reason: unresolvableOverflow.reason,
                failingCellIndex: unresolvableOverflow.failingCellIndex,
                message: unresolvableOverflow.message,
            };
        }

        const buildHeightEstimateMeta = () => {
            const estimatedRowHeight = this.measureTableRowHeight(rowPos, rowNode);
            if (!Number.isFinite(estimatedRowHeight) || estimatedRowHeight <= 0) {
                return {};
            }
            return {
                estimatedRowHeight,
                exceedsUsableHeight: estimatedRowHeight > usableHeight + 0.5,
            };
        };

        if (perCellSplits.size === 0) {
            if (unavailableInfo) {
                return {
                    status: 'inconclusive',
                    reason: unavailableInfo.reason,
                    missingDetail: unavailableInfo.detail,
                    ...buildHeightEstimateMeta(),
                };
            }
            return {
                status: 'contained',
                reason: existingRowIntrapars > 0 ? 'remaining_parcels_contained' : 'no_overflow',
                existingBoundariesCount: existingRowIntrapars,
                measuredCellCount,
                sheetBottomScreen,
            };
        }

        if (existingRowIntrapars >= MAX_INTRAPAR_BREAKS_PER_CELL) {
            return {
                status: 'limit_exceeded',
                message: `Linha excedeu o limite de ${MAX_INTRAPAR_BREAKS_PER_CELL} fronteiras internas (até 3 áreas úteis).`,
            };
        }

        if (unavailableInfo) {
            return {
                status: 'inconclusive',
                reason: unavailableInfo.reason,
                missingDetail: unavailableInfo.detail,
                ...buildHeightEstimateMeta(),
            };
        }

        let anchorPos = Infinity;
        let anchorSplit: CoordinatedCellSplit | null = null;
        for (const split of perCellSplits.values()) {
            if (split.pos < anchorPos) {
                anchorPos = split.pos;
                anchorSplit = split;
            }
        }
        if (!anchorSplit || !Number.isFinite(anchorPos)) {
            return {
                status: 'inconclusive',
                reason: 'degenerate_or_nonfinite_geometry',
                missingDetail: 'Âncora coordenada indisponível ou não-finita após avaliação das células.',
                ...buildHeightEstimateMeta(),
            };
        }
        if (anchorPos <= currentLastBreakPos) {
            return {
                status: 'conclusive_impediment',
                reason: 'invalid_anchor_after_overflow',
                message: `Âncora coordenada pos=${anchorPos} não avança além da última quebra em ${currentLastBreakPos}.`,
            };
        }

        const spaceLeft = Math.max(0, sheetBottomScreen - anchorSplit.overflowTopScreen);
        const disp = totalGapSize + spaceLeft;
        if (!Number.isFinite(spaceLeft) || !Number.isFinite(disp)) {
            return {
                status: 'inconclusive',
                reason: 'degenerate_or_nonfinite_geometry',
                missingDetail: `Folga ou deslocamento coordenado não-finito em anchorPos=${anchorPos}.`,
                ...buildHeightEstimateMeta(),
            };
        }

        return {
            status: 'accepted',
            kind: 'intrarow',
            decision: {
                status: 'accepted',
                pos: anchorPos,
                effectiveDisplacement: 0,
                reasons: ['table_cell_intrapar_split', 'table_row_intrapar_split'],
                renderer: 'linear-widget',
                origin: 'automatic',
            },
            boundaryRecord: {
                boundaryIdx: existingRowIntrapars,
                anchorPos,
                targetNeutralY,
                sheetBottomScreen,
                spaceLeft,
                disp,
                perCellSplits,
            },
        };
    }

    private resolveIntraparCellBreak(
        candidate: BreakCandidate,
        currentStructural: readonly any[],
        targetNeutralY: number,
        currentLastBreakPos: number,
        usableHeight: number,
        existingCellIntrapars: number,
        getCumulativeDisplacement: (atPos: number) => number
    ): IntraparCellOutcome {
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
                            const splitPos = this.findFirstPosOnVisualLine(paraDom, lines[lastFittingIdx + 1], { includeHardBreak: true });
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

    private buildSingleCellFragmentOverlay(
        cellPos: number,
        cellNode: any,
        totalGapSize: number,
        priorDispBeforeCell: number,
        boundaryYs: ReadonlyArray<{ bottomY: number; nextTopY: number }>
    ): { decorations: Decoration[]; signature: string } | null {
        if (boundaryYs.length === 0) return null;
        const cellDom = this.view.nodeDOM(cellPos) as HTMLElement | null;
        if (!cellDom) return null;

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
            return null;
        }
        const fallbackSplitColor = visibleEdges[0].c;
        const splitBottomColor = !isTransparentColor(cached.bottomColor) ? cached.bottomColor : fallbackSplitColor;
        const splitTopColor = !isTransparentColor(cached.topColor) ? cached.topColor : fallbackSplitColor;

        const tdRect = cellDom.getBoundingClientRect();
        const rowDom = cellDom.parentElement as HTMLElement | null;
        const hasRealRowLayout = Boolean(rowDom && rowDom.nodeType === 1 && typeof rowDom.offsetHeight === 'number' && rowDom.offsetHeight > 0);
        const rawRowGap = (rowDom && rowDom.nodeType === 1 && rowDom.classList?.contains('page-break-row'))
            ? parseFloat(rowDom.getAttribute('data-displacement') || '0')
            : 0;
        const appliedRowGap = (hasRealRowLayout && Number.isFinite(rawRowGap) && rawRowGap > 0)
            ? rawRowGap
            : 0;
        const tdTopScreen = tdRect.top + appliedRowGap;
        const tdTopNeutral = tdTopScreen - priorDispBeforeCell;
        const originY = tdRect.top + cached.topWidth;

        const nodeDeco = Decoration.node(
            cellPos,
            cellPos + cellNode.nodeSize,
            { class: 'document-fragmented-cell' },
            { structural: false }
        );

        const overlayRoot = document.createElement('div');
        overlayRoot.className = 'document-cell-fragment-overlay';
        overlayRoot.setAttribute('data-cell-fragments', String(boundaryYs.length + 1));
        overlayRoot.style.position = 'absolute';
        overlayRoot.style.top = '0';
        overlayRoot.style.left = '0';
        overlayRoot.style.width = '100%';
        overlayRoot.style.height = '100%';
        overlayRoot.style.pointerEvents = 'none';
        overlayRoot.style.userSelect = 'none';

        const fragSpecs: string[] = [];

        // Fragmento 0
        const h0 = Math.max(0, boundaryYs[0].bottomY - tdTopScreen);
        const frame0 = document.createElement('div');
        frame0.className = 'document-cell-fragment-frame';
        frame0.setAttribute('data-fragment-index', '0');
        frame0.style.top = `${appliedRowGap - cached.topWidth}px`;
        frame0.style.left = `-${cached.leftWidth}px`;
        frame0.style.right = `-${cached.rightWidth}px`;
        frame0.style.height = `${h0}px`;
        frame0.style.borderTop = `${cached.topWidth}px ${cached.topStyle} ${cached.topColor}`;
        frame0.style.borderLeft = `${cached.leftWidth}px ${cached.leftStyle} ${cached.leftColor}`;
        frame0.style.borderRight = `${cached.rightWidth}px ${cached.rightStyle} ${cached.rightColor}`;
        frame0.style.borderBottom = `${Math.max(1, cached.bottomWidth)}px dashed ${splitBottomColor}`;
        overlayRoot.appendChild(frame0);
        fragSpecs.push(`0:${h0.toFixed(2)}`);

        // Fragmentos intermediários
        for (let bi = 1; bi < boundaryYs.length; bi++) {
            const fragTopScreenY = boundaryYs[bi - 1].nextTopY;
            const fragBottomScreenY = boundaryYs[bi].bottomY;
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

        // Último fragmento
        const lastTopScreenY = boundaryYs[boundaryYs.length - 1].nextTopY;
        const lastRelTop = lastTopScreenY - originY;
        const frameLast = document.createElement('div');
        frameLast.className = 'document-cell-fragment-frame';
        frameLast.setAttribute('data-fragment-index', String(boundaryYs.length));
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

        const overlayDeco = Decoration.widget(
            cellPos + cellNode.nodeSize - 1,
            overlayRoot,
            { side: 1, ignoreSelection: true, structural: false } as any
        );
        const borderSig = `${cached.topWidth}:${cached.rightWidth}:${cached.bottomWidth}:${cached.leftWidth}:${cached.topStyle}:${cached.rightStyle}:${cached.bottomStyle}:${cached.leftStyle}:${cached.topColor}:${cached.rightColor}:${cached.bottomColor}:${cached.leftColor}:g${totalGapSize.toFixed(2)}:p${priorDispBeforeCell.toFixed(2)}`;
        return {
            decorations: [nodeDeco, overlayDeco],
            signature: `${cellPos}@${tdTopNeutral.toFixed(2)}{${borderSig}}[${fragSpecs.join(',')}]`,
        };
    }

    private buildFragmentedCellDecorations(
        intraparTableBreakMeta: Map<number, { tableEnd: number; breaks: Array<{ pos: number; targetNeutralY: number; spaceLeft: number; disp: number }> }>,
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

            const priorDispBeforeCell = getCumulativeDisplacement(cellPos);
            const boundaryYs: Array<{ bottomY: number; nextTopY: number }> = [];
            let accBeforeBreak = 0;
            for (let bi = 0; bi < cellBreaks.length; bi++) {
                const curB = cellBreaks[bi];
                const bottomY = curB.targetNeutralY + priorDispBeforeCell + accBeforeBreak;
                const nextTopY = bottomY + totalGapSize;
                boundaryYs.push({ bottomY, nextTopY });
                accBeforeBreak += curB.disp;
            }

            void usableHeight;
            const built = this.buildSingleCellFragmentOverlay(cellPos, cellNode, totalGapSize, priorDispBeforeCell, boundaryYs);
            if (built) {
                decorations.push(...built.decorations);
                sigParts.push(built.signature);
            }
        }

        return { decorations, signature: sigParts.join('|') };
    }

    private buildCoordinatedIntrarowDecorations(
        intrarowTableMeta: Map<number, {
            tablePos: number;
            tableEnd: number;
            cellCount: number;
            boundaries: CoordinatedRowBoundaryRecord[];
            rows?: Map<number, CoordinatedRowMeta>;
        }>,
        totalGapSize: number,
        usableHeight: number,
        getCumulativeDisplacement: (atPos: number) => number
    ): { decorations: Decoration[]; signature: string } {
        const decorations: Decoration[] = [];
        const sigParts: string[] = [];
        const doc = this.view.state.doc;

        for (const [tablePos, meta] of intrarowTableMeta.entries()) {
            const rowEntries: Array<{ rowPos: number; rowIndex: number; boundaries: CoordinatedRowBoundaryRecord[] }> =
                meta.rows && meta.rows.size > 0
                    ? Array.from(meta.rows.values()).sort((a, b) => a.rowIndex - b.rowIndex)
                    : [{ rowPos: tablePos + 1, rowIndex: 0, boundaries: meta.boundaries }];

            for (const rowMeta of rowEntries) {
                if (rowMeta.boundaries.length === 0) continue;
                const rowNode = doc.nodeAt(rowMeta.rowPos);
                if (!rowNode || rowNode.type.name !== 'tableRow') continue;

                const priorBeforeRow = getCumulativeDisplacement(rowMeta.rowPos + 1);
                const spacerSigs: string[] = [];

                for (const b of rowMeta.boundaries) {
                    for (const [cellIdx, split] of b.perCellSplits.entries()) {
                        if (split.pos !== b.anchorPos) {
                            const spacerEl = createIntraparSpacerElement(
                                split.disp,
                                totalGapSize,
                                this.layout,
                               ['table_cell_intrapar_split', 'table_row_intrapar_split'],
                                {
                                    'data-intrarow-coordinated': 'true',
                                    'data-cell-index': String(cellIdx),
                                    'data-row-index': String(rowMeta.rowIndex),
                                }
                            );
                            decorations.push(
                                Decoration.widget(split.pos, spacerEl, {
                                    side: -1,
                                    ignoreSelection: true,
                                    structural: false,
                                } as any)
                            );
                        }
                        spacerSigs.push(`r${rowMeta.rowIndex}b${b.boundaryIdx}c${cellIdx}@${split.pos}:${split.disp.toFixed(2)}`);
                    }
                }

                const boundaryYs = rowMeta.boundaries.map(b => ({
                    bottomY: b.sheetBottomScreen,
                    nextTopY: b.sheetBottomScreen + totalGapSize,
                }));

                let cellPos = rowMeta.rowPos + 1;
                const cellFrameSigs: string[] = [];
                for (let c = 0; c < rowNode.childCount; c++) {
                    const cellNode = rowNode.child(c);
                    const built = this.buildSingleCellFragmentOverlay(cellPos, cellNode, totalGapSize, priorBeforeRow, boundaryYs);
                    if (built) {
                        decorations.push(...built.decorations);
                        cellFrameSigs.push(built.signature);
                    }
                    cellPos += cellNode.nodeSize;
                }

                void usableHeight;
                sigParts.push(`${tablePos}:r${rowMeta.rowIndex}@${rowMeta.rowPos}[${spacerSigs.join(';')}][${cellFrameSigs.join('|')}]`);
            }
        }

        return { decorations, signature: sigParts.join('||') };
    }

    /**
     * Em contexto pós-recusa tabular, identifica o maior índice de folha física cuja área útil
     * acomoda integralmente conteúdo posterior admissível, para assegurar sua representação sem
     * alterar o alvo do planejador (`RET-01.1`) nem criar capacidade virtual.
     */
    private computePostRefusalMinPageCount(
        ctx: PlanningContext,
        docSize: number,
        startY: number,
        usableHeight: number,
        totalGapSize: number,
        visualLinesCache: Map<HTMLElement, DOMRect[]>
    ): number {
        const activeContinuities = ctx.refusedUnitContinuities.filter(r => r.status !== 'catchup_achieved');
        if (activeContinuities.length === 0) return 0;
        const sheetStride = usableHeight + totalGapSize;
        if (sheetStride <= 0 || !Number.isFinite(sheetStride)) return 0;

        let minRefusedEnd = Infinity;
        for (const rec of activeContinuities) {
            if (rec.unitEnd < minRefusedEnd) minRefusedEnd = rec.unitEnd;
        }
        if (!Number.isFinite(minRefusedEnd) || minRefusedEnd >= docSize) return 0;

        const isInsideActiveRefusedUnit = (pos: number): boolean =>
            activeContinuities.some(r => pos >= r.unitPos && pos < r.unitEnd);

        const doc = this.view.state.doc;
        let maxAdmissibleSheetIdx = -1;

        const recordIfFitsSheet = (screenTop: number, screenBottom: number): void => {
            if (!Number.isFinite(screenTop) || !Number.isFinite(screenBottom) || screenBottom <= screenTop) {
                return;
            }
            const sheetIdx = Math.floor((screenBottom - startY) / sheetStride);
            if (sheetIdx < 0) return;
            const uTop = startY + sheetIdx * sheetStride;
            const uBot = uTop + usableHeight;
            if (screenTop >= uTop - 0.5 && screenBottom <= uBot + 0.5) {
                if (sheetIdx > maxAdmissibleSheetIdx) {
                    maxAdmissibleSheetIdx = sheetIdx;
                }
            }
        };

        let cursor = 0;
        for (let ci = 0; ci < doc.childCount; ci++) {
            const child = doc.child(ci);
            const nodePos = cursor;
            const nodeEnd = cursor + child.nodeSize;
            cursor = nodeEnd;

            if (nodeEnd <= minRefusedEnd) continue;
            if (child.type.name === this.manualBreakNodeName) continue;
            if (child.type.name === 'paragraph' && child.content.size === 0 && nodeEnd === docSize) continue;

            if (child.type.name === 'table') {
                let rowCursor = nodePos + 1;
                for (let ri = 0; ri < child.childCount; ri++) {
                    const rowChild = child.child(ri);
                    const rowEnd = rowCursor + rowChild.nodeSize;
                    if (rowCursor >= minRefusedEnd && !isInsideActiveRefusedUnit(rowCursor)) {
                        const rawRowDom = this.view.nodeDOM(rowCursor);
                        if (rawRowDom && rawRowDom.nodeType === 1) {
                            const rRect = (rawRowDom as HTMLElement).getBoundingClientRect();
                            if (rRect.bottom > rRect.top) {
                                recordIfFitsSheet(
                                    ctx.domYToPlannedScreenY(rRect.top, rowCursor, false),
                                    ctx.domYToPlannedScreenY(rRect.bottom, rowEnd, false)
                                );
                            }
                        }
                    }
                    rowCursor = rowEnd;
                }
                continue;
            }

            if (nodePos < minRefusedEnd || isInsideActiveRefusedUnit(nodePos)) continue;
            const rawDom = this.view.nodeDOM(nodePos);
            if (!rawDom || rawDom.nodeType !== 1) continue;
            const el = rawDom as HTMLElement;

            if (child.isTextblock && child.content.size > 0) {
                let lines = visualLinesCache.get(el);
                if (!lines) {
                    lines = getVisualLines(el).map(l => new DOMRect(
                        Math.min(...l.rects.map(r => r.left)),
                        l.top,
                        Math.max(...l.rects.map(r => r.right)) - Math.min(...l.rects.map(r => r.left)),
                        l.bottom - l.top
                    ));
                    visualLinesCache.set(el, lines);
                }
                if (lines.length > 0) {
                    for (const line of lines) {
                        recordIfFitsSheet(
                            ctx.domYToPlannedScreenY(line.top, nodePos + 1, true),
                            ctx.domYToPlannedScreenY(line.bottom, nodePos + 1, true)
                        );
                    }
                    continue;
                }
            }

            const rect = el.getBoundingClientRect();
            if (rect.bottom > rect.top) {
                recordIfFitsSheet(
                    ctx.domYToPlannedScreenY(rect.top, nodePos, false),
                    ctx.domYToPlannedScreenY(rect.bottom, nodeEnd, false)
                );
            }
        }

        const requiredPages = maxAdmissibleSheetIdx >= 0 ? maxAdmissibleSheetIdx + 1 : 0;
        return requiredPages > ctx.breaks.length + 1 ? requiredPages : 0;
    }
}
