const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const puppeteer = require('puppeteer');
const { createServer } = require('vite');

async function settleDoc(page, doc) {
  return page.evaluate(async (d) => {
    const s = window.__canonE2E;
    s.instance.editor.commands.setContent(d);
    return (await s.whenLayoutStable()) ?? s.getSnapshot();
  }, doc);
}

async function auditCanonicalGeometry2D(page) {
  return page.evaluate(() => {
    const TOL_CONTENT = 0.5;
    const TOL_BORDER = 1.0;

    const sheets = Array.from(document.querySelectorAll('.document-presentation-sheet')).map((s, idx) => {
      const r = s.getBoundingClientRect();
      return {
        idx,
        usable: { left: r.left + 96, right: r.right - 96, top: r.top + 96, bottom: r.bottom - 96 },
      };
    });

    const evalSheets = (box, tol) => {
      const hits = [];
      let bestDelta = Infinity;
      let bestSheet = -1;
      for (const s of sheets) {
        const worst = Math.max(
          s.usable.top - box.top,
          box.bottom - s.usable.bottom,
          s.usable.left - box.left,
          box.right - s.usable.right
        );
        if (worst <= tol) hits.push(s.idx);
        if (worst < bestDelta) {
          bestDelta = worst;
          bestSheet = s.idx;
        }
      }
      return { singleSheet: hits.length === 1, sheetIdx: hits.length === 1 ? hits[0] : bestSheet, worstDelta: Number(bestDelta.toFixed(2)) };
    };

    const insideBox = (a, b, tol) =>
      a.top >= b.top - tol && a.bottom <= b.bottom + tol && a.left >= b.left - tol && a.right <= b.right + tol;
    const overlapsVertically = (a, b) => a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;

    let externalClientRects = 0;
    let externalOutOfBounds = 0;
    let cellClientRects = 0;
    let cellOutOfBounds = 0;
    let cellFrameMismatch = 0;
    let cellSpacerOverlap = 0;
    let invalidFrames = 0;

    const pm = document.querySelector('.ProseMirror');
    const allSpacers = Array.from(document.querySelectorAll('.ProseMirror .page-break-widget')).map(sp => sp.getBoundingClientRect());

    if (pm) {
      for (const child of Array.from(pm.children)) {
        if (child.tagName === 'P') {
          const walker = document.createTreeWalker(child, NodeFilter.SHOW_TEXT, {
            acceptNode: n => (n.parentElement?.closest('.page-break-widget') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
          });
          let tn;
          while ((tn = walker.nextNode())) {
            if (!tn.textContent?.trim()) continue;
            const range = document.createRange();
            range.selectNodeContents(tn);
            for (const lr of Array.from(range.getClientRects())) {
              if (lr.width <= 0.1 || lr.height <= 0.1) continue;
              externalClientRects++;
              if (!evalSheets(lr, TOL_CONTENT).singleSheet) externalOutOfBounds++;
            }
          }
        }
      }
    }

    const tds = Array.from(document.querySelectorAll('.ProseMirror td'));
    const perCell = tds.map((td, tdIdx) => {
      const tdRect = td.getBoundingClientRect();
      const frames = Array.from(td.querySelectorAll('.document-cell-fragment-frame')).map(f => {
        const r = f.getBoundingClientRect();
        const es = evalSheets(r, TOL_BORDER);
        if (r.width <= 0 || r.height <= 0 || es.sheetIdx < 0) invalidFrames++;
        return {
          idx: Number(f.getAttribute('data-fragment-index')),
          sheetIdx: es.sheetIdx,
          rect: { top: Number(r.top.toFixed(2)), bottom: Number(r.bottom.toFixed(2)), left: Number(r.left.toFixed(2)), right: Number(r.right.toFixed(2)), width: Number(r.width.toFixed(2)), height: Number(r.height.toFixed(2)) },
        };
      });
      const tdSpacers = Array.from(td.querySelectorAll('.page-break-widget')).map(sp => sp.getBoundingClientRect());

      const walker = document.createTreeWalker(td, NodeFilter.SHOW_TEXT, {
        acceptNode: n => (n.parentElement?.closest('.page-break-widget, .document-cell-fragment-overlay') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
      });
      let tn;
      while ((tn = walker.nextNode())) {
        if (!tn.textContent?.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(tn);
        for (const lr of Array.from(range.getClientRects())) {
          if (lr.width <= 0.1 || lr.height <= 0.1) continue;
          cellClientRects++;
          const es = evalSheets(lr, TOL_CONTENT);
          if (!es.singleSheet) cellOutOfBounds++;
          if (frames.length > 0) {
            if (frames.filter(fr => insideBox(lr, fr.rect, TOL_BORDER) && fr.sheetIdx === es.sheetIdx).length !== 1) {
              cellFrameMismatch++;
            }
          } else if (!insideBox(lr, tdRect, TOL_BORDER)) {
            cellFrameMismatch++;
          }
          for (const sp of tdSpacers) {
            if (overlapsVertically(lr, sp)) cellSpacerOverlap++;
          }
        }
      }

      const overlay = td.querySelector('.document-cell-fragment-overlay');
      return {
        tdIdx,
        hasFragmentedClass: td.classList.contains('document-fragmented-cell'),
        overlayFragmentsAttr: overlay ? Number(overlay.getAttribute('data-cell-fragments')) : 0,
        frames,
        spacersCount: tdSpacers.length,
      };
    });

    let maxFrameAlignDelta = 0;
    if (perCell.length >= 2 && perCell[0].frames.length > 0 && perCell.every(c => c.frames.length === perCell[0].frames.length)) {
      for (let fi = 0; fi < perCell[0].frames.length; fi++) {
        const tops = perCell.map(c => c.frames[fi].rect.top);
        const bots = perCell.map(c => c.frames[fi].rect.bottom);
        maxFrameAlignDelta = Math.max(
          maxFrameAlignDelta,
          Math.max(...tops) - Math.min(...tops),
          Math.max(...bots) - Math.min(...bots)
        );
      }
    }

    return {
      sheetsCount: sheets.length,
      totalSpacers: allSpacers.length,
      externalClientRects,
      externalOutOfBounds,
      cellClientRects,
      cellOutOfBounds,
      cellFrameMismatch,
      cellSpacerOverlap,
      invalidFrames,
      maxFrameAlignDelta: Number(maxFrameAlignDelta.toFixed(2)),
      perCell,
    };
  });
}

(async () => {
  const rootDir = path.resolve(__dirname, '../..');
  const distLibPath = path.join(rootDir, 'dist', 'pagination.es.js');
  if (!fs.existsSync(distLibPath)) throw new Error('Run npm run build before running canonical E2E');

  let server;
  let browser;
  const consoleErrors = [];
  const pageErrors = [];
  const results = {};

  try {
    server = await createServer({ root: rootDir, configFile: false, server: { port: 0, host: '127.0.0.1' } });
    await server.listen();
    const port = server.httpServer.address().port;

    browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox', '--disable-setuid-sandbox'] });
    const page = await browser.newPage();
    page.setDefaultTimeout(30000);
    await page.setViewport({ width: 1440, height: 1400 });
    page.on('console', m => {
      if (m.type() === 'error' && !m.text().includes('404 (Not Found)')) consoleErrors.push(m.text());
    });
    page.on('pageerror', e => pageErrors.push(e.message));

    await page.goto(`http://127.0.0.1:${port}/tests/e2e/canonical-intrarow-evolution.html`, { waitUntil: 'load' });
    await page.waitForFunction(() => Boolean(window.__canonE2E?.getSnapshot()), { timeout: 15000 });

    // CR-01: Transporte integral com mark bold preservado (IMPL-001) + permanência quando cabe no residual
    const docCr01Stay = {
      type: 'doc',
      content: [
        ...Array.from({ length: 8 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `Stay-${i + 1}` }] })),
        {
          type: 'table',
          content: [{
            type: 'tableRow',
            content: [
              { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Negrito stay', marks: [{ type: 'bold' }] }] }] },
              { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Par' }] }] },
            ],
          }],
        },
      ],
    };
    const sStay = await settleDoc(page, docCr01Stay);
    const aStay = await auditCanonicalGeometry2D(page);
    assert.strictEqual(sStay.pages.length, 1);
    assert.strictEqual(sStay.breaks.length, 0);
    assert.strictEqual(aStay.cellOutOfBounds, 0);
    assert.strictEqual(aStay.externalOutOfBounds, 0);

    const docCr01Transport = {
      type: 'doc',
      content: [
        ...Array.from({ length: 18 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `IntPre-${i + 1}` }] })),
        {
          type: 'table',
          content: [{
            type: 'tableRow',
            content: [
              { type: 'tableCell', content: Array.from({ length: 12 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `Bold-${i + 1}`, marks: i === 0 ? [{ type: 'bold' }] : undefined }] })) },
              { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Curta B' }] }] },
            ],
          }],
        },
      ],
    };
    const sTr = await settleDoc(page, docCr01Transport);
    const aTr = await auditCanonicalGeometry2D(page);
    assert.strictEqual(sTr.pages.length, 2);
    assert.deepStrictEqual(sTr.breaks.map(b => b.reasons), [['table_integral_transport']]);
    assert.strictEqual(aTr.cellOutOfBounds, 0);
    results.CR01 = { stayPages: sStay.pages.length, transportBreaks: sTr.breaks.map(b => b.reasons) };

    // CR-02a: 1x3 assimétrica com parágrafo vazio, underline/strike e 1 fronteira compartilhada (2 áreas)
    const doc1x3OneBound = {
      type: 'doc',
      content: [{
        type: 'table',
        content: [{
          type: 'tableRow',
          content: [
            {
              type: 'tableCell',
              content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'Intro underline', marks: [{ type: 'underline' }] }] },
                { type: 'paragraph' },
                ...Array.from({ length: 50 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `Col0-L${i + 1} conteúdo textual.` }] })),
              ],
            },
            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Col1 Curta' }] }] },
            {
              type: 'tableCell',
              content: Array.from({ length: 46 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `Col2-L${i + 1}`, marks: i % 4 === 0 ? [{ type: 'strike' }] : undefined }] })),
            },
          ],
        }],
      }],
    };
    const s2a = await settleDoc(page, doc1x3OneBound);
    const a2a = await auditCanonicalGeometry2D(page);
    assert.strictEqual(s2a.diagnostics.length, 0);
    assert.strictEqual(s2a.pages.length, 2);
    assert.strictEqual(s2a.breaks.filter(b => b.reasons.includes('table_row_intrapar_split')).length, 1);
    assert.strictEqual(a2a.cellOutOfBounds, 0);
    assert.strictEqual(a2a.cellFrameMismatch, 0);
    assert.strictEqual(a2a.cellSpacerOverlap, 0);
    assert.strictEqual(a2a.invalidFrames, 0);
    assert(a2a.maxFrameAlignDelta <= 1.0, `CR02a maxFrameAlignDelta=${a2a.maxFrameAlignDelta}`);
    for (const c of a2a.perCell) assert.strictEqual(c.overlayFragmentsAttr, 2);

    // CR-02b (CE-B-06): 1x3 com 2 fronteiras compartilhadas (atingir 2 não recusa: 3 áreas úteis, corte intra+interbloco)
    const longWrapped = Array.from({ length: 36 }, (_, i) => `W-${String(i + 1).padStart(2, '0')} fragmentação intraparágrafo`).join(' ');
    const doc1x3TwoBounds = {
      type: 'doc',
      content: [{
        type: 'table',
        content: [{
          type: 'tableRow',
          content: [
            {
              type: 'tableCell',
              content: [
                { type: 'paragraph', content: [{ type: 'text', text: longWrapped, marks: [{ type: 'underline' }] }] },
                { type: 'paragraph' },
                ...Array.from({ length: 44 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `Anchor-P${i + 1} fluxo.` }] })),
              ],
            },
            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Col1 Curta 3 áreas' }] }] },
            {
              type: 'tableCell',
              content: Array.from({ length: 84 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `Aux2-P${i + 1}`, marks: i % 6 === 0 ? [{ type: 'strike' }] : undefined }] })),
            },
          ],
        }],
      }],
    };
    const s2b = await settleDoc(page, doc1x3TwoBounds);
    const a2b = await auditCanonicalGeometry2D(page);
    assert.strictEqual(s2b.diagnostics.length, 0);
    assert.strictEqual(s2b.pages.length, 3);
    assert.strictEqual(s2b.breaks.filter(b => b.reasons.includes('table_row_intrapar_split')).length, 2);
    assert.strictEqual(a2b.cellOutOfBounds, 0);
    assert.strictEqual(a2b.cellFrameMismatch, 0);
    assert.strictEqual(a2b.cellSpacerOverlap, 0);
    assert.strictEqual(a2b.invalidFrames, 0);
    assert(a2b.maxFrameAlignDelta <= 1.0, `CR02b maxFrameAlignDelta=${a2b.maxFrameAlignDelta}`);
    for (const c of a2b.perCell) assert.strictEqual(c.overlayFragmentsAttr, 3);
    results.CR02 = {
      oneBound: { pages: s2a.pages.length, alignDelta: a2a.maxFrameAlignDelta },
      twoBounds: { pages: s2b.pages.length, spacers: a2b.totalSpacers, alignDelta: a2b.maxFrameAlignDelta },
    };

    // CR-03a (CE-B-06): Ultrapassar 2 fronteiras (>3 áreas) recusa, reverte splits internos e preserva conteúdo + pageBreak posterior
    const docOverLimitWithManual = {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [{
            type: 'tableRow',
            content: [
              { type: 'tableCell', content: Array.from({ length: 135 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `Over-L${i + 1}` }] })) },
              { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Paralela curta' }] }] },
            ],
          }],
        },
        { type: 'paragraph', content: [{ type: 'text', text: 'Fluxo após tabela recusada.' }] },
        { type: 'pageBreak' },
        { type: 'paragraph', content: [{ type: 'text', text: 'Parágrafo protegido após quebra manual.' }] },
      ],
    };
    const sOver = await settleDoc(page, docOverLimitWithManual);
    assert.strictEqual(sOver.breaks.filter(b => b.reasons.includes('table_row_intrapar_split')).length, 0, 'Recusa deve reverter todas as quebras internas da linha');
    assert(sOver.diagnostics.some(d => d.code === 'ROWSPAN_GROUP_EXCEEDS_PAGE' && d.message.includes('2 fronteiras internas')));
    assert(sOver.breaks.some(b => b.origin === 'manual' && b.reasons.includes('manual_page_break')), 'Obrigação manual após tabela recusada deve permanecer emitida');
    const frameCountAfterRollback = await page.evaluate(() => document.querySelectorAll('.document-cell-fragment-frame').length);
    assert.strictEqual(frameCountAfterRollback, 0, 'Zero molduras residuais após reversão de escopo');

    // CR-03b (CE-B-07): Preservação canônica de tabela 2×2 (quebra segura entre linhas, SEM fragmentação intralinha)
    const doc2x2Preserved = {
      type: 'doc',
      content: [{
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              { type: 'tableCell', content: Array.from({ length: 24 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `R0-C0-${i + 1}` }] })) },
              { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R0-C1' }] }] },
            ],
          },
          {
            type: 'tableRow',
            content: [
              { type: 'tableCell', content: Array.from({ length: 24 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `R1-C0-${i + 1}` }] })) },
              { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R1-C1' }] }] },
            ],
          },
        ],
      }],
    };
    const s2x2 = await settleDoc(page, doc2x2Preserved);
    const a2x2 = await auditCanonicalGeometry2D(page);
    assert.strictEqual(s2x2.pages.length, 2);
    assert.deepStrictEqual(s2x2.breaks.map(b => b.renderer), ['table-row-spacer']);
    assert.strictEqual(s2x2.breaks.filter(b => b.reasons.includes('table_row_intrapar_split')).length, 0);
    assert.strictEqual(a2x2.cellOutOfBounds, 0);
    // CR-03c: 1x2 assimétrica onde a coluna 0 estoura e a coluna 1 (de fechamento) é curta
    const doc1x2TrailingShort = {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [{
            type: 'tableRow',
            content: [
              { type: 'tableCell', content: Array.from({ length: 48 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `Asym-C0-${i + 1}` }] })) },
              { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Col1 curta final' }] }] },
            ],
          }],
        },
        { type: 'paragraph', content: [{ type: 'text', text: 'Fluxo após tabela 1x2 assimétrica.' }] },
      ],
    };
    const s1x2 = await settleDoc(page, doc1x2TrailingShort);
    const a1x2 = await auditCanonicalGeometry2D(page);
    assert.strictEqual(s1x2.diagnostics.length, 0);
    assert.strictEqual(s1x2.pages.length, 2);
    assert.strictEqual(s1x2.breaks.filter(b => b.reasons.includes('table_row_intrapar_split')).length, 1);
    assert.strictEqual(a1x2.cellOutOfBounds, 0);
    assert.strictEqual(a1x2.cellFrameMismatch, 0);
    assert.strictEqual(a1x2.cellSpacerOverlap, 0);
    results.CR03 = {
      overLimitManualPreserved: true,
      multiRowRenderer: s2x2.breaks.map(b => b.renderer),
      asym1x2ShortClosingPages: s1x2.pages.length,
    };

    // CR-04: Impressão e restauração sobre linha 1×3 fragmentada em 3 áreas
    await settleDoc(page, doc1x3TwoBounds);
    const printAudit = await page.evaluate(async () => {
      const s = window.__canonE2E;
      const sess = await s.preparePrintSession();
      const bodyHasPrint = document.body.classList.contains('print-mode');
      const hiddenOverlaysDuringPrint = document.querySelectorAll('.document-debug-overlay-layer').length;
      await sess.restore();
      await s.whenLayoutStable();
      return { bodyHasPrint, hiddenOverlaysDuringPrint, postRestoreClass: document.body.classList.contains('print-mode') };
    });
    const aPostPrint = await auditCanonicalGeometry2D(page);
    assert.strictEqual(printAudit.bodyHasPrint, true);
    assert.strictEqual(printAudit.postRestoreClass, false);
    assert.strictEqual(aPostPrint.cellOutOfBounds, 0);
    assert.strictEqual(aPostPrint.cellFrameMismatch, 0);
    assert.strictEqual(aPostPrint.cellSpacerOverlap, 0);
    results.CR04 = { printAudit, postPrintSheets: aPostPrint.sheetsCount, postPrintOutOfBounds: aPostPrint.cellOutOfBounds };

    if (consoleErrors.length > 0 || pageErrors.length > 0) {
      throw new Error(`Console/page errors: ${JSON.stringify({ consoleErrors, pageErrors })}`);
    }

    if (process.env.CANON_E2E_OUT) {
      fs.writeFileSync(process.env.CANON_E2E_OUT, JSON.stringify(results, null, 2));
    }
    console.log('CANONICAL_INTRAROW_E2E_PASS', JSON.stringify(results));
  } finally {
    if (browser) await browser.close().catch(() => null);
    if (server) await server.close().catch(() => null);
  }
})();

