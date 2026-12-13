const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const puppeteer = require('puppeteer');
const { createServer } = require('vite');

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

async function settleDoc(page, doc) {
  return page.evaluate(async (d) => {
    const s = window.__canonE2E;
    s.instance.editor.commands.setContent(d);
    return (await s.whenLayoutStable()) ?? s.getSnapshot();
  }, doc);
}

/**
 * Auditoria geométrica 2D completa (P0.1):
 * - SUBPIXEL_TOL = 0.5px para linhas de texto
 * - FRAME_TOL = 1.0px para molduras e alinhamento entre colunas na mesma linha
 */
async function auditMultiRowLayout2D(page, opts = {}) {
  return page.evaluate((options) => {
    const SUBPIXEL_TOL = 0.5;
    const FRAME_TOL = 1.0;
    const sheets = Array.from(document.querySelectorAll('.document-presentation-sheet')).map((s, idx) => {
      const r = s.getBoundingClientRect();
      return {
        idx,
        sheetRect: {
          top: Number(r.top.toFixed(2)),
          bottom: Number(r.bottom.toFixed(2)),
          left: Number(r.left.toFixed(2)),
          right: Number(r.right.toFixed(2)),
        },
        usable: {
          left: r.left + 96,
          right: r.right - 96,
          top: r.top + 96,
          bottom: r.bottom - 96,
        },
      };
    });

    const evalBox = (box, tol) => {
      const matchingSheets = [];
      let worstDelta = Infinity;
      let bestSheetIdx = -1;
      for (const s of sheets) {
        const dTop = s.usable.top - box.top;
        const dBottom = box.bottom - s.usable.bottom;
        const dLeft = s.usable.left - box.left;
        const dRight = box.right - s.usable.right;
        const worst = Math.max(dTop, dBottom, dLeft, dRight);
        if (worst <= tol) matchingSheets.push(s.idx);
        if (worst < worstDelta) {
          worstDelta = worst;
          bestSheetIdx = s.idx;
        }
      }
      return { singleSheet: matchingSheets.length === 1, sheetIdx: matchingSheets[0] ?? -1, bestSheetIdx, worstDelta };
    };

    const extractTextRects = (rootEl) => {
      const out = [];
      const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, {
        acceptNode: n => (n.parentElement?.closest('.page-break-widget, .document-cell-fragment-overlay')
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT),
      });
      let tn;
      while ((tn = walker.nextNode())) {
        if (!tn.textContent || !tn.textContent.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(tn);
        const rects = Array.from(range.getClientRects()).filter(r => r.width > 0.1 && r.height > 0.1);
        for (const r of rects) out.push(r);
      }
      return out;
    };

    let lineCount = 0;
    let outOfBoundsLines = 0;
    let worstLineDelta = -Infinity;
    let textToFrameMismatches = 0;
    let invalidFrameDims = 0;
    let frameOutOfSheetCount = 0;

    const excludeRowIndices = new Set(options.excludeRowIndices || []);
    let nonExcludedOutOfBoundsLines = 0;

    const tableCount = document.querySelectorAll('.ProseMirror table').length;
    const trs = Array.from(document.querySelectorAll('.ProseMirror tr'));
    const perRowAudit = trs.map((tr, rIdx) => {
      const tds = Array.from(tr.querySelectorAll(':scope > td, :scope > th'));
      let rowMinLineTop = Infinity;
      let rowMaxLineBottom = -Infinity;
      let rowMinSheetIdx = Infinity;
      let rowMaxSheetIdx = -1;
      let rowLineCount = 0;

      const cells = tds.map((td, cIdx) => {
        const frames = Array.from(td.querySelectorAll('.document-cell-fragment-frame')).map(f => {
          const r = f.getBoundingClientRect();
          const sRes = evalBox(r, FRAME_TOL);
          if (!(r.width > 0 && r.height > 0)) invalidFrameDims++;
          if (!sRes.singleSheet) frameOutOfSheetCount++;
          return {
            idx: Number(f.getAttribute('data-fragment-index')),
            top: Number(r.top.toFixed(2)),
            bottom: Number(r.bottom.toFixed(2)),
            left: Number(r.left.toFixed(2)),
            right: Number(r.right.toFixed(2)),
            width: Number(r.width.toFixed(2)),
            height: Number(r.height.toFixed(2)),
            sheetIdx: sRes.sheetIdx,
          };
        });

        const cellRects = extractTextRects(td);
        for (const r of cellRects) {
          lineCount++;
          rowLineCount++;
          if (r.top < rowMinLineTop) rowMinLineTop = r.top;
          if (r.bottom > rowMaxLineBottom) rowMaxLineBottom = r.bottom;
          const res = evalBox(r, SUBPIXEL_TOL);
          if (res.sheetIdx >= 0) {
            if (res.sheetIdx < rowMinSheetIdx) rowMinSheetIdx = res.sheetIdx;
            if (res.sheetIdx > rowMaxSheetIdx) rowMaxSheetIdx = res.sheetIdx;
          }
          if (!res.singleSheet) {
            outOfBoundsLines++;
            if (!excludeRowIndices.has(rIdx)) nonExcludedOutOfBoundsLines++;
          }
          if (res.worstDelta > worstLineDelta) worstLineDelta = res.worstDelta;

          if (frames.length > 0) {
            const matchedFrame = frames.some(f => r.top >= f.top - FRAME_TOL && r.bottom <= f.bottom + FRAME_TOL);
            if (!matchedFrame) textToFrameMismatches++;
          }
        }

        return {
          cIdx,
          tag: td.tagName,
          hasFragmentedClass: td.classList.contains('document-fragmented-cell'),
          overlayFragmentsAttr: Number(td.querySelector('.document-cell-fragment-overlay')?.getAttribute('data-cell-fragments') || 0),
          frames,
          spacers: td.querySelectorAll('.page-break-widget[data-intrapar-spacer="true"]').length,
          textRectCount: cellRects.length,
        };
      });

      let maxRowAlignDelta = 0;
      const frameCount = cells[0]?.frames.length || 0;
      if (frameCount > 0) {
        for (let fi = 0; fi < frameCount; fi++) {
          const ref = cells[0].frames[fi];
          for (let ci = 1; ci < cells.length; ci++) {
            const cur = cells[ci].frames[fi];
            if (!cur || cur.sheetIdx !== ref.sheetIdx) {
              maxRowAlignDelta = 9999;
              continue;
            }
            maxRowAlignDelta = Math.max(
              maxRowAlignDelta,
              Math.abs(ref.top - cur.top),
              Math.abs(ref.bottom - cur.bottom)
            );
          }
        }
      }
      const trRect = tr.getBoundingClientRect();
      return {
        rowIdx: rIdx,
        hasRowBreakClass: tr.classList.contains('page-break-row'),
        trTop: Number(trRect.top.toFixed(2)),
        trBottom: Number(trRect.bottom.toFixed(2)),
        minLineTop: rowLineCount > 0 ? Number(rowMinLineTop.toFixed(2)) : null,
        maxLineBottom: rowLineCount > 0 ? Number(rowMaxLineBottom.toFixed(2)) : null,
        minSheetIdx: rowLineCount > 0 ? rowMinSheetIdx : -1,
        maxSheetIdx: rowLineCount > 0 ? rowMaxSheetIdx : -1,
        cellCount: cells.length,
        frameCount,
        maxRowAlignDelta: Number(maxRowAlignDelta.toFixed(3)),
        cells,
      };
    });

    let rowOverlapCount = 0;
    const interRowGaps = [];
    for (let r = 1; r < perRowAudit.length; r++) {
      const prev = perRowAudit[r - 1];
      const curr = perRowAudit[r];
      if (prev.maxLineBottom !== null && curr.minLineTop !== null) {
        const lineGap = Number((curr.minLineTop - prev.maxLineBottom).toFixed(2));
        interRowGaps.push({ prevRow: r - 1, currRow: r, lineGap });
        if (lineGap < -SUBPIXEL_TOL) rowOverlapCount++;
      }
    }

    const rootParas = Array.from(document.querySelectorAll('.ProseMirror > p'));
    let postTableLineCount = 0;
    let postTableOutOfBounds = 0;
    let postTableMinSheetIdx = Infinity;
    let postTableMaxSheetIdx = -1;
    let postTableFirstParaSheet = -1;
    let postTableLastParaSheet = -1;
    const postParaDetails = [];

    const firstTableEl = document.querySelector('.ProseMirror table');
    rootParas.forEach((p, idx) => {
      const isAfterTable = firstTableEl
        ? Boolean(firstTableEl.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING)
        : false;
      const rects = extractTextRects(p);
      const pRect = p.getBoundingClientRect();
      let pContained = rects.length > 0;
      let pSheet = -1;
      let pWorstDelta = -Infinity;
      let pBestSheet = -1;
      for (const r of rects) {
        lineCount++;
        const res = evalBox(r, SUBPIXEL_TOL);
        if (!res.singleSheet) {
          outOfBoundsLines++;
          nonExcludedOutOfBoundsLines++;
          if (isAfterTable) postTableOutOfBounds++;
          pContained = false;
        }
        if (res.worstDelta > worstLineDelta) worstLineDelta = res.worstDelta;
        if (res.worstDelta > pWorstDelta) {
          pWorstDelta = res.worstDelta;
          pBestSheet = res.bestSheetIdx;
        }
        if (res.sheetIdx >= 0) pSheet = res.sheetIdx;
        if (isAfterTable) {
          postTableLineCount++;
          if (res.sheetIdx >= 0) {
            if (res.sheetIdx < postTableMinSheetIdx) postTableMinSheetIdx = res.sheetIdx;
            if (res.sheetIdx > postTableMaxSheetIdx) postTableMaxSheetIdx = res.sheetIdx;
            if (postTableFirstParaSheet === -1) postTableFirstParaSheet = res.sheetIdx;
            if (idx === rootParas.length - 1) postTableLastParaSheet = res.sheetIdx;
          }
        }
      }
      if (isAfterTable) {
        postParaDetails.push({
          text: (p.textContent || '').slice(0, 48),
          pTop: Number(pRect.top.toFixed(2)),
          pBottom: Number(pRect.bottom.toFixed(2)),
          contained: pContained,
          sheetIdx: pSheet,
          bestSheetIdx: pBestSheet,
          worstDelta: Number(pWorstDelta.toFixed(2)),
        });
      }
    });

    return {
      tableCount,
      sheetsCount: sheets.length,
      sheets,
      lineCount,
      outOfBoundsLines,
      nonExcludedOutOfBoundsLines,
      worstLineDelta: Number(worstLineDelta.toFixed(3)),
      textToFrameMismatches,
      invalidFrameDims,
      frameOutOfSheetCount,
      rowOverlapCount,
      interRowGaps,
      perRowAudit,
      postTable: {
        lineCount: postTableLineCount,
        outOfBounds: postTableOutOfBounds,
        minSheetIdx: postTableLineCount > 0 ? postTableMinSheetIdx : -1,
        maxSheetIdx: postTableLineCount > 0 ? postTableMaxSheetIdx : -1,
        firstParaSheet: postTableFirstParaSheet,
        lastParaSheet: postTableLastParaSheet,
        details: postParaDetails,
      },
      totalFrames: document.querySelectorAll('.document-cell-fragment-frame').length,
      totalSpacers: document.querySelectorAll('.page-break-widget[data-intrapar-spacer="true"]').length,
    };
  }, opts);
}

