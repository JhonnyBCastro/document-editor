const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const puppeteer = require('puppeteer');
const { createServer } = require('vite');

async function settleAndAudit3x2(page, label, doc) {
  return page.evaluate(async ({ label, d }) => {
    const TOL = 0.5;
    const BORDER_TOL = 1.0;
    const s = window.__canonE2E;
    s.instance.editor.commands.setContent(d);
    const snap = (await s.whenLayoutStable()) ?? s.getSnapshot();
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

    const view = s.instance.editor.view;
    const ctrl = s.instance.editor.storage.pagination.controller;
    const rowEval = ctrl.getLastRowEvaluationState();
    const expectedDoc = s.instance.editor.schema.nodeFromJSON(d);
    const docEqual = s.instance.editor.state.doc.eq(expectedDoc) &&
      JSON.stringify(expectedDoc.toJSON()) === JSON.stringify(s.instance.editor.getJSON());

    const sheets = Array.from(document.querySelectorAll('.document-presentation-sheet')).map((sh, idx) => {
      const r = sh.getBoundingClientRect();
      return {
        idx,
        usable: {
          left: Number((r.left + 96).toFixed(2)),
          right: Number((r.right - 96).toFixed(2)),
          top: Number((r.top + 96).toFixed(2)),
          bottom: Number((r.bottom - 96).toFixed(2)),
        },
      };
    });

    const evalSheets = (box, tol) => {
      const hits = [];
      let bestDelta = Infinity;
      let bestSheet = -1;
      for (const sh of sheets) {
        const worst = Math.max(
          sh.usable.top - box.top,
          box.bottom - sh.usable.bottom,
          sh.usable.left - box.left,
          box.right - sh.usable.right
        );
        if (worst <= tol) hits.push(sh.idx);
        if (worst < bestDelta) { bestDelta = worst; bestSheet = sh.idx; }
      }
      return { singleSheet: hits.length === 1, sheetIdx: hits.length === 1 ? hits[0] : bestSheet, worstDelta: Number(bestDelta.toFixed(2)) };
    };
    const insideBox = (a, b, tol) => a.top >= b.top - tol && a.bottom <= b.bottom + tol && a.left >= b.left - tol && a.right <= b.right + tol;
    const overlapsVertically = (a, b) => a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;

    let outOfBoundsLines = 0, textToFrameMismatches = 0, spacerOverlaps = 0, invalidFrames = 0, frameOutOfBounds = 0, postTableOutOfBounds = 0;
    const postTable = [];
    const pm = document.querySelector('.ProseMirror');
    const firstTable = pm?.querySelector('table');
    if (pm) {
      for (const ch of Array.from(pm.children)) {
        if (ch.tagName === 'P') {
          const isAfter = firstTable ? Boolean(firstTable.compareDocumentPosition(ch) & Node.DOCUMENT_POSITION_FOLLOWING) : false;
          const w = document.createTreeWalker(ch, NodeFilter.SHOW_TEXT, {
            acceptNode: n => (n.parentElement?.closest('.page-break-widget') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
          });
          let tn;
          while ((tn = w.nextNode())) {
            if (!tn.textContent?.trim()) continue;
            const r = document.createRange();
            r.selectNodeContents(tn);
            for (const lr of Array.from(r.getClientRects())) {
              if (lr.width <= 0.1 || lr.height <= 0.1) continue;
              const es = evalSheets(lr, TOL);
              if (!es.singleSheet) {
                outOfBoundsLines++;
                if (isAfter) postTableOutOfBounds++;
              }
              if (isAfter) postTable.push({ text: tn.textContent.slice(0, 32), sheetIdx: es.sheetIdx, top: Number(lr.top.toFixed(2)), bottom: Number(lr.bottom.toFixed(2)) });
            }
          }
        }
      }
    }

    const allTrs = Array.from(document.querySelectorAll('.ProseMirror table > tbody > tr, .ProseMirror table > tr'));
    const tableRowSpacers = allTrs
      .filter(tr => tr.classList.contains('page-break-row') || tr.hasAttribute('data-page-break-row'))
      .map(tr => {
        const r = tr.getBoundingClientRect();
        return {
          height: Number(r.height.toFixed(2)),
          top: Number(r.top.toFixed(2)),
          bottom: Number(r.bottom.toFixed(2)),
          breakPos: tr.getAttribute('data-break-pos'),
          displacement: tr.getAttribute('data-displacement'),
        };
      });
    const trs = allTrs;
    const perRow = trs.map((tr, ri) => {
      const tds = Array.from(tr.children).filter(el => el.tagName === 'TD' || el.tagName === 'TH');
      let minTop = Infinity, maxBottom = -Infinity;
      const cells = tds.map((td, ci) => {
        const tdRect = td.getBoundingClientRect();
        const frames = Array.from(td.querySelectorAll('.document-cell-fragment-frame')).map(f => {
          const r = f.getBoundingClientRect();
          const es = evalSheets(r, BORDER_TOL);
          const rect = { top: Number(r.top.toFixed(2)), bottom: Number(r.bottom.toFixed(2)), left: Number(r.left.toFixed(2)), right: Number(r.right.toFixed(2)) };
          if (r.width <= 0 || r.height <= 0 || es.sheetIdx < 0) invalidFrames++;
          if (!es.singleSheet || es.sheetIdx < 0 || !insideBox(rect, sheets[es.sheetIdx].usable, BORDER_TOL)) {
            frameOutOfBounds++;
          }
          return {
            idx: Number(f.getAttribute('data-fragment-index')),
            sheetIdx: es.sheetIdx,
            singleSheet: es.singleSheet,
            rect,
          };
        });
        const spRects = Array.from(td.querySelectorAll('.page-break-widget')).map(sp => sp.getBoundingClientRect());
        let cellMinTop = Infinity, cellMaxBottom = -Infinity;
        const cellSheetSet = new Set();
        const w = document.createTreeWalker(td, NodeFilter.SHOW_TEXT, {
          acceptNode: n => (n.parentElement?.closest('.page-break-widget, .document-cell-fragment-overlay') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
        });
        let tn;
        while ((tn = w.nextNode())) {
          if (!tn.textContent?.trim()) continue;
          const r = document.createRange();
          r.selectNodeContents(tn);
          for (const lr of Array.from(r.getClientRects())) {
            if (lr.width <= 0.1 || lr.height <= 0.1) continue;
            minTop = Math.min(minTop, lr.top);
            maxBottom = Math.max(maxBottom, lr.bottom);
            cellMinTop = Math.min(cellMinTop, lr.top);
            cellMaxBottom = Math.max(cellMaxBottom, lr.bottom);
            const es = evalSheets(lr, TOL);
            if (!es.singleSheet) outOfBoundsLines++;
            if (es.sheetIdx >= 0) cellSheetSet.add(es.sheetIdx);
            if (frames.length > 0) {
              if (frames.filter(fr => insideBox(lr, fr.rect, BORDER_TOL) && fr.sheetIdx === es.sheetIdx).length !== 1) textToFrameMismatches++;
            } else if (!insideBox(lr, tdRect, BORDER_TOL)) {
              textToFrameMismatches++;
            }
            for (const sp of spRects) if (overlapsVertically(lr, sp)) spacerOverlaps++;
          }
        }
        const overlay = td.querySelector('.document-cell-fragment-overlay');
        return {
          ci,
          minLineTop: Number.isFinite(cellMinTop) ? Number(cellMinTop.toFixed(2)) : null,
          maxLineBottom: Number.isFinite(cellMaxBottom) ? Number(cellMaxBottom.toFixed(2)) : null,
          sheetIndices: Array.from(cellSheetSet),
          framesCount: frames.length,
          overlayAttr: overlay ? Number(overlay.getAttribute('data-cell-fragments')) : 0,
          frames,
          spacersCount: spRects.length,
        };
      });
      let alignDelta = 0;
      if (cells.length >= 2 && cells[0].frames.length > 0 && cells.every(c => c.frames.length === cells[0].frames.length)) {
        for (let fi = 0; fi < cells[0].frames.length; fi++) {
          const tops = cells.map(c => c.frames[fi].rect.top);
          const bots = cells.map(c => c.frames[fi].rect.bottom);
          alignDelta = Math.max(alignDelta, Math.max(...tops) - Math.min(...tops), Math.max(...bots) - Math.min(...bots));
        }
      }
      return {
        ri,
        minLineTop: Number.isFinite(minTop) ? Number(minTop.toFixed(2)) : null,
        maxLineBottom: Number.isFinite(maxBottom) ? Number(maxBottom.toFixed(2)) : null,
        alignDelta: Number(alignDelta.toFixed(2)),
        framesPerCell: cells.map(c => c.framesCount),
        overlayAttrs: cells.map(c => c.overlayAttr),
        spacersPerCell: cells.map(c => c.spacersCount),
        cellRanges: cells.map(c => ({ minTop: c.minLineTop, maxBottom: c.maxLineBottom, sheets: c.sheetIndices })),
      };
    });

    let rowOverlapCount = 0;
    for (let r = 1; r < perRow.length; r++) {
      if (perRow[r].minLineTop !== null && perRow[r - 1].maxLineBottom !== null && perRow[r].minLineTop < perRow[r - 1].maxLineBottom - 0.5) {
        rowOverlapCount++;
      }
    }

    const brs = [];
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === 'hardBreak') {
        const dom = view.nodeDOM(pos);
        const rng = document.createRange();
        if (dom) rng.selectNode(dom);
        const rc = dom ? rng.getClientRects()[0] : null;
        const es = rc ? evalSheets(rc, TOL) : null;
        brs.push({
          pos,
          rect: rc ? { top: Number(rc.top.toFixed(2)), bottom: Number(rc.bottom.toFixed(2)), w: Number(rc.width.toFixed(2)), h: Number(rc.height.toFixed(2)), sheetIdx: es.sheetIdx, singleSheet: es.singleSheet } : null,
        });
      }
    });

    let suffixFirstLine = null;
    if (trs[1]) {
      const w = document.createTreeWalker(trs[1].children[0], NodeFilter.SHOW_TEXT, {
        acceptNode: n => (n.parentElement?.closest('.page-break-widget, .document-cell-fragment-overlay') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
      });
      let tn;
      while ((tn = w.nextNode())) {
        const idx = tn.textContent ? tn.textContent.indexOf('S-01') : -1;
        if (idx >= 0) {
          const r = document.createRange();
          r.setStart(tn, idx);
          r.setEnd(tn, Math.min(tn.textContent.length, idx + 4));
          const rc = r.getClientRects()[0];
          if (rc) {
            const es = evalSheets(rc, TOL);
            suffixFirstLine = { top: Number(rc.top.toFixed(2)), bottom: Number(rc.bottom.toFixed(2)), sheetIdx: es.sheetIdx, singleSheet: es.singleSheet };
          }
          break;
        }
      }
    }

    return {
      label, docEqual, pages: snap.pages.length, breaks: snap.breaks, diagnostics: snap.diagnostics,
      sheets, rowEval, perRow, tableRowSpacers, rowOverlapCount, outOfBoundsLines, textToFrameMismatches,
      spacerOverlaps, invalidFrames, frameOutOfBounds, postTableOutOfBounds, brs, suffixFirstLine, postTable,
    };
  }, { label, d: doc });
}

