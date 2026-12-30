// src/prefix-checkpoint.ts
import type { Decoration } from '@tiptap/pm/view';
import type { BreakDecision, LayoutConfig, PaginationVisualMode } from './types';

export interface DocumentEditTrailEntry {
    readonly seq: number;
    readonly minNew: number;
    readonly mapping: { map(pos: number, assoc?: number): number };
}

export interface ExternalDocumentChangeInfo {
    readonly docChanged: boolean;
    readonly settingsChanged: boolean;
    readonly docEditSeq: number;
    readonly oldestRetainedSeq: number;
    readonly txTrail: readonly DocumentEditTrailEntry[];
}

export interface PrefixCheckpoint {
    readonly breakIndex: number;
    readonly decision: BreakDecision;
    readonly nextScanPos: number;
    readonly targetOffsetFromStartY: number;
    readonly protectedUpperBound: number;
    readonly prefixBlocksEndChildIdx: number;
    readonly prefixBreaks: readonly BreakDecision[];
}

export interface SettledPrefixStore {
    readonly settledDoc: any;
    readonly docSize: number;
    readonly settledEditSeq: number;
    readonly fullLayoutSignature: string;
    readonly pageStyleSignature: string;
    readonly editorWidth: number;
    readonly fontsStatus: string;
    readonly fontsCount: number;
    readonly dpr: number;
    readonly checkpoints: readonly PrefixCheckpoint[];
}

export interface CheckpointSelectionResult {
    readonly checkpoint: PrefixCheckpoint | null;
    readonly reason: string;
    readonly minDirtyPos: number | null;
}

export function cloneBreakDecision(b: BreakDecision): BreakDecision {
    return {
        status: b.status,
        pos: b.pos,
        effectiveDisplacement: b.effectiveDisplacement,
        reasons: [...b.reasons],
        renderer: b.renderer,
        ...(b.origin !== undefined ? { origin: b.origin } : {}),
        ...(b.code !== undefined ? { code: b.code } : {}),
    };
}

export function reasonsEqual(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return false;
    }
    return true;
}

export function computePageStyleSignature(layout: LayoutConfig, visualMode: PaginationVisualMode): string {
    const p = layout.page;
    return `${p.width}|${p.height}|${p.marginTop}|${p.marginRight}|${p.marginBottom}|${p.marginLeft}|${p.pageGap}|${visualMode}`;
}

export function computeFullLayoutSignature(layout: LayoutConfig, visualMode: PaginationVisualMode): string {
    const pol = layout.policies;
    const rc = layout.runningContent;
    return [
        computePageStyleSignature(layout, visualMode),
        `${pol.keepWithNext}|${pol.widowOrphan}|${pol.minLinesBeforeBreak}|${pol.minLinesAfterBreak}|${pol.keepWithNextMinLines}`,
        `${rc.header.enabled}|${rc.header.text}|${rc.header.align}|${rc.footer.enabled}|${rc.footer.text}|${rc.footer.align}|${rc.differentFirstPage}`,
    ].join('::');
}

export function resolveUpperProtectedBlockBounds(
    doc: any,
    maxTouchedPos: number
): { protectedUpperBound: number; prefixBlocksEndChildIdx: number } {
    const docSize = doc.content.size;
    if (docSize <= 0 || doc.childCount === 0) {
        return { protectedUpperBound: 0, prefixBlocksEndChildIdx: -1 };
    }
    const clamped = Math.max(0, Math.min(docSize, maxTouchedPos));
    try {
        const res = doc.resolve(clamped);
        if (res.depth >= 1) {
            return {
                protectedUpperBound: res.after(1),
                prefixBlocksEndChildIdx: res.index(0),
            };
        }
        const idx = res.index(0);
        if (idx > 0 && clamped === res.pos) {
            return {
                protectedUpperBound: clamped,
                prefixBlocksEndChildIdx: idx - 1,
            };
        }
        const child = idx < doc.childCount ? doc.child(idx) : null;
        return {
            protectedUpperBound: child ? Math.min(docSize, clamped + child.nodeSize) : docSize,
            prefixBlocksEndChildIdx: Math.min(doc.childCount - 1, idx),
        };
    } catch {
        return { protectedUpperBound: docSize, prefixBlocksEndChildIdx: doc.childCount - 1 };
    }
}

export function computeDirtyMinPosSinceSeq(
    settledEditSeq: number,
    info: ExternalDocumentChangeInfo
): number | null {
    if (info.settingsChanged) return null;
    if (info.docEditSeq <= settledEditSeq) return Infinity;
    if (info.oldestRetainedSeq > settledEditSeq + 1) return null;

    let minDirty = Infinity;
    for (let i = 0; i < info.txTrail.length; i++) {
        const entry = info.txTrail[i];
        if (entry.seq <= settledEditSeq) continue;
        const mappedPrev = Number.isFinite(minDirty) ? entry.mapping.map(minDirty, -1) : Infinity;
        minDirty = Math.min(mappedPrev, entry.minNew);
    }
    return Number.isFinite(minDirty) ? minDirty : null;
}

export function structuralMatchesBreak(
    deco: { from: number; to?: number; spec: any },
    b: BreakDecision
): boolean {
    return (
        deco.from === b.pos &&
        deco.spec.effectiveDisplacement === b.effectiveDisplacement &&
        (deco.spec.origin || 'automatic') === (b.origin || 'automatic') &&
        deco.spec.renderer === b.renderer &&
        reasonsEqual(deco.spec.reasons, b.reasons)
    );
}