async function moveCaretAndVerify(page, targetPos, keys) {
  await page.evaluate((pos) => {
    const ed = window.__canonE2E.instance.editor;
    ed.commands.focus();
    ed.commands.setTextSelection(pos);
    const coords = ed.view.coordsAtPos(pos);
    const mid = (coords.top + coords.bottom) / 2;
    if (mid < 120 || mid > window.innerHeight - 120) {
      window.scrollBy(0, mid - window.innerHeight / 2);
    }
  }, targetPos);
  await new Promise(r => setTimeout(r, 40));

  for (const k of keys) {
    await page.keyboard.press(k);
    await new Promise(r => setTimeout(r, 50));
  }

  return page.evaluate(() => {
    const ed = window.__canonE2E.instance.editor;
    const sel = ed.state.selection;
    const hasFocus = ed.view.hasFocus();
    const domSel = window.getSelection();
    const coords = ed.view.coordsAtPos(sel.from);
    const caretInViewport = coords.bottom >= 0 && coords.top <= window.innerHeight;
    return {
      from: sel.from,
      to: sel.to,
      empty: sel.empty,
      hasFocus,
      domRangeCount: domSel ? domSel.rangeCount : 0,
      domInsidePm: Boolean(domSel?.anchorNode && ed.view.dom.contains(domSel.anchorNode)),
      caretInViewport,
    };
  });
}