(async () => {
  const rootDir = path.resolve(__dirname, '../..');
  if (!fs.existsSync(path.join(rootDir, 'dist', 'pagination.es.js'))) {
    throw new Error('Run npm run build before E2E');
  }

  let server;
  let browser;
  try {
    server = await createServer({ root: rootDir, configFile: false, optimizeDeps: { entries: ['tests/e2e/canonical-intrarow-evolution.html'] }, server: { port: 0, host: '127.0.0.1' } });
    await server.listen();
    const port = server.httpServer.address().port;
    browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox', '--disable-setuid-sandbox'] });
    const page = await browser.newPage();
    page.setDefaultTimeout(30000);
    await page.setViewport({ width: 1440, height: 1400 });
    await page.goto(`http://127.0.0.1:${port}/tests/e2e/canonical-intrarow-evolution.html`, { waitUntil: 'load' });
    await page.waitForFunction(() => Boolean(window.__canonE2E?.getSnapshot()), { timeout: 15000 });

    const makePrefix = (n) => Array.from({ length: n }, (_, i) => `P-${String(i + 1).padStart(2, '0')} coordenação multilinha`).join(' ');
    const makeSuffix = (n) => Array.from({ length: n }, (_, i) => `S-${String(i + 1).padStart(2, '0')} continuação após quebra`).join(' ');

    const build3x2 = (r1ParaContent, opts = {}) => ({
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: Array.from({ length: opts.r0Count ?? 12 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `R0C0-${i + 1} linha inicial válida` }] })) },
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R0C1 paralela' }] }] },
              ],
            },
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: [{ type: 'paragraph', content: r1ParaContent }] },
                {
                  type: 'tableCell',
                  content: opts.r1C1Content ?? Array.from({ length: 3 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `R1C1-${i + 1} paralela` }] })),
                },
              ],
            },
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R2C0 linha seguinte', ...(opts.r2Bold ? { marks: [{ type: 'bold' }] } : {}) }] }] },
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R2C1 linha seguinte' }] }] },
              ],
            },
          ],
        },
        ...(opts.withManual
          ? [
              { type: 'paragraph', content: [{ type: 'text', text: 'Antes da quebra manual.' }] },
              { type: 'pageBreak' },
              { type: 'paragraph', content: [{ type: 'text', text: 'Após a quebra manual.' }] },
            ]
          : [{ type: 'paragraph', content: [{ type: 'text', text: 'Parágrafo posterior após tabela 3×2.' }] }]),
      ],
    });

    // 1. Referência textual M×N (controle sem hardBreak)
    const textRef = await settleAndAudit3x2(page, 'TEXT_REF_36', build3x2([
      { type: 'text', text: `${makePrefix(36)} ${makeSuffix(45)}` },
    ]));
    assert.strictEqual(textRef.docEqual, true);
    assert.strictEqual(textRef.diagnostics.length, 0);
    assert.strictEqual(textRef.pages, 2);
    assert.strictEqual(textRef.outOfBoundsLines, 0);
    assert.strictEqual(textRef.textToFrameMismatches, 0);
    assert.strictEqual(textRef.rowOverlapCount, 0);

    // 2. Contraste 1 hardBreak (S-01 abre folha 1 em 1196px)
    const singleHb = await settleAndAudit3x2(page, 'SINGLE_HB_36', build3x2([
      { type: 'text', text: makePrefix(36) },
      { type: 'hardBreak' },
      { type: 'text', text: makeSuffix(45) },
    ]));
    assert.strictEqual(singleHb.docEqual, true);
    assert.strictEqual(singleHb.diagnostics.length, 0);
    assert.strictEqual(singleHb.pages, 2);
    assert.strictEqual(singleHb.outOfBoundsLines, 0);

    // 3. Exemplar principal: 3×2 com dois hardBreak consecutivos na linha intermediária R1
    const doubleHb = await settleAndAudit3x2(page, 'DOUBLE_HB_36', build3x2([
      { type: 'text', text: makePrefix(36) },
      { type: 'hardBreak' },
      { type: 'hardBreak' },
      { type: 'text', text: makeSuffix(45) },
    ]));
    assert.strictEqual(doubleHb.docEqual, true);
    assert.strictEqual(doubleHb.diagnostics.length, 0);
    assert.strictEqual(doubleHb.pages, 2);
    assert.strictEqual(doubleHb.breaks.length, 1);
    assert.strictEqual(doubleHb.breaks[0].pos, doubleHb.brs[1].pos);
    assert.deepStrictEqual(doubleHb.breaks[0].reasons, ['table_cell_intrapar_split', 'table_row_intrapar_split']);
    assert.strictEqual(doubleHb.brs[0].rect.sheetIdx, 0);
    assert.strictEqual(doubleHb.brs[1].rect.sheetIdx, 1);
    assert.strictEqual(doubleHb.brs[1].rect.singleSheet, true);
    assert.strictEqual(doubleHb.brs[1].rect.w, 0);
    assert(doubleHb.brs[1].rect.h > 0);
    assert.strictEqual(doubleHb.suffixFirstLine.sheetIdx, 1);
    const lineHeightDelta = Number((doubleHb.suffixFirstLine.top - singleHb.suffixFirstLine.top).toFixed(2));
    assert(lineHeightDelta >= 20 && lineHeightDelta <= 26, `lineHeightDelta=${lineHeightDelta}`);
    assert.deepStrictEqual(doubleHb.perRow[0].framesPerCell, [0, 0]); // R0 preservada
    assert.deepStrictEqual(doubleHb.perRow[1].framesPerCell, [2, 2]); // R1 fragmentada coordenadamente
    assert.deepStrictEqual(doubleHb.perRow[1].overlayAttrs, [2, 2]);
    assert.deepStrictEqual(doubleHb.perRow[1].spacersPerCell, [1, 0]);
    assert.strictEqual(doubleHb.perRow[1].alignDelta <= 1.0, true);
    assert.deepStrictEqual(doubleHb.perRow[2].framesPerCell, [0, 0]); // R2 contida na folha 1
    assert(doubleHb.perRow[2].minLineTop > doubleHb.perRow[1].maxLineBottom);
    assert.strictEqual(doubleHb.rowOverlapCount, 0);
    assert.strictEqual(doubleHb.outOfBoundsLines, 0);
    assert.strictEqual(doubleHb.textToFrameMismatches, 0);
    assert.strictEqual(doubleHb.spacerOverlaps, 0);
    assert.strictEqual(doubleHb.invalidFrames, 0);
    assert.strictEqual(doubleHb.postTableOutOfBounds, 0);
    assert.strictEqual(doubleHb.postTable[0].sheetIdx, 1);

    // 4. Ambas as células de R1 transbordando coordenadamente (spacers=[1,1], alignDelta<=1)
    const bothCells = await settleAndAudit3x2(page, 'BOTH_CELLS_OVERFLOW_DOUBLE_HB', build3x2(
      [
        { type: 'text', text: makePrefix(36) },
        { type: 'hardBreak' },
        { type: 'hardBreak' },
        { type: 'text', text: makeSuffix(45) },
      ],
      { r1C1Content: Array.from({ length: 36 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `R1C1-${i + 1} paralela longa` }] })) }
    ));
    assert.strictEqual(bothCells.docEqual, true);
    assert.strictEqual(bothCells.diagnostics.length, 0);
    assert.strictEqual(bothCells.breaks[0].pos, bothCells.brs[1].pos);
    assert.deepStrictEqual(bothCells.perRow[1].spacersPerCell, [1, 1]);
    assert.deepStrictEqual(bothCells.perRow[1].framesPerCell, [2, 2]);
    assert(bothCells.perRow[1].alignDelta <= 1.0);
    assert.strictEqual(bothCells.outOfBoundsLines, 0);
    assert.strictEqual(bothCells.textToFrameMismatches, 0);

    // 5. Disposição anterior com quebra aceita em R0 (R0 fragmentada 0->1 e R1 fragmentada na fronteira exata br2) + precedência manual
    const priorAndManual = await settleAndAudit3x2(page, 'PRIOR_SPLIT_AND_MANUAL_DOUBLE_HB', build3x2(
      [
        { type: 'text', text: makePrefix(43) },
        { type: 'hardBreak' },
        { type: 'hardBreak' },
        { type: 'text', text: makeSuffix(45) },
      ],
      { r0Count: 44, withManual: true }
    ));
    assert.strictEqual(priorAndManual.docEqual, true);
    assert.strictEqual(priorAndManual.diagnostics.length, 0);
    assert(priorAndManual.perRow[0].framesPerCell[0] >= 2);
    assert(priorAndManual.perRow[1].framesPerCell[0] >= 2);
    assert.strictEqual(priorAndManual.breaks[1].pos, priorAndManual.brs[1].pos);
    assert.strictEqual(priorAndManual.brs[0].rect.sheetIdx, 1);
    assert.strictEqual(priorAndManual.brs[1].rect.sheetIdx, 2);
    assert.strictEqual(priorAndManual.outOfBoundsLines, 0);
    assert.strictEqual(priorAndManual.textToFrameMismatches, 0);
    assert(priorAndManual.breaks.some(b => b.origin === 'manual' && b.reasons.includes('manual_page_break')));

    // 6. Preservação da abrangência global da guarda M×N: mark bold em R2 continua recusando a tabela inteira
    const globalGuard = await settleAndAudit3x2(page, 'GLOBAL_GUARD_BOLD_IN_R2', build3x2(
      [
        { type: 'text', text: makePrefix(36) },
        { type: 'hardBreak' },
        { type: 'hardBreak' },
        { type: 'text', text: makeSuffix(45) },
      ],
      { r2Bold: true }
    ));
    assert(globalGuard.diagnostics.some(d => d.code === 'TABLE_INTRAROW_UNSUPPORTED'));
    assert.strictEqual(globalGuard.perRow[1].framesPerCell[0], 0);

    // Verifica diretamente contenção de molduras (não apenas invalidFrames) em todos os casos fragmentados
    for (const audited of [textRef, singleHb, doubleHb, bothCells, priorAndManual]) {
      assert.strictEqual(audited.frameOutOfBounds, 0, `${audited.label} frameOutOfBounds=${audited.frameOutOfBounds}`);
      assert.strictEqual(audited.invalidFrames, 0, `${audited.label} invalidFrames=${audited.invalidFrames}`);
    }

    // 7. Uso normal — Linha intermediária curta com dois hardBreak excede o residual da Folha 0 e é transportada inteira à Folha 1 sem divisão interna
    const shortRowNormal = await settleAndAudit3x2(page, 'SHORT_R1_DOUBLE_HB_NORMAL', build3x2(
      [
        { type: 'text', text: 'Linha inicial curta antes da quebra' },
        { type: 'hardBreak' },
        { type: 'hardBreak' },
        { type: 'text', text: 'S-01 continuação curta em R1C0' },
      ],
      {
        r0Count: 34,
        r1C1Content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R1C1 paralela curta conjunta' }] }],
      }
    ));
    assert.strictEqual(shortRowNormal.docEqual, true);
    assert.strictEqual(shortRowNormal.diagnostics.length, 0);
    assert.strictEqual(shortRowNormal.pages, 2);
    assert.strictEqual(shortRowNormal.breaks.length, 1);
    assert.strictEqual(shortRowNormal.breaks[0].renderer, 'table-row-spacer');
    assert(shortRowNormal.breaks[0].reasons.includes('natural_table_row'));
    assert(!shortRowNormal.breaks[0].reasons.includes('table_cell_intrapar_split'));
    assert(!shortRowNormal.breaks[0].reasons.includes('table_row_intrapar_split'));
    assert.strictEqual(shortRowNormal.tableRowSpacers.length, 1);
    assert.strictEqual(shortRowNormal.perRow[0].maxLineBottom <= shortRowNormal.sheets[0].usable.bottom + 0.5, true);
    assert.deepStrictEqual(shortRowNormal.perRow[1].framesPerCell, [0, 0]);
    assert.deepStrictEqual(shortRowNormal.perRow[1].spacersPerCell, [0, 0]);
    assert.deepStrictEqual(shortRowNormal.perRow[1].cellRanges[0].sheets, [1]);
    assert.deepStrictEqual(shortRowNormal.perRow[1].cellRanges[1].sheets, [1]);
    assert.strictEqual(shortRowNormal.perRow[1].cellRanges[0].minTop >= shortRowNormal.sheets[1].usable.top - 0.5, true);
    assert.strictEqual(shortRowNormal.perRow[1].cellRanges[1].minTop >= shortRowNormal.sheets[1].usable.top - 0.5, true);
    assert.strictEqual(shortRowNormal.perRow[1].maxLineBottom <= shortRowNormal.sheets[1].usable.bottom + 0.5, true);
    assert.strictEqual(shortRowNormal.brs[0].rect.sheetIdx, 1);
    assert.strictEqual(shortRowNormal.brs[1].rect.sheetIdx, 1);
    assert.strictEqual(shortRowNormal.brs[0].rect.singleSheet, true);
    assert.strictEqual(shortRowNormal.brs[1].rect.singleSheet, true);
    assert(shortRowNormal.suffixFirstLine.top > shortRowNormal.brs[0].rect.bottom);
    assert.strictEqual(shortRowNormal.suffixFirstLine.sheetIdx, 1);
    assert(shortRowNormal.perRow[2].minLineTop > shortRowNormal.perRow[1].maxLineBottom);
    assert.strictEqual(shortRowNormal.perRow[2].maxLineBottom <= shortRowNormal.sheets[1].usable.bottom + 0.5, true);
    assert.strictEqual(shortRowNormal.postTable[0].sheetIdx, 1);
    assert.strictEqual(shortRowNormal.postTableOutOfBounds, 0);
    assert.strictEqual(shortRowNormal.outOfBoundsLines, 0);
    assert.strictEqual(shortRowNormal.frameOutOfBounds, 0);

    console.log('TABLE_MXN_EMPTY_VISUAL_UNIT_E2E_PASS', JSON.stringify({
      browserVersion: await browser.version(),
      lineHeightDelta,
      textRef: { pages: textRef.pages, breakPos: textRef.breaks[0].pos, disp: textRef.breaks[0].effectiveDisplacement, r1Range: [textRef.perRow[1].minLineTop, textRef.perRow[1].maxLineBottom], frameOutOfBounds: textRef.frameOutOfBounds },
      singleHb: { pages: singleHb.pages, breakPos: singleHb.breaks[0].pos, suffixTop: singleHb.suffixFirstLine.top, r2Top: singleHb.perRow[2].minLineTop, frameOutOfBounds: singleHb.frameOutOfBounds },
      doubleHb: {
        pages: doubleHb.pages, breakPos: doubleHb.breaks[0].pos, disp: doubleHb.breaks[0].effectiveDisplacement,
        br1Rect: doubleHb.brs[0].rect, br2Pos: doubleHb.brs[1].pos, br2Rect: doubleHb.brs[1].rect,
        suffixTop: doubleHb.suffixFirstLine.top, r2Top: doubleHb.perRow[2].minLineTop, postTop: doubleHb.postTable[0].top,
        alignDelta: doubleHb.perRow[1].alignDelta, frameOutOfBounds: doubleHb.frameOutOfBounds,
      },
      bothCells: { spacers: bothCells.perRow[1].spacersPerCell, frames: bothCells.perRow[1].framesPerCell, alignDelta: bothCells.perRow[1].alignDelta, frameOutOfBounds: bothCells.frameOutOfBounds },
      priorAndManual: {
        pages: priorAndManual.pages,
        breaks: priorAndManual.breaks.map(b => ({ pos: b.pos, reasons: b.reasons })),
        brs: priorAndManual.brs,
        r0Frames: priorAndManual.perRow[0].framesPerCell,
        r1Frames: priorAndManual.perRow[1].framesPerCell,
        frameOutOfBounds: priorAndManual.frameOutOfBounds,
      },
      globalGuard: { diagCodes: globalGuard.diagnostics.map(d => d.code), r1Frames: globalGuard.perRow[1].framesPerCell },
      shortRowNormal: {
        pages: shortRowNormal.pages,
        breaks: shortRowNormal.breaks,
        tableRowSpacers: shortRowNormal.tableRowSpacers,
        r0Range: [shortRowNormal.perRow[0].minLineTop, shortRowNormal.perRow[0].maxLineBottom],
        r1Cells: shortRowNormal.perRow[1].cellRanges,
        r1Frames: shortRowNormal.perRow[1].framesPerCell,
        brs: shortRowNormal.brs,
        suffixFirstLine: shortRowNormal.suffixFirstLine,
        r2Range: [shortRowNormal.perRow[2].minLineTop, shortRowNormal.perRow[2].maxLineBottom],
        postTable: shortRowNormal.postTable,
        rowEvalConclusions: shortRowNormal.rowEval?.rowEvaluations?.length ?? 0,
      },
    }));
  } finally {
    await browser?.close();
    await server?.close();
  }
})();