export function selectValidPrefixCheckpoint(params: {
    store: SettledPrefixStore;
    doc: any;
    changeInfo: ExternalDocumentChangeInfo | null;
    fullLayoutSignature: string;
    editorWidth: number;
    fontsStatus: string;
    fontsCount: number;
    dpr: number;
    currentStructural: readonly { from: number; to?: number; spec: any }[];
    externalStyleDrift: boolean;
}): CheckpointSelectionResult {
    const {
        store,
        doc,
        changeInfo,
        fullLayoutSignature,
        editorWidth,
        fontsStatus,
        fontsCount,
        dpr,
        currentStructural,
        externalStyleDrift,
    } = params;

    if (externalStyleDrift) {
        return { checkpoint: null, reason: 'external_style_or_dom_drift', minDirtyPos: null };
    }
    if (store.fullLayoutSignature !== fullLayoutSignature) {
        return { checkpoint: null, reason: 'layout_signature_changed', minDirtyPos: null };
    }
    if (Math.abs(store.editorWidth - editorWidth) > 0.5) {
        return { checkpoint: null, reason: 'editor_width_changed', minDirtyPos: null };
    }
    if (fontsStatus === 'loading' || store.fontsStatus !== fontsStatus || store.fontsCount !== fontsCount) {
        return { checkpoint: null, reason: 'fonts_changed_or_loading', minDirtyPos: null };
    }
    if (store.dpr !== dpr) {
        return { checkpoint: null, reason: 'dpr_changed', minDirtyPos: null };
    }
    if (!changeInfo) {
        return { checkpoint: null, reason: 'missing_transaction_trail', minDirtyPos: null };
    }

    const minDirtyPos = computeDirtyMinPosSinceSeq(store.settledEditSeq, changeInfo);
    if (minDirtyPos === null) {
        return { checkpoint: null, reason: 'dirty_trail_unavailable_or_settings_changed', minDirtyPos: null };
    }

    const docChildCount = doc.childCount;
    const settledChildCount = store.settledDoc.childCount;

    for (let k = store.checkpoints.length - 1; k >= 0; k--) {
        const cp = store.checkpoints[k];
        if (cp.protectedUpperBound >= minDirtyPos) continue;
        if (cp.prefixBlocksEndChildIdx < 0) continue;
        if (cp.prefixBlocksEndChildIdx >= docChildCount || cp.prefixBlocksEndChildIdx >= settledChildCount) continue;

        const requiredBreakCount = cp.breakIndex + 1;
        if (currentStructural.length < requiredBreakCount) continue;

        let decoMatch = true;
        for (let i = 0; i < requiredBreakCount; i++) {
            if (!structuralMatchesBreak(currentStructural[i], cp.prefixBreaks[i])) {
                decoMatch = false;
                break;
            }
        }
        if (!decoMatch) continue;

        // Ensure no extra structural decoration appeared inside [0 .. protectedUpperBound]
        if (currentStructural.length > requiredBreakCount && currentStructural[requiredBreakCount].from <= cp.protectedUpperBound) {
            continue;
        }

        // Verify subtree conservation of every block up through prefixBlocksEndChildIdx
        let docBlocksMatch = true;
        for (let i = 0; i <= cp.prefixBlocksEndChildIdx; i++) {
            if (!doc.child(i).eq(store.settledDoc.child(i))) {
                docBlocksMatch = false;
                break;
            }
        }
        if (!docBlocksMatch) continue;

        return {
            checkpoint: cp,
            reason: `certified_checkpoint_${cp.breakIndex}`,
            minDirtyPos,
        };
    }

    return { checkpoint: null, reason: 'no_eligible_checkpoint_before_edit', minDirtyPos };
}

export function buildDecorationsWithConservedReuse(params: {
    breaks: readonly BreakDecision[];
    currentStructural: readonly Decoration[];
    reuseAllowed: boolean;
    createForBreak: (b: BreakDecision) => Decoration[];
}): { decorations: Decoration[]; reusedCount: number; rebuiltCount: number } {
    const { breaks, currentStructural, reuseAllowed, createForBreak } = params;
    const decorations: Decoration[] = [];
    let reusedCount = 0;
    let rebuiltCount = 0;
    let curIdx = 0;

    for (let i = 0; i < breaks.length; i++) {
        const b = breaks[i];
        const canTryReuse =
            reuseAllowed &&
            b.renderer !== 'table-row-spacer' &&
            !b.reasons.includes('table_cell_intrapar_split') &&
            !b.reasons.includes('table_row_intrapar_split');

        if (canTryReuse) {
            while (curIdx < currentStructural.length && currentStructural[curIdx].from < b.pos) {
                curIdx++;
            }
            if (curIdx < currentStructural.length) {
                const cur = currentStructural[curIdx];
                if (cur.to === b.pos && structuralMatchesBreak(cur, b)) {
                    decorations.push(cur);
                    reusedCount++;
                    curIdx++;
                    continue;
                }
            }
        }

        const built = createForBreak(b);
        for (let j = 0; j < built.length; j++) {
            decorations.push(built[j]);
        }
        rebuiltCount++;
    }

    return { decorations, reusedCount, rebuiltCount };
}