(async () => {
  const repoRoot = path.resolve(__dirname, '../..');
  const distEs = path.join(repoRoot, 'dist/pagination.es.js');
  assert(fs.existsSync(distEs), 'dist/pagination.es.js ausente; execute npm run build antes.');

  let server;
  let browser;
  const consoleErrors = [];
  const pageErrors = [];
  const results = {};

  try {
    server = await createServer({
      root: repoRoot,
      configFile: false,
      server: { port: 0, host: '127.0.0.1' },
    });
    await server.listen();
    const port = server.httpServer.address().port;

    browser = await puppeteer.launch({
      headless: 'new',
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
    const page = await browser.newPage();
    page.setDefaultTimeout(30000);
    await page.setViewport({ width: 1440, height: 1400 });
    page.on('console', m => {
      if (m.type() === 'error' && !m.text().includes('404 (Not Found)')) consoleErrors.push(m.text());
    });
    page.on('pageerror', e => pageErrors.push(e.message));

    await page.goto(`http://127.0.0.1:${port}/tests/e2e/canonical-intrarow-evolution.html`, { waitUntil: 'load' });
    await page.waitForFunction(() => Boolean(window.__canonE2E?.getSnapshot()), { timeout: 15000 });
    await page.click('.ProseMirror');

    // =========================================================================
    // ML01-Stay: Tabela 2×2 pequena cabe no residual e permanece intacta (0 quebras)
    // =========================================================================
    const docStay = {
      type: 'doc',
      content: [
        ...Array.from({ length: 6 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `StayPre-${i + 1}` }] })),
        {
          type: 'table',
          content: [
            { type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'S00' }] }] }, { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'S01' }] }] }] },
            { type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'S10' }] }] }, { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'S11' }] }] }] },
          ],
        },
      ],
    };
    const sStay = await settleDoc(page, docStay);
    const aStay = await auditMultiRowLayout2D(page);
    assert.strictEqual(sStay.diagnostics.length, 0);
    assert.strictEqual(sStay.pages.length, 1);
    assert.strictEqual(sStay.breaks.length, 0);
    assert.strictEqual(aStay.outOfBoundsLines, 0);
    assert.strictEqual(aStay.totalFrames, 0);
    results.ML01_stay = { pages: sStay.pages.length, breaks: sStay.breaks.length, frames: aStay.totalFrames };

    // =========================================================================
    // ML01a: Tabela 2×2 com R < H_row0 <= U (transporte por entrada R0 sem table_integral_transport)
    // =========================================================================
    const docEntry0Fits = {
      type: 'doc',
      content: [
        ...Array.from({ length: 24 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `Pre Entry0 ${i + 1}` }] })),
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: Array.from({ length: 6 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `R0C0-${i + 1}` }] })) },
                { type: 'tableCell', content: Array.from({ length: 6 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `R0C1-${i + 1}` }] })) },
              ],
            },
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: Array.from({ length: 6 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `R1C0-${i + 1}` }] })) },
                { type: 'tableCell', content: Array.from({ length: 6 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `R1C1-${i + 1}` }] })) },
              ],
            },
          ],
        },
        { type: 'paragraph', content: [{ type: 'text', text: 'Pós ML01a' }] },
      ],
    };
    const s1a = await settleDoc(page, docEntry0Fits);
    const a1a = await auditMultiRowLayout2D(page);
    assert.strictEqual(s1a.diagnostics.length, 0, `ML01a diagnostics: ${JSON.stringify(s1a.diagnostics)}`);
    assert(s1a.breaks.some(b => b.reasons.includes('table_cell_start_transport')), 'ML01a exige table_cell_start_transport em R0');
    assert(!s1a.breaks.some(b => b.reasons.includes('table_integral_transport')), 'ML01a 2×2 não aciona table_integral_transport');
    assert.strictEqual(a1a.outOfBoundsLines, 0);
    assert.strictEqual(a1a.rowOverlapCount, 0);
    assert.strictEqual(a1a.perRowAudit[0].minSheetIdx, 1);
    assert.strictEqual(a1a.perRowAudit[1].minSheetIdx, 1);
    assert.strictEqual(a1a.totalFrames, 0);
    results.ML01a = { pages: s1a.pages.length, reasons: s1a.breaks.map(b => b.reasons) };

    // =========================================================================
    // ML01d: H_row0 <= residualR e R1 transportada por natural_table_row
    // =========================================================================
    const docFitR0TransportR1 = {
      type: 'doc',
      content: [
        ...Array.from({ length: 19 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `Pre FitR0 ${i + 1}` }] })),
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R0-C0 L1' }] }, { type: 'paragraph', content: [{ type: 'text', text: 'R0-C0 L2' }] }] },
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R0-C1 L1' }] }] },
              ],
            },
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: Array.from({ length: 10 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `R1-C0-${i + 1}` }] })) },
                { type: 'tableCell', content: Array.from({ length: 10 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `R1-C1-${i + 1}` }] })) },
              ],
            },
          ],
        },
        { type: 'paragraph', content: [{ type: 'text', text: 'Pós ML01d' }] },
      ],
    };
    const s1d = await settleDoc(page, docFitR0TransportR1);
    const a1d = await auditMultiRowLayout2D(page);
    assert.strictEqual(s1d.diagnostics.length, 0);
    assert(s1d.breaks.some(b => b.renderer === 'table-row-spacer' && b.reasons.includes('natural_table_row')));
    assert(!s1d.breaks.some(b => b.reasons.includes('table_integral_transport') || b.reasons.includes('table_cell_start_transport')));
    assert.strictEqual(a1d.outOfBoundsLines, 0);
    assert.strictEqual(a1d.perRowAudit[0].minSheetIdx, 0);
    assert.strictEqual(a1d.perRowAudit[1].minSheetIdx, 1);
    results.ML01d = { pages: s1d.pages.length, r0Sheet: a1d.perRowAudit[0].minSheetIdx, r1Sheet: a1d.perRowAudit[1].minSheetIdx };

    // =========================================================================
    // ML01c: 3×3 assimétrica com célula vazia, underline/strike, R1 fragmentada e R2 curta
    // =========================================================================
    const doc3x3Asym = {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: Array.from({ length: 4 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `3x3-R0C0-${i + 1}` }] })) },
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '3x3-R0C1' }] }] },
                { type: 'tableCell', content: [{ type: 'paragraph' }] },
              ],
            },
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableCell',
                  content: Array.from({ length: 48 }, (_, i) => ({
                    type: 'paragraph',
                    content: [{ type: 'text', text: `3x3-R1C0-${i + 1} conteúdo extenso`, marks: i % 4 === 0 ? [{ type: 'underline' }] : undefined }],
                  })),
                },
                {
                  type: 'tableCell',
                  content: Array.from({ length: 4 }, (_, i) => ({
                    type: 'paragraph',
                    content: [{ type: 'text', text: `3x3-R1C1-${i + 1}`, marks: [{ type: 'strike' }] }],
                  })),
                },
                { type: 'tableCell', content: [{ type: 'paragraph' }] },
              ],
            },
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '3x3-R2C0' }] }] },
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '3x3-R2C1' }] }] },
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '3x3-R2C2' }] }] },
              ],
            },
          ],
        },
        ...Array.from({ length: 4 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `Pós 3x3 ${i + 1}` }] })),
      ],
    };
    const s1c = await settleDoc(page, doc3x3Asym);
    const a1c = await auditMultiRowLayout2D(page);
    assert.strictEqual(s1c.diagnostics.length, 0);
    assert.strictEqual(a1c.tableCount, 1);
    assert(s1c.breaks.some(b => b.reasons.includes('table_row_intrapar_split')));
    assert.strictEqual(a1c.outOfBoundsLines, 0);
    assert.strictEqual(a1c.textToFrameMismatches, 0);
    assert.strictEqual(a1c.invalidFrameDims, 0);
    assert.strictEqual(a1c.frameOutOfSheetCount, 0);
    assert.strictEqual(a1c.rowOverlapCount, 0);
    assert(a1c.perRowAudit[1].frameCount >= 2 && a1c.perRowAudit[1].frameCount <= 3);
    assert(a1c.perRowAudit[1].maxRowAlignDelta <= 1.0);
    assert.strictEqual(a1c.perRowAudit[2].frameCount, 0);
    assert(a1c.perRowAudit[2].minLineTop > a1c.perRowAudit[1].maxLineBottom);
    results.ML01c = { pages: s1c.pages.length, r1Frames: a1c.perRowAudit[1].frameCount, alignDeltaR1: a1c.perRowAudit[1].maxRowAlignDelta };

    // =========================================================================
    // ML01b: R < H_row0 <= U e H_total > U (transporte entrada R0 + quebra natural R0->R1)
    // =========================================================================
    const docEntry0Natural1 = {
      type: 'doc',
      content: [
        ...Array.from({ length: 24 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `Pre EntryB ${i + 1}` }] })),
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: Array.from({ length: 20 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `B0C0-${i + 1}` }] })) },
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'B0C1' }] }] },
              ],
            },
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: Array.from({ length: 22 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `B1C0-${i + 1}` }] })) },
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'B1C1' }] }] },
              ],
            },
          ],
        },
        { type: 'paragraph', content: [{ type: 'text', text: 'Pós ML01b' }] },
      ],
    };
    const s1b = await settleDoc(page, docEntry0Natural1);
    const a1b = await auditMultiRowLayout2D(page);
    assert.strictEqual(s1b.diagnostics.length, 0);
    assert(s1b.breaks.some(b => b.reasons.includes('table_cell_start_transport')));
    assert(s1b.breaks.some(b => b.renderer === 'table-row-spacer' && b.reasons.includes('natural_table_row')));
    assert.strictEqual(a1b.outOfBoundsLines, 0);
    assert.strictEqual(a1b.rowOverlapCount, 0);
    results.ML01b = { pages: s1b.pages.length, reasons: s1b.breaks.map(b => b.reasons) };

    // =========================================================================
    // ML01mcp: R0 consome quase toda a folha 1; R1 > U transporta entrada por table-row-spacer E fragmenta intralinha!
    // =========================================================================
    const docMcpRow1EntrySplit = {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: Array.from({ length: 35 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `MCP-R0C0-${i + 1}` }] })) },
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'MCP-R0C1' }] }] },
              ],
            },
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: Array.from({ length: 48 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `MCP-R1C0-${i + 1} conteúdo longo` }] })) },
                { type: 'tableCell', content: Array.from({ length: 44 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `MCP-R1C1-${i + 1}` }] })) },
              ],
            },
          ],
        },
        { type: 'paragraph', content: [{ type: 'text', text: 'Pós ML01mcp' }] },
      ],
    };
    const s1mcp = await settleDoc(page, docMcpRow1EntrySplit);
    const a1mcp = await auditMultiRowLayout2D(page);
    assert.strictEqual(s1mcp.diagnostics.length, 0, `ML01mcp diagnostics: ${JSON.stringify(s1mcp.diagnostics)}`);
    assert(s1mcp.breaks.some(b => b.reasons.includes('table_row_intrapar_split')));
    assert.strictEqual(a1mcp.outOfBoundsLines, 0);
    assert.strictEqual(a1mcp.textToFrameMismatches, 0);
    assert.strictEqual(a1mcp.frameOutOfSheetCount, 0);
    assert.strictEqual(a1mcp.rowOverlapCount, 0);
    assert(a1mcp.perRowAudit[1].frameCount >= 2);
    assert(a1mcp.perRowAudit[1].maxRowAlignDelta <= 1.0);
    results.ML01mcp = {
      pages: s1mcp.pages.length,
      r1HasRowBreak: a1mcp.perRowAudit[1].hasRowBreakClass,
      r1Frames: a1mcp.perRowAudit[1].frameCount,
      alignDeltaR1: a1mcp.perRowAudit[1].maxRowAlignDelta,
    };

    // ML01mcp_row1_spacer: R0 consome ~850px da folha 1 (residual < 1 linha de R1) -> R1 > U transporta entrada via table-row-spacer E fragmenta em folha 2->3!
    const docMcpRow1SpacerSplit = deepClone(docMcpRow1EntrySplit);
    docMcpRow1SpacerSplit.content[0].content[0].content[0].content.push({
      type: 'paragraph',
      content: [{ type: 'text', text: 'MCP-R0C0-36 fecha residual' }],
    });
    const s1mcpSp = await settleDoc(page, docMcpRow1SpacerSplit);
    const a1mcpSp = await auditMultiRowLayout2D(page);
    assert.strictEqual(s1mcpSp.diagnostics.length, 0, `ML01mcp_spacer diagnostics: ${JSON.stringify(s1mcpSp.diagnostics)}`);
    assert(s1mcpSp.breaks.some(b => b.renderer === 'table-row-spacer' && b.reasons.includes('natural_table_row')));
    assert(s1mcpSp.breaks.some(b => b.reasons.includes('table_row_intrapar_split')));
    assert.strictEqual(a1mcpSp.outOfBoundsLines, 0);
    assert.strictEqual(a1mcpSp.textToFrameMismatches, 0);
    assert.strictEqual(a1mcpSp.frameOutOfSheetCount, 0);
    assert.strictEqual(a1mcpSp.rowOverlapCount, 0);
    assert.strictEqual(a1mcpSp.perRowAudit[1].hasRowBreakClass, true);
    assert(a1mcpSp.perRowAudit[1].frameCount >= 2);
    assert(a1mcpSp.perRowAudit[1].maxRowAlignDelta <= 1.0);
    results.ML01mcp_spacer = {
      pages: s1mcpSp.pages.length,
      r1HasRowBreak: a1mcpSp.perRowAudit[1].hasRowBreakClass,
      r1Frames: a1mcpSp.perRowAudit[1].frameCount,
      alignDeltaR1: a1mcpSp.perRowAudit[1].maxRowAlignDelta,
    };

    // =========================================================================
    // ML02: Capacidade discriminante — 2 linhas fragmentadas sucessivamente (> 2 fronteiras, <= 2 por linha) + R2 curta + pós-tabela
    // =========================================================================
    const longParaText = Array.from({ length: 36 }, (_, i) => `Seg-${String(i + 1).padStart(2, '0')} texto contínuo intraparágrafo coordenado`).join(' ');
    const docMultiRowSuccessive = {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableCell',
                  content: [
                    { type: 'paragraph', content: [{ type: 'text', text: longParaText, marks: [{ type: 'underline' }] }] },
                    ...Array.from({ length: 42 }, (_, i) => ({
                      type: 'paragraph',
                      content: [{ type: 'text', text: `R0C0-P${i + 1} bloco longo primeira linha.` }],
                    })),
                  ],
                },
                {
                  type: 'tableCell',
                  content: Array.from({ length: 84 }, (_, i) => ({
                    type: 'paragraph',
                    content: [{ type: 'text', text: `R0C1-P${i + 1} coluna paralela` }],
                  })),
                },
              ],
            },
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableCell',
                  content: Array.from({ length: 78 }, (_, i) => ({
                    type: 'paragraph',
                    content: [{ type: 'text', text: `R1C0-P${i + 1} segunda linha fragmentada`, marks: i % 5 === 0 ? [{ type: 'strike' }] : undefined }],
                  })),
                },
                {
                  type: 'tableCell',
                  content: Array.from({ length: 44 }, (_, i) => ({
                    type: 'paragraph',
                    content: [{ type: 'text', text: `R1C1-P${i + 1} paralelo r1` }],
                  })),
                },
              ],
            },
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R2C0 final da tabela' }] }] },
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R2C1 final' }] }] },
              ],
            },
          ],
        },
        ...Array.from({ length: 24 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `Parágrafo posterior ${i + 1}` }] })),
      ],
    };

    const jsonExpectedBeforeLayout = await page.evaluate((d) => {
      const ed = window.__canonE2E.instance.editor;
      ed.commands.setContent(d);
      return ed.getJSON();
    }, docMultiRowSuccessive);
    const s2 = await page.evaluate(() => window.__canonE2E.whenLayoutStable());
    assert.strictEqual(s2.diagnostics.length, 0, `ML02 diagnostics: ${JSON.stringify(s2.diagnostics)}`);
    const rowSplits2 = s2.breaks.filter(b => b.reasons.includes('table_row_intrapar_split'));
    assert(rowSplits2.length >= 4, `ML02 espera >= 4 fronteiras internas acumuladas, obteve ${rowSplits2.length}`);

    const a2 = await auditMultiRowLayout2D(page);
    assert.strictEqual(a2.tableCount, 1);
    assert.strictEqual(a2.outOfBoundsLines, 0);
    assert.strictEqual(a2.textToFrameMismatches, 0);
    assert.strictEqual(a2.invalidFrameDims, 0);
    assert.strictEqual(a2.frameOutOfSheetCount, 0);
    assert.strictEqual(a2.rowOverlapCount, 0);
    assert.strictEqual(a2.perRowAudit[0].frameCount, 3);
    assert(a2.perRowAudit[1].frameCount >= 2 && a2.perRowAudit[1].frameCount <= 3);
    assert.strictEqual(a2.perRowAudit[2].frameCount, 0);
    assert(a2.perRowAudit[0].maxRowAlignDelta <= 1.0);
    assert(a2.perRowAudit[1].maxRowAlignDelta <= 1.0);
    assert(a2.perRowAudit[1].minLineTop > a2.perRowAudit[0].maxLineBottom);
    assert(a2.perRowAudit[2].minLineTop > a2.perRowAudit[1].maxLineBottom);
    assert.strictEqual(a2.postTable.outOfBounds, 0);

    results.ML02 = {
      pages: s2.pages.length,
      totalIntraparSplits: rowSplits2.length,
      r0Frames: a2.perRowAudit[0].frameCount,
      r1Frames: a2.perRowAudit[1].frameCount,
      r2Frames: a2.perRowAudit[2].frameCount,
      alignDeltaR0: a2.perRowAudit[0].maxRowAlignDelta,
      alignDeltaR1: a2.perRowAudit[1].maxRowAlignDelta,
      interRowGaps: a2.interRowGaps,
      postTableOutOfBounds: a2.postTable.outOfBounds,
    };

    // =========================================================================
    // ML03: Edição por teclado real, travessia âncora/auxiliar (DOM + PM), redução e Undo
    // =========================================================================
    const jsonAfterLayout = await page.evaluate(() => window.__canonE2E.instance.editor.getJSON());
    assert.deepStrictEqual(jsonAfterLayout, jsonExpectedBeforeLayout);

    // Travessia âncora em R0 (R0C0) e auxiliar em R1 (R1C1)
    const r0SplitPos = rowSplits2[0].pos;
    const r1SplitPos = rowSplits2[rowSplits2.length - 1].pos;
    const auxCellSplitPos = await page.evaluate(() => {
      const ed = window.__canonE2E.instance.editor;
      const tbl = ed.state.doc.firstChild;
      const r0Size = tbl.child(0).nodeSize;
      const r1c0Size = tbl.child(1).child(0).nodeSize;
      const r1c1Start = 1 + r0Size + 1 + r1c0Size + 1;
      const r1c1Dom = ed.view.nodeDOM(r1c1Start - 1);
      const spacer = r1c1Dom?.querySelector?.('.page-break-widget[data-intrapar-spacer="true"]');
      if (!spacer) return null;
      return ed.view.posAtDOM(spacer, 0);
    });

    const navR0 = await moveCaretAndVerify(page, r0SplitPos - 2, ['ArrowRight', 'ArrowRight', 'ArrowRight']);
    assert.strictEqual(navR0.hasFocus, true);
    assert.strictEqual(navR0.domInsidePm, true);
    assert(navR0.domRangeCount >= 1);
    assert.strictEqual(navR0.caretInViewport, true);
    assert(navR0.from > r0SplitPos);

    if (auxCellSplitPos !== null) {
      const navR1Aux = await moveCaretAndVerify(page, auxCellSplitPos + 2, ['ArrowLeft', 'ArrowLeft', 'ArrowLeft']);
      assert.strictEqual(navR1Aux.hasFocus, true);
      assert.strictEqual(navR1Aux.domInsidePm, true);
      assert.strictEqual(navR1Aux.caretInViewport, true);
      assert(navR1Aux.from < auxCellSplitPos);
    }

    // Posicionar cursor dentro de R1C0, digitar via teclado real, validar JSON independente e reverter com Backspace
    const editTargetInfo = await page.evaluate(() => {
      const ed = window.__canonE2E.instance.editor;
      const selFrom = ed.state.selection.from;
      const tbl = ed.state.doc.firstChild;
      const r0Size = tbl.child(0).nodeSize;
      const r1Start = 1 + r0Size + 1;
      const r1c0 = tbl.child(1).child(0);
      let pPos = r1Start + 1;
      let targetParaIdx = -1;
      let offsetInText = -1;
      for (let i = 0; i < r1c0.childCount; i++) {
        const pNode = r1c0.child(i);
        const pEnd = pPos + pNode.nodeSize;
        if (selFrom >= pPos + 1 && selFrom < pEnd) {
          targetParaIdx = i;
          offsetInText = selFrom - (pPos + 1);
          break;
        }
        pPos = pEnd;
      }
      return { selFrom, targetParaIdx, offsetInText };
    });

    if (editTargetInfo.targetParaIdx === -1) {
      // Garantir cursor explícito em R1C0 para o teste de edição
      const r1c0Probe = await page.evaluate(() => {
        const tbl = window.__canonE2E.instance.editor.state.doc.firstChild;
        return 1 + tbl.child(0).nodeSize + 1 + 1 + 2;
      });
      await moveCaretAndVerify(page, r1c0Probe, ['ArrowRight']);
    }
    const targetInfo2 = await page.evaluate(() => {
      const ed = window.__canonE2E.instance.editor;
      const selFrom = ed.state.selection.from;
      const tbl = ed.state.doc.firstChild;
      const r1c0 = tbl.child(1).child(0);
      let pPos = 1 + tbl.child(0).nodeSize + 1 + 1;
      for (let i = 0; i < r1c0.childCount; i++) {
        const pNode = r1c0.child(i);
        const pEnd = pPos + pNode.nodeSize;
        if (selFrom >= pPos + 1 && selFrom < pEnd) {
          return { selFrom, targetParaIdx: i, offsetInText: selFrom - (pPos + 1) };
        }
        pPos = pEnd;
      }
      return null;
    });
    assert(targetInfo2 !== null);

    await page.keyboard.type('K9');
    await page.evaluate(() => window.__canonE2E.whenLayoutStable());
    const jsonTyped = await page.evaluate(() => window.__canonE2E.instance.editor.getJSON());
    const expectedTyped = deepClone(jsonExpectedBeforeLayout);
    const pObj = expectedTyped.content[0].content[1].content[0].content[targetInfo2.targetParaIdx];
    const origT = pObj.content[0].text;
    pObj.content[0].text = origT.slice(0, targetInfo2.offsetInText) + 'K9' + origT.slice(targetInfo2.offsetInText);
    assert.deepStrictEqual(jsonTyped, expectedTyped);

    await page.keyboard.press('Enter');
    await page.evaluate(() => window.__canonE2E.whenLayoutStable());
    const jsonAfterEnter = await page.evaluate(() => window.__canonE2E.instance.editor.getJSON());
    const expectedEnter = deepClone(expectedTyped);
    const splitCellContent = expectedEnter.content[0].content[1].content[0].content;
    const beforeEnterTxt = pObj.content[0].text.slice(0, targetInfo2.offsetInText + 2);
    const afterEnterTxt = pObj.content[0].text.slice(targetInfo2.offsetInText + 2);
    const origMarks = splitCellContent[targetInfo2.targetParaIdx].content[0].marks;
    const mkSpan = (txt) => txt ? [{ type: 'text', text: txt, ...(origMarks ? { marks: deepClone(origMarks) } : {}) }] : [];
    splitCellContent.splice(
      targetInfo2.targetParaIdx,
      1,
      { type: 'paragraph', ...(mkSpan(beforeEnterTxt).length ? { content: mkSpan(beforeEnterTxt) } : {}) },
      { type: 'paragraph', ...(mkSpan(afterEnterTxt).length ? { content: mkSpan(afterEnterTxt) } : {}) }
    );
    assert.deepStrictEqual(jsonAfterEnter, expectedEnter);

    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await page.evaluate(() => window.__canonE2E.whenLayoutStable());
    const jsonAfterBs = await page.evaluate(() => window.__canonE2E.instance.editor.getJSON());
    assert.deepStrictEqual(jsonAfterBs, jsonExpectedBeforeLayout);

    // Encolher R0 via comando editorial e restaurar via Undo nativo!
    const shrinkRange = await page.evaluate(() => {
      const ed = window.__canonE2E.instance.editor;
      const tbl = ed.state.doc.firstChild;
      const r0 = tbl.child(0);
      const r0c0 = r0.child(0);
      const r0c1 = r0.child(1);
      const keepFrom0 = r0c0.childCount - 2;
      const keepFrom1 = r0c1.childCount - 2;
      const delFrom = 3;
      let delTo = delFrom;
      for (let i = 0; i < keepFrom0; i++) delTo += r0c0.child(i).nodeSize;
      const del2From = 1 + 1 + r0c0.nodeSize + 1;
      let del2To = del2From;
      for (let i = 0; i < keepFrom1; i++) del2To += r0c1.child(i).nodeSize;
      ed.chain().deleteRange({ from: del2From, to: del2To }).deleteRange({ from: delFrom, to: delTo }).run();
      return { keepFrom0, keepFrom1 };
    });
    const sShrunk = await page.evaluate(() => window.__canonE2E.whenLayoutStable());
    const jsonShrunk = await page.evaluate(() => window.__canonE2E.instance.editor.getJSON());
    const expectedShrunk = deepClone(jsonExpectedBeforeLayout);
    expectedShrunk.content[0].content[0].content[0].content = expectedShrunk.content[0].content[0].content[0].content.slice(shrinkRange.keepFrom0);
    expectedShrunk.content[0].content[0].content[1].content = expectedShrunk.content[0].content[0].content[1].content.slice(shrinkRange.keepFrom1);
    assert.deepStrictEqual(jsonShrunk, expectedShrunk);
    const aShrunk = await auditMultiRowLayout2D(page);
    assert.strictEqual(aShrunk.outOfBoundsLines, 0);
    assert.strictEqual(aShrunk.perRowAudit[0].frameCount, 0);
    assert(aShrunk.perRowAudit[1].frameCount >= 2);
    assert(aShrunk.perRowAudit[1].maxRowAlignDelta <= 1.0);

    await page.evaluate(() => window.__canonE2E.instance.editor.commands.undo());
    const sUndone = await page.evaluate(() => window.__canonE2E.whenLayoutStable());
    const jsonUndone = await page.evaluate(() => window.__canonE2E.instance.editor.getJSON());
    assert.deepStrictEqual(jsonUndone, jsonExpectedBeforeLayout);
    const aUndone = await auditMultiRowLayout2D(page);
    assert.strictEqual(sUndone.breaks.filter(b => b.reasons.includes('table_row_intrapar_split')).length, rowSplits2.length);
    assert.strictEqual(aUndone.outOfBoundsLines, 0);
    assert.strictEqual(aUndone.perRowAudit[0].frameCount, 3);
    assert(aUndone.perRowAudit[1].frameCount >= 2);

    // Complemento ML03 (P0.1/E1.0): edição real exclusiva por teclado alterando acomodação + Undo por teclado (Ctrl+Z)
    // restaurando semântica e geometria com registro explícito de foco e seleção.
    const r0c1EndInfo = await page.evaluate(() => {
      const ed = window.__canonE2E.instance.editor;
      const tbl = ed.state.doc.firstChild;
      const r0 = tbl.child(0);
      const r0c0 = r0.child(0);
      const r0c1 = r0.child(1);
      const r0c1Start = 2 + r0c0.nodeSize;
      const targetIdx = r0c1.childCount - 2;
      let pPos = r0c1Start + 1;
      for (let i = 0; i < targetIdx; i++) pPos += r0c1.child(i).nodeSize;
      const targetPara = r0c1.child(targetIdx);
      return {
        caretPos: pPos + 1 + targetPara.content.size,
        targetIdx,
      };
    });
    const navKbStart = await moveCaretAndVerify(page, r0c1EndInfo.caretPos, ['ArrowLeft', 'ArrowRight']);
    assert.strictEqual(navKbStart.hasFocus, true);
    assert.strictEqual(navKbStart.domInsidePm, true);

    const KB_ENTERS = 10;
    for (let k = 0; k < KB_ENTERS; k++) {
      await page.keyboard.press('Enter');
      await page.keyboard.type(`KB-${k}`);
    }
    const sKbChanged = await page.evaluate(() => window.__canonE2E.whenLayoutStable());
    assert.strictEqual(sKbChanged.diagnostics.length, 0, `ML03 keyboard shift diagnostics: ${JSON.stringify(sKbChanged.diagnostics)}`);
    const jsonKbChanged = await page.evaluate(() => window.__canonE2E.instance.editor.getJSON());
    const expectedKbChanged = deepClone(jsonExpectedBeforeLayout);
    const r0c1Arr = expectedKbChanged.content[0].content[0].content[1].content;
    r0c1Arr.splice(
      r0c1EndInfo.targetIdx + 1,
      0,
      ...Array.from({ length: KB_ENTERS }, (_, k) => ({
        type: 'paragraph',
        content: [{ type: 'text', text: `KB-${k}` }],
      }))
    );
    assert.deepStrictEqual(jsonKbChanged, expectedKbChanged);

    await page.evaluate(() => window.scrollTo(0, 0));
    const aKbChanged = await auditMultiRowLayout2D(page);
    const kbRowSplits = sKbChanged.breaks.filter(b => b.reasons.includes('table_row_intrapar_split'));
    assert.strictEqual(aKbChanged.outOfBoundsLines, 0);
    assert.strictEqual(aKbChanged.textToFrameMismatches, 0);
    assert.strictEqual(aKbChanged.rowOverlapCount, 0);
    assert.strictEqual(aKbChanged.perRowAudit[0].frameCount, 3);
    assert(aKbChanged.perRowAudit[1].frameCount >= 2 && aKbChanged.perRowAudit[1].frameCount <= 3);
    const kbSplitPosChanged = JSON.stringify(kbRowSplits.map(b => b.pos)) !== JSON.stringify(rowSplits2.map(b => b.pos));
    const kbR0BottomDelta = Number((aKbChanged.perRowAudit[0].maxLineBottom - a2.perRowAudit[0].maxLineBottom).toFixed(2));
    const kbR1TopDelta = Number((aKbChanged.perRowAudit[1].minLineTop - a2.perRowAudit[1].minLineTop).toFixed(2));
    assert(kbSplitPosChanged && (kbR0BottomDelta > 100 || kbR1TopDelta > 20 || sKbChanged.pages.length !== s2.pages.length),
      `ML03 teclado deve alterar a acomodação (splitPosChanged=${kbSplitPosChanged}, r0BotDelta=${kbR0BottomDelta}, r1TopDelta=${kbR1TopDelta}, pages=${s2.pages.length}->${sKbChanged.pages.length})`);

    const kbFocusAfterEdit = await page.evaluate(() => {
      const ed = window.__canonE2E.instance.editor;
      const pm = ed.view.dom;
      const sel = window.getSelection();
      return {
        hasFocus: document.activeElement === pm || pm.contains(document.activeElement),
        domInsidePm: Boolean(sel?.anchorNode && pm.contains(sel.anchorNode)),
        domRangeCount: sel?.rangeCount ?? 0,
        from: ed.state.selection.from,
        to: ed.state.selection.to,
      };
    });
    assert.strictEqual(kbFocusAfterEdit.hasFocus, true);
    assert.strictEqual(kbFocusAfterEdit.domInsidePm, true);

    let kbUndoSteps = 0;
    const baselineJsonStr = JSON.stringify(jsonExpectedBeforeLayout);
    for (let u = 0; u < 30; u++) {
      const curJsonStr = await page.evaluate(() => JSON.stringify(window.__canonE2E.instance.editor.getJSON()));
      if (curJsonStr === baselineJsonStr) break;
      await page.keyboard.down('Control');
      await page.keyboard.press('z');
      await page.keyboard.up('Control');
      kbUndoSteps++;
    }
    assert(kbUndoSteps >= 1 && kbUndoSteps <= 30, `Undo por teclado esperado em [1..30], obteve ${kbUndoSteps}`);
    const sKbUndone = await page.evaluate(() => window.__canonE2E.whenLayoutStable());
    const jsonKbUndone = await page.evaluate(() => window.__canonE2E.instance.editor.getJSON());
    assert.deepStrictEqual(jsonKbUndone, jsonExpectedBeforeLayout);
    assert.strictEqual(sKbUndone.diagnostics.length, 0);
    const kbUndoneRowSplits = sKbUndone.breaks.filter(b => b.reasons.includes('table_row_intrapar_split'));
    assert.strictEqual(kbUndoneRowSplits.length, rowSplits2.length);
    assert.deepStrictEqual(kbUndoneRowSplits.map(b => b.pos), rowSplits2.map(b => b.pos));
    assert.strictEqual(sKbUndone.pages.length, s2.pages.length);

    await page.evaluate(() => window.scrollTo(0, 0));
    const aKbUndone = await auditMultiRowLayout2D(page);
    assert.strictEqual(aKbUndone.outOfBoundsLines, 0);
    assert.strictEqual(aKbUndone.textToFrameMismatches, 0);
    assert.strictEqual(aKbUndone.rowOverlapCount, 0);
    assert.strictEqual(aKbUndone.perRowAudit[0].frameCount, 3);
    assert.strictEqual(aKbUndone.perRowAudit[1].frameCount, a2.perRowAudit[1].frameCount);
    assert(aKbUndone.perRowAudit[0].maxRowAlignDelta <= 1.0);
    assert(aKbUndone.perRowAudit[1].maxRowAlignDelta <= 1.0);
    assert(Math.abs(aKbUndone.perRowAudit[1].minLineTop - a2.perRowAudit[1].minLineTop) <= 1.0);

    const kbFocusAfterUndo = await page.evaluate(() => {
      const ed = window.__canonE2E.instance.editor;
      const pm = ed.view.dom;
      const sel = window.getSelection();
      return {
        hasFocus: document.activeElement === pm || pm.contains(document.activeElement),
        domInsidePm: Boolean(sel?.anchorNode && pm.contains(sel.anchorNode)),
        domRangeCount: sel?.rangeCount ?? 0,
        from: ed.state.selection.from,
        to: ed.state.selection.to,
      };
    });
    assert.strictEqual(kbFocusAfterUndo.hasFocus, true);
    assert.strictEqual(kbFocusAfterUndo.domInsidePm, true);
    assert(kbFocusAfterUndo.domRangeCount >= 1);

    results.ML03 = {
      navR0From: navR0.from,
      auxSplitChecked: auxCellSplitPos !== null,
      shrunkPages: sShrunk.pages.length,
      undoneSplits: sUndone.breaks.filter(b => b.reasons.includes('table_row_intrapar_split')).length,
      kbShiftEnters: KB_ENTERS,
      kbShiftPages: sKbChanged.pages.length,
      kbShiftSplitPosChanged: kbSplitPosChanged,
      kbShiftR1DeltaTop: Number((aKbChanged.perRowAudit[1].minLineTop - a2.perRowAudit[1].minLineTop).toFixed(2)),
      kbFocusAfterEdit,
      kbUndoSteps,
      kbUndonePages: sKbUndone.pages.length,
      kbUndoneSplits: kbUndoneRowSplits.length,
      kbFocusAfterUndo,
    };

    // =========================================================================
    // ML04a: Recusa pós-prefixo em R1 (> 2 fronteiras) -> rollback apenas de R1, R0 preservada, R2 + pós-tabela + manual contidos
    // =========================================================================
    const docLocalRollbackR1 = deepClone(docMultiRowSuccessive);
    for (let i = 0; i < 60; i++) {
      docLocalRollbackR1.content[0].content[1].content[0].content.push({
        type: 'paragraph',
        content: [{ type: 'text', text: `R1-OVER-${i + 1} excedendo teto local da linha 1` }],
      });
    }
    docLocalRollbackR1.content.push({ type: 'pageBreak' });
    docLocalRollbackR1.content.push({ type: 'paragraph', content: [{ type: 'text', text: 'Obrigação manual após recusa e fluxo posterior' }] });

    const s4a = await settleDoc(page, docLocalRollbackR1);
    assert.strictEqual(s4a.diagnostics.filter(d => d.code === 'TABLE_INTRAROW_UNSUPPORTED').length, 1);
    assert.strictEqual(s4a.diagnostics.filter(d => d.code === 'LAYOUT_CONVERGENCE_LIMIT').length, 0);
    const a4a = await auditMultiRowLayout2D(page, { excludeRowIndices: [1] });
    assert.strictEqual(a4a.perRowAudit[0].frameCount, 3);
    assert(a4a.perRowAudit[0].maxRowAlignDelta <= 1.0);
    assert.strictEqual(a4a.perRowAudit[1].frameCount, 0);
    assert.strictEqual(a4a.perRowAudit[1].cells.every(c => !c.hasFragmentedClass && c.spacers === 0), true);
    assert.strictEqual(a4a.perRowAudit[2].frameCount, 0);
    assert.strictEqual(a4a.nonExcludedOutOfBoundsLines, 0, `ML04a não-excluídos fora: ${a4a.nonExcludedOutOfBoundsLines}`);
    assert.strictEqual(a4a.postTable.outOfBounds, 0);
    assert.strictEqual(a4a.rowOverlapCount, 0);
    assert(s4a.breaks.some(b => b.origin === 'manual' && b.renderer === 'manual-spacer'));
    results.ML04a = {
      pages: s4a.pages.length,
      r0Frames: a4a.perRowAudit[0].frameCount,
      r1Frames: a4a.perRowAudit[1].frameCount,
      postOutOfBounds: a4a.postTable.outOfBounds,
      manualBreaks: s4a.breaks.filter(b => b.origin === 'manual').length,
    };

    // =========================================================================
    // ML04b: Impressão (preparePrintSession) e restauração sobre multilinha + quebras manuais
    // =========================================================================
    const docPrint = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Antes de quebra manual' }] },
        { type: 'pageBreak' },
        ...docMultiRowSuccessive.content,
        { type: 'pageBreak' },
        { type: 'paragraph', content: [{ type: 'text', text: 'Após quebra manual pós-tabela' }] },
      ],
    };
    const s4b = await settleDoc(page, docPrint);
    assert.strictEqual(s4b.diagnostics.length, 0);
    assert.strictEqual(s4b.breaks.filter(b => b.origin === 'manual').length, 2);

    await page.evaluate(async () => {
      window.__printSession = await window.__canonE2E.preparePrintSession();
    });
    const printDomState = await page.evaluate(() => ({
      inPrintMode: document.body.classList.contains('print-mode'),
      printManualBreaks: window.__printSession.snapshot.breaks.filter(b => b.origin === 'manual').length,
      printSplits: window.__printSession.snapshot.breaks.filter(b => b.reasons.includes('table_row_intrapar_split')).length,
    }));
    const printGeom = await auditMultiRowLayout2D(page);
    assert.strictEqual(printDomState.inPrintMode, true);
    assert.strictEqual(printGeom.outOfBoundsLines, 0);
    assert.strictEqual(printGeom.textToFrameMismatches, 0);
    assert.strictEqual(printGeom.rowOverlapCount, 0);
    assert(printGeom.perRowAudit[0].minSheetIdx >= 1);
    assert(printGeom.postTable.lastParaSheet > printGeom.postTable.firstParaSheet);

    await page.evaluate(async () => {
      await window.__printSession.restore();
      delete window.__printSession;
      await window.__canonE2E.whenLayoutStable();
    });
    const restoreGeom = await auditMultiRowLayout2D(page);
    assert.strictEqual(restoreGeom.outOfBoundsLines, 0);
    assert.strictEqual(restoreGeom.textToFrameMismatches, 0);
    results.ML04b = {
      printPages: printGeom.sheetsCount,
      printOutOfBounds: printGeom.outOfBoundsLines,
      restorePages: restoreGeom.sheetsCount,
      restoreOutOfBounds: restoreGeom.outOfBoundsLines,
    };

    // =========================================================================
    // ML04c: Preservação proporcional fora da elegibilidade (header, rowspan=2, lista, bold)
    // =========================================================================
    const docOutOfScope = {
      type: 'doc',
      content: [{
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Cabeçalho 1', marks: [{ type: 'bold' }] }] }] },
              { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Cabeçalho 2' }] }] },
            ],
          },
          {
            type: 'tableRow',
            content: [
              { type: 'tableCell', attrs: { rowspan: 2, colspan: 1 }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Rowspan 2 esquerda' }] }] },
              { type: 'tableCell', content: [{ type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Item lista 1' }] }] }] }] },
            ],
          },
          {
            type: 'tableRow',
            content: [{ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Célula sob rowspan' }] }] }],
          },
        ],
      }],
    };
    const s4c = await settleDoc(page, docOutOfScope);
    const a4c = await auditMultiRowLayout2D(page);
    assert.strictEqual(s4c.breaks.filter(b => b.reasons.includes('table_row_intrapar_split')).length, 0);
    assert.strictEqual(a4c.totalFrames, 0);
    assert.strictEqual(a4c.outOfBoundsLines, 0);
    results.ML04c = { pages: s4c.pages.length, frames: a4c.totalFrames, outOfBounds: a4c.outOfBoundsLines };

    // =========================================================================
    // TERM-01 (afterBlockPos === docSize) e TERM-02 (afterBlockPos === nextManualPos) com asserções explícitas
    // =========================================================================
    const baseOver = deepClone(docMultiRowSuccessive);
    for (let i = 0; i < 60; i++) {
      baseOver.content[0].content[1].content[0].content.push({
        type: 'paragraph',
        content: [{ type: 'text', text: `R1-OVER-${i + 1} excedendo teto local da linha 1` }],
      });
    }
    const docTerm01 = {
      type: 'doc',
      content: [
        baseOver.content[0],
        { type: 'paragraph', content: [{ type: 'text', text: 'Parágrafo posterior 1' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Parágrafo posterior 2' }] },
      ],
    };
    const sTerm01 = await settleDoc(page, docTerm01);
    const aTerm01 = await auditMultiRowLayout2D(page, { excludeRowIndices: [1] });
    assert.strictEqual(sTerm01.diagnostics.filter(d => d.code === 'TABLE_INTRAROW_UNSUPPORTED').length, 1);
    assert.strictEqual(sTerm01.diagnostics.filter(d => d.code === 'STALE_BREAK').length, 0);
    assert.strictEqual(sTerm01.diagnostics.filter(d => d.code === 'LAYOUT_CONVERGENCE_LIMIT').length, 0);
    assert.strictEqual(sTerm01.pages.length, 6, `TERM-01 deve projetar 6 folhas, obteve ${sTerm01.pages.length}`);
    assert.strictEqual(aTerm01.sheetsCount, 6);
    assert.strictEqual(aTerm01.perRowAudit[0].frameCount, 3);
    assert(aTerm01.perRowAudit[0].maxRowAlignDelta <= 1.0);
    assert.strictEqual(aTerm01.perRowAudit[1].frameCount, 0);
    assert.strictEqual(aTerm01.perRowAudit[1].hasRowBreakClass, false);
    assert.strictEqual(aTerm01.perRowAudit[1].cells.every(c => !c.hasFragmentedClass && c.spacers === 0 && c.overlayFragmentsAttr === 0), true);
    assert.strictEqual(aTerm01.nonExcludedOutOfBoundsLines, 0);
    assert.strictEqual(aTerm01.postTable.outOfBounds, 0, `TERM-01 postTable fora: ${aTerm01.postTable.outOfBounds}`);
    assert(sTerm01.breaks.every(b => b.effectiveDisplacement >= 220));
    assert.strictEqual(aTerm01.postTable.details.length, 2);
    assert.strictEqual(aTerm01.postTable.details[0].contained, true);
    assert.strictEqual(aTerm01.postTable.details[1].contained, true);
    assert.strictEqual(aTerm01.postTable.details[0].sheetIdx, 5);
    assert.strictEqual(aTerm01.postTable.details[1].sheetIdx, 5);
    results.TERM01 = {
      pages: sTerm01.pages.length,
      sheetsDom: aTerm01.sheetsCount,
      breaks: sTerm01.breaks.map(b => ({ pos: b.pos, renderer: b.renderer, origin: b.origin, reasons: b.reasons, disp: b.effectiveDisplacement })),
      diagnostics: sTerm01.diagnostics.map(d => ({ code: d.code, pos: d.pos })),
      postTable: aTerm01.postTable,
    };

    const docTerm02 = {
      type: 'doc',
      content: [
        baseOver.content[0],
        { type: 'paragraph', content: [{ type: 'text', text: 'Parágrafo posterior 1' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Parágrafo posterior 2' }] },
        { type: 'pageBreak' },
        { type: 'paragraph', content: [{ type: 'text', text: 'Obrigação manual após recusa e fluxo posterior' }] },
      ],
    };
    const sTerm02 = await settleDoc(page, docTerm02);
    const aTerm02 = await auditMultiRowLayout2D(page, { excludeRowIndices: [1] });
    assert.strictEqual(sTerm02.diagnostics.filter(d => d.code === 'TABLE_INTRAROW_UNSUPPORTED').length, 1);
    assert.strictEqual(sTerm02.diagnostics.filter(d => d.code === 'STALE_BREAK').length, 0);
    assert.strictEqual(sTerm02.diagnostics.filter(d => d.code === 'LAYOUT_CONVERGENCE_LIMIT').length, 0);
    assert.strictEqual(sTerm02.pages.length, 7, `TERM-02 deve projetar 7 folhas, obteve ${sTerm02.pages.length}`);
    assert.strictEqual(aTerm02.sheetsCount, 7);
    assert.strictEqual(aTerm02.perRowAudit[0].frameCount, 3);
    assert(aTerm02.perRowAudit[0].maxRowAlignDelta <= 1.0);
    assert.strictEqual(aTerm02.perRowAudit[1].frameCount, 0);
    assert.strictEqual(aTerm02.perRowAudit[1].hasRowBreakClass, false);
    assert.strictEqual(aTerm02.perRowAudit[1].cells.every(c => !c.hasFragmentedClass && c.spacers === 0 && c.overlayFragmentsAttr === 0), true);
    assert.strictEqual(aTerm02.nonExcludedOutOfBoundsLines, 0);
    assert.strictEqual(aTerm02.postTable.outOfBounds, 0, `TERM-02 postTable fora: ${aTerm02.postTable.outOfBounds}`);
    assert(sTerm02.breaks.some(b => b.origin === 'manual' && b.renderer === 'manual-spacer' && b.effectiveDisplacement >= 220));
    assert(sTerm02.breaks.every(b => b.effectiveDisplacement >= 220));
    assert.strictEqual(aTerm02.postTable.details.length, 3);
    assert.strictEqual(aTerm02.postTable.details[0].contained, true);
    assert.strictEqual(aTerm02.postTable.details[1].contained, true);
    assert.strictEqual(aTerm02.postTable.details[2].contained, true);
    assert.strictEqual(aTerm02.postTable.details[0].sheetIdx, 5);
    assert.strictEqual(aTerm02.postTable.details[1].sheetIdx, 5);
    assert.strictEqual(aTerm02.postTable.details[2].sheetIdx, 6);
    results.TERM02 = {
      pages: sTerm02.pages.length,
      sheetsDom: aTerm02.sheetsCount,
      breaks: sTerm02.breaks.map(b => ({ pos: b.pos, renderer: b.renderer, origin: b.origin, reasons: b.reasons, disp: b.effectiveDisplacement })),
      diagnostics: sTerm02.diagnostics.map(d => ({ code: d.code, pos: d.pos })),
      postTable: aTerm02.postTable,
    };

    // =========================================================================
    // SCOPE-01A: TERM-02 com fluxo longo após manual (24 parágrafos) + 2a quebra manual
    // Verifica nextTarget = intermediate - spaceLeft (zero deriva +60.25px / zero vazamento em S6)
    // =========================================================================
    const docTerm02Long = {
      type: 'doc',
      content: [
        deepClone(baseOver.content[0]),
        { type: 'paragraph', content: [{ type: 'text', text: 'Parágrafo posterior 1' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Parágrafo posterior 2' }] },
        { type: 'pageBreak' },
        ...Array.from({ length: 24 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `Pós-manual ${i + 1}` }] })),
        { type: 'pageBreak' },
        { type: 'paragraph', content: [{ type: 'text', text: 'Após 2a quebra manual' }] },
      ],
    };
    const sTerm02Long = await settleDoc(page, docTerm02Long);
    const aTerm02Long = await auditMultiRowLayout2D(page, { excludeRowIndices: [1] });
    assert.strictEqual(sTerm02Long.diagnostics.filter(d => d.code === 'TABLE_INTRAROW_UNSUPPORTED').length, 1);
    assert.strictEqual(sTerm02Long.diagnostics.filter(d => d.code === 'STALE_BREAK').length, 0);
    assert.strictEqual(sTerm02Long.diagnostics.filter(d => d.code === 'LAYOUT_CONVERGENCE_LIMIT').length, 0);
    assert.strictEqual(sTerm02Long.pages.length, 9);
    assert.strictEqual(aTerm02Long.sheetsCount, 9);
    assert.strictEqual(aTerm02Long.nonExcludedOutOfBoundsLines, 0);
    assert.strictEqual(aTerm02Long.postTable.outOfBounds, 0, `TERM02_long_after_manual postTable fora: ${aTerm02Long.postTable.outOfBounds}`);
    const lastAfter2ndManual = aTerm02Long.postTable.details[aTerm02Long.postTable.details.length - 1];
    assert.strictEqual(lastAfter2ndManual.contained, true);
    assert.strictEqual(lastAfter2ndManual.sheetIdx, 8);
    assert(Math.abs(lastAfter2ndManual.pTop - 8784) <= 1.0, `Esperava 2a manual em 8784, obteve ${lastAfter2ndManual.pTop}`);
    results.SCOPE_TERM02_long_after_manual = {
      pages: sTerm02Long.pages.length,
      sheetsDom: aTerm02Long.sheetsCount,
      manualBreaks: sTerm02Long.breaks.filter(b => b.origin === 'manual').map(b => ({ pos: b.pos, disp: b.effectiveDisplacement })),
      postOutOfBounds: aTerm02Long.postTable.outOfBounds,
      secondManualTop: lastAfter2ndManual.pTop,
      secondManualSheet: lastAfter2ndManual.sheetIdx,
    };

    // =========================================================================
    // SCOPE-01B: Contraste sem recusa (ordinário + parágrafo vazio) -> breaks.length + 1 exato
    // =========================================================================
    const docOrdinaryEmpty = {
      type: 'doc',
      content: [
        ...Array.from({ length: 24 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `Ord-${i + 1}` }] })),
        { type: 'paragraph' },
        { type: 'paragraph', content: [{ type: 'text', text: 'Ord-After-Empty' }] },
      ],
    };
    const sOrdEmpty = await settleDoc(page, docOrdinaryEmpty);
    const aOrdEmpty = await auditMultiRowLayout2D(page);
    assert.strictEqual(sOrdEmpty.diagnostics.length, 0);
    assert.strictEqual(sOrdEmpty.pages.length, sOrdEmpty.breaks.length + 1);
    assert.strictEqual(aOrdEmpty.sheetsCount, sOrdEmpty.pages.length);
    assert.strictEqual(aOrdEmpty.outOfBoundsLines, 0);
    results.SCOPE_ordinary_empty_no_refusal = {
      pages: sOrdEmpty.pages.length,
      breaks: sOrdEmpty.breaks.map(b => ({ pos: b.pos, disp: b.effectiveDisplacement })),
      outOfBounds: aOrdEmpty.outOfBoundsLines,
    };

    // =========================================================================
    // SCOPE-01C: Recusa recuperada (catchup_achieved) -> projeção retorna a breaks.length + 1 e manual usa fórmula ordinária
    // =========================================================================
    const docCatchup = {
      type: 'doc',
      content: [
        deepClone(baseOver.content[0]),
        ...Array.from({ length: 24 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `Rec-${i + 1}` }] })),
        { type: 'pageBreak' },
        { type: 'paragraph', content: [{ type: 'text', text: 'Após manual pós-retomada' }] },
      ],
    };
    const sCatchup = await settleDoc(page, docCatchup);
    const aCatchup = await auditMultiRowLayout2D(page, { excludeRowIndices: [1] });
    assert.strictEqual(sCatchup.diagnostics.filter(d => d.code === 'TABLE_INTRAROW_UNSUPPORTED').length, 1);
    assert.strictEqual(sCatchup.diagnostics.filter(d => d.code === 'STALE_BREAK').length, 0);
    assert.strictEqual(sCatchup.pages.length, sCatchup.breaks.length + 1);
    assert.strictEqual(aCatchup.nonExcludedOutOfBoundsLines, 0);
    assert.strictEqual(aCatchup.postTable.outOfBounds, 0);
    results.SCOPE_catchup_retired = {
      pages: sCatchup.pages.length,
      breaksCount: sCatchup.breaks.length,
      postOutOfBounds: aCatchup.postTable.outOfBounds,
    };

    // =========================================================================
    // SCOPE-01D: Recusas sucessivas (T1 recuperada via fluxo longo + T2 ativa terminal/pré-manual)
    // =========================================================================
    const makeRefusedTable = (tag) => ({
      type: 'table',
      content: [
        {
          type: 'tableRow',
          content: [
            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: `${tag}-R0C0` }] }] },
            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: `${tag}-R0C1` }] }] },
          ],
        },
        {
          type: 'tableRow',
          content: [
            { type: 'tableCell', content: Array.from({ length: 140 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `${tag}-R1-${i + 1}` }] })) },
            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: `${tag}-R1C1` }] }] },
          ],
        },
      ],
    });
    const docSuccessiveRef = {
      type: 'doc',
      content: [
        makeRefusedTable('T1'),
        ...Array.from({ length: 22 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `Entre-T1-T2-${i + 1}` }] })),
        makeRefusedTable('T2'),
        { type: 'paragraph', content: [{ type: 'text', text: 'Pós T2 1' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Pós T2 2' }] },
        { type: 'pageBreak' },
        { type: 'paragraph', content: [{ type: 'text', text: 'Manual após T2' }] },
      ],
    };
    const sSuccRef = await settleDoc(page, docSuccessiveRef);
    assert.strictEqual(sSuccRef.diagnostics.filter(d => d.code === 'TABLE_INTRAROW_UNSUPPORTED').length, 2);
    assert.strictEqual(sSuccRef.diagnostics.filter(d => d.code === 'STALE_BREAK').length, 0);
    assert.strictEqual(sSuccRef.diagnostics.filter(d => d.code === 'LAYOUT_CONVERGENCE_LIMIT').length, 0);
    const succTrailingCheck = await page.evaluate(() => {
      const sheets = Array.from(document.querySelectorAll('.document-presentation-sheet')).map((s, idx) => {
        const r = s.getBoundingClientRect();
        return { idx, uTop: r.top + 96, uBot: r.bottom - 96 };
      });
      const ps = Array.from(document.querySelectorAll('.ProseMirror > p')).slice(-3).map(p => {
        const r = document.createRange();
        r.selectNodeContents(p.firstChild);
        const lr = r.getClientRects()[0];
        const hit = sheets.find(sh => lr.top >= sh.uTop - 0.5 && lr.bottom <= sh.uBot + 0.5);
        return { text: p.textContent, sheetIdx: hit ? hit.idx : -1, top: Number(lr.top.toFixed(2)), bot: Number(lr.bottom.toFixed(2)) };
      });
      return { sheetsCount: sheets.length, ps };
    });
    assert.strictEqual(sSuccRef.pages.length, succTrailingCheck.sheetsCount);
    assert.strictEqual(succTrailingCheck.ps.every(x => x.sheetIdx >= 0), true, `SCOPE_successive_refusals fora: ${JSON.stringify(succTrailingCheck)}`);
    assert.strictEqual(succTrailingCheck.ps[0].sheetIdx, succTrailingCheck.ps[1].sheetIdx);
    assert.strictEqual(succTrailingCheck.ps[2].sheetIdx, succTrailingCheck.ps[1].sheetIdx + 1);
    results.SCOPE_successive_refusals = {
      pages: sSuccRef.pages.length,
      sheetsDom: succTrailingCheck.sheetsCount,
      refusalCount: sSuccRef.diagnostics.filter(d => d.code === 'TABLE_INTRAROW_UNSUPPORTED').length,
      trailingPs: succTrailingCheck.ps,
    };

    // =========================================================================
    // SCOPE-01E: Controle de preservação 1xN (ROWSPAN_GROUP_EXCEEDS_PAGE; STALE_BREAK pré-existente mantido fora do recorte)
    // =========================================================================
    const doc1x2Preserved = {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [{
            type: 'tableRow',
            content: [
              { type: 'tableCell', content: Array.from({ length: 130 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `1x2-L-${i + 1}` }] })) },
              { type: 'tableCell', content: Array.from({ length: 40 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `1x2-R-${i + 1}` }] })) },
            ],
          }],
        },
        { type: 'paragraph', content: [{ type: 'text', text: '1x2 Pós 1' }] },
        { type: 'paragraph', content: [{ type: 'text', text: '1x2 Pós 2' }] },
        { type: 'pageBreak' },
        { type: 'paragraph', content: [{ type: 'text', text: '1x2 Pós manual' }] },
      ],
    };
    const s1x2 = await settleDoc(page, doc1x2Preserved);
    const a1x2 = await auditMultiRowLayout2D(page, { excludeRowIndices: [0] });
    assert.strictEqual(s1x2.diagnostics.filter(d => d.code === 'ROWSPAN_GROUP_EXCEEDS_PAGE').length, 1);
    const manual1x2After = a1x2.postTable.details[a1x2.postTable.details.length - 1];
    assert.strictEqual(manual1x2After.contained, true);
    assert(s1x2.breaks.some(b => b.origin === 'manual' && b.renderer === 'manual-spacer'));
    results.SCOPE_1xN_preserved = {
      pages: s1x2.pages.length,
      diagnostics: s1x2.diagnostics.map(d => d.code),
      manualAfterContained: manual1x2After.contained,
      manualAfterSheet: manual1x2After.sheetIdx,
    };

    assert.strictEqual(consoleErrors.length, 0, `Erros no console: ${consoleErrors.join('; ')}`);
    assert.strictEqual(pageErrors.length, 0, `Exceções na página: ${pageErrors.join('; ')}`);

    if (process.env.CANON_ML_E2E_OUT) {
      fs.writeFileSync(process.env.CANON_ML_E2E_OUT, JSON.stringify(results, null, 2));
    }
    console.log('CANONICAL_MULTILINE_E2E_PASS', JSON.stringify(results));
  } finally {
    if (browser) await browser.close().catch(() => null);
    if (server) await server.close().catch(() => null);
  }
})();
