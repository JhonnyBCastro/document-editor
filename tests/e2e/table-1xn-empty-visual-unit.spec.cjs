const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const puppeteer = require('puppeteer');
const { createServer } = require('vite');

async function settleWithAudit(page, label, doc) {
  return page.evaluate(async ({ label, d }) => {
    const TOL_CONTENT = 0.5;
    const TOL_BORDER = 1.0;
    const s = window.__canonE2E;
    s.instance.editor.commands.setContent(d);
    const snap = (await s.whenLayoutStable()) ?? s.getSnapshot();
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

    const view = s.instance.editor.view;
    const ctrl = s.instance.editor.storage.pagination.controller;
    const rowEval = ctrl.getLastRowEvaluationState();
    const actualJson = s.instance.editor.getJSON();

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

    let externalClientRects = 0, externalOutOfBounds = 0;
    const externalParagraphs = [];
    const pm = document.querySelector('.ProseMirror');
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
              const es = evalSheets(lr, TOL_CONTENT);
              if (!es.singleSheet) externalOutOfBounds++;
              externalParagraphs.push({
                text: tn.textContent.slice(0, 36),
                sheetIdx: es.sheetIdx,
                top: Number(lr.top.toFixed(2)),
                bottom: Number(lr.bottom.toFixed(2)),
              });
            }
          }
        }
      }
    }

    let cellClientRects = 0, cellOutOfBounds = 0, cellFrameMismatch = 0, cellSpacerOverlap = 0, invalidFrames = 0;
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
      const tdSpacers = Array.from(td.querySelectorAll('.page-break-widget')).map(sp => {
        const r = sp.getBoundingClientRect();
        return {
          top: Number(r.top.toFixed(2)),
          bottom: Number(r.bottom.toFixed(2)),
          height: Number(r.height.toFixed(2)),
          reasons: sp.getAttribute('data-reasons'),
          dispAttr: sp.getAttribute('data-displacement'),
        };
      });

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
            if (frames.filter(fr => insideBox(lr, fr.rect, TOL_BORDER) && fr.sheetIdx === es.sheetIdx).length !== 1) cellFrameMismatch++;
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
        tdSpacers,
      };
    });

    let maxFrameAlignDelta = 0;
    if (perCell.length >= 2 && perCell[0].frames.length > 0 && perCell.every(c => c.frames.length === perCell[0].frames.length)) {
      for (let fi = 0; fi < perCell[0].frames.length; fi++) {
        const tops = perCell.map(c => c.frames[fi].rect.top);
        const bots = perCell.map(c => c.frames[fi].rect.bottom);
        maxFrameAlignDelta = Math.max(maxFrameAlignDelta, Math.max(...tops) - Math.min(...tops), Math.max(...bots) - Math.min(...bots));
      }
    }

    const brs = [];
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === 'hardBreak') {
        const dom = view.nodeDOM(pos);
        let rect = null;
        if (dom) {
          const rng = document.createRange();
          rng.selectNode(dom);
          const rc = rng.getClientRects()[0];
          if (rc) {
            const es = evalSheets(rc, TOL_CONTENT);
            rect = { top: Number(rc.top.toFixed(2)), bottom: Number(rc.bottom.toFixed(2)), left: Number(rc.left.toFixed(2)), right: Number(rc.right.toFixed(2)), w: Number(rc.width.toFixed(2)), h: Number(rc.height.toFixed(2)), sheetIdx: es.sheetIdx, singleSheet: es.singleSheet };
          }
        }
        brs.push({ pos, rect });
      }
    });

    // Measure first non-empty text span inside first td starting with 'S-01'
    let suffixFirstLine = null;
    if (tds[0]) {
      const w = document.createTreeWalker(tds[0], NodeFilter.SHOW_TEXT, {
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
            const es = evalSheets(rc, TOL_CONTENT);
            suffixFirstLine = { top: Number(rc.top.toFixed(2)), bottom: Number(rc.bottom.toFixed(2)), sheetIdx: es.sheetIdx, singleSheet: es.singleSheet };
          }
          break;
        }
      }
    }

    const expectedDoc = s.instance.editor.schema.nodeFromJSON(d);
    const importedJson = expectedDoc.toJSON();

    return {
      label,
      docJsonEqual: s.instance.editor.state.doc.eq(expectedDoc) &&
        JSON.stringify(importedJson) === JSON.stringify(actualJson),
      pages: snap.pages.length,
      breaks: snap.breaks,
      diagnostics: snap.diagnostics,
      rowEval,
      sheets,
      brs,
      suffixFirstLine,
      externalParagraphs,
      audit2D: {
        externalClientRects, externalOutOfBounds,
        cellClientRects, cellOutOfBounds, cellFrameMismatch, cellSpacerOverlap, invalidFrames,
        maxFrameAlignDelta: Number(maxFrameAlignDelta.toFixed(2)),
        perCell,
      },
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
    page.on('console', m => { if (m.type() === 'error' && !m.text().includes('404')) console.error('E2E_CONSOLE_ERR:', m.text()); });
    page.on('pageerror', e => console.error('E2E_PAGE_ERR:', e.message));
    page.setDefaultTimeout(30000);
    await page.setViewport({ width: 1440, height: 1400 });
    await page.goto(`http://127.0.0.1:${port}/tests/e2e/canonical-intrarow-evolution.html`, { waitUntil: 'load' });
    await page.waitForFunction(() => Boolean(window.__canonE2E?.getSnapshot()), { timeout: 15000 });

    const makePrefix = (n) => Array.from({ length: n }, (_, i) => `P-${String(i + 1).padStart(2, '0')} fragmentação textual`).join(' ');
    const makeSuffix = (n) => Array.from({ length: n }, (_, i) => `S-${String(i + 1).padStart(2, '0')} continuação`).join(' ');

    // 1. Referência textual pura (sem hardBreak)
    const textRef = await settleWithAudit(page, 'TEXT_REF', {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [{
            type: 'tableRow',
            content: [
              { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: `${makePrefix(61)} ${makeSuffix(15)}` }] }] },
              { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Coluna paralela curta.' }] }] },
            ],
          }],
        },
        { type: 'paragraph', content: [{ type: 'text', text: 'Parágrafo posterior após tabela.' }] },
      ],
    });
    assert.strictEqual(textRef.docJsonEqual, true);
    assert.strictEqual(textRef.diagnostics.length, 0);
    assert.strictEqual(textRef.pages, 2);
    assert.strictEqual(textRef.audit2D.cellOutOfBounds, 0);
    assert.strictEqual(textRef.audit2D.externalOutOfBounds, 0);
    assert.strictEqual(textRef.audit2D.cellFrameMismatch, 0);
    assert.strictEqual(textRef.audit2D.cellSpacerOverlap, 0);

    // 2. Contraste com 1 hardBreak (S-01 abre a folha 2)
    const singleHb = await settleWithAudit(page, 'SINGLE_HB', {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [{
            type: 'tableRow',
            content: [
              {
                type: 'tableCell',
                content: [{
                  type: 'paragraph',
                  content: [{ type: 'text', text: makePrefix(61) }, { type: 'hardBreak' }, { type: 'text', text: makeSuffix(15) }],
                }],
              },
              { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Coluna paralela curta.' }] }] },
            ],
          }],
        },
        { type: 'paragraph', content: [{ type: 'text', text: 'Parágrafo posterior após tabela.' }] },
      ],
    });
    assert.strictEqual(singleHb.docJsonEqual, true);
    assert.strictEqual(singleHb.diagnostics.length, 0);
    assert.strictEqual(singleHb.pages, 2);
    assert.strictEqual(singleHb.audit2D.cellOutOfBounds, 0);
    assert.strictEqual(singleHb.audit2D.externalOutOfBounds, 0);

    // 3. Contraste com 2 hardBreaks consecutivos (linha visual vazia <br#2> abre folha 2 e empurra S-01 em +23.25px)
    const doubleHb = await settleWithAudit(page, 'DOUBLE_HB', {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [{
            type: 'tableRow',
            content: [
              {
                type: 'tableCell',
                content: [{
                  type: 'paragraph',
                  content: [
                    { type: 'text', text: makePrefix(61) },
                    { type: 'hardBreak' },
                    { type: 'hardBreak' },
                    { type: 'text', text: makeSuffix(15) },
                  ],
                }],
              },
              { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Coluna paralela curta.' }] }] },
            ],
          }],
        },
        { type: 'paragraph', content: [{ type: 'text', text: 'Parágrafo posterior após tabela.' }] },
      ],
    });
    assert.strictEqual(doubleHb.docJsonEqual, true);
    assert.strictEqual(doubleHb.diagnostics.length, 0);
    assert.strictEqual(doubleHb.pages, 2);
    assert.strictEqual(doubleHb.breaks.length, 1);
    assert.strictEqual(doubleHb.breaks[0].pos, doubleHb.brs[1].pos);
    assert.strictEqual(doubleHb.brs[0].rect.sheetIdx, 0);
    assert.strictEqual(doubleHb.brs[1].rect.sheetIdx, 1);
    assert.strictEqual(doubleHb.brs[1].rect.singleSheet, true);
    assert.strictEqual(doubleHb.brs[1].rect.w, 0);
    assert(doubleHb.brs[1].rect.h > 0);
    assert.strictEqual(doubleHb.suffixFirstLine.sheetIdx, 1);
    const lineHeightDelta = Number((doubleHb.suffixFirstLine.top - singleHb.suffixFirstLine.top).toFixed(2));
    assert(lineHeightDelta >= 20 && lineHeightDelta <= 26, `Esperado deslocamento ~23.25px da unidade vazia, obtido ${lineHeightDelta}`);
    assert.strictEqual(doubleHb.audit2D.cellOutOfBounds, 0);
    assert.strictEqual(doubleHb.audit2D.externalOutOfBounds, 0);
    assert.strictEqual(doubleHb.audit2D.cellFrameMismatch, 0);
    assert.strictEqual(doubleHb.audit2D.cellSpacerOverlap, 0);
    assert.strictEqual(doubleHb.audit2D.invalidFrames, 0);
    assert(doubleHb.audit2D.maxFrameAlignDelta <= 1.0);
    for (const c of doubleHb.audit2D.perCell) assert.strictEqual(c.overlayFragmentsAttr, 2);

    // 4. Precedente CR-02b (1x3 com 2 fronteiras compartilhadas / 3 áreas úteis + conteúdo posterior): fronteira 0 na linha vazia <br#2>
    const cr02bDoubleHb = await settleWithAudit(page, 'DOUBLE_HB_1X3_2BOUNDS', {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [{
            type: 'tableRow',
            content: [
              {
                type: 'tableCell',
                content: [
                  {
                    type: 'paragraph',
                    content: [
                      { type: 'text', text: makePrefix(37), marks: [{ type: 'underline' }] },
                      { type: 'hardBreak' },
                      { type: 'hardBreak' },
                      { type: 'text', text: makeSuffix(10) },
                    ],
                  },
                  ...Array.from({ length: 30 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `Anchor-P${i + 1} fluxo.` }] })),
                ],
              },
              { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Col1 Curta 3 áreas.' }] }] },
              {
                type: 'tableCell',
                content: Array.from({ length: 76 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `Aux2-P${i + 1}`, marks: i % 6 === 0 ? [{ type: 'strike' }] : undefined }] })),
              },
            ],
          }],
        },
        { type: 'paragraph', content: [{ type: 'text', text: 'Parágrafo posterior após 1x3 com 2 fronteiras.' }] },
      ],
    });
    assert.strictEqual(cr02bDoubleHb.docJsonEqual, true);
    assert.strictEqual(cr02bDoubleHb.diagnostics.length, 0);
    assert.strictEqual(cr02bDoubleHb.pages, 3);
    assert.strictEqual(cr02bDoubleHb.breaks.length, 2);
    assert.strictEqual(cr02bDoubleHb.breaks[0].pos, cr02bDoubleHb.brs[1].pos);
    assert.strictEqual(cr02bDoubleHb.brs[0].rect.sheetIdx, 0);
    assert.strictEqual(cr02bDoubleHb.brs[1].rect.sheetIdx, 1);
    assert.strictEqual(cr02bDoubleHb.audit2D.cellOutOfBounds, 0);
    assert.strictEqual(cr02bDoubleHb.audit2D.externalOutOfBounds, 0);
    assert.strictEqual(cr02bDoubleHb.audit2D.cellFrameMismatch, 0);
    assert.strictEqual(cr02bDoubleHb.audit2D.cellSpacerOverlap, 0);
    assert(cr02bDoubleHb.audit2D.maxFrameAlignDelta <= 1.0);
    for (const c of cr02bDoubleHb.audit2D.perCell) assert.strictEqual(c.overlayFragmentsAttr, 3);

    // 5. Transporte integral 1xN preservado com 2 hardBreaks consecutivos
    const integralHb = await settleWithAudit(page, 'INTEGRAL_HB', {
      type: 'doc',
      content: [
        ...Array.from({ length: 18 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `IntPre-${i + 1}` }] })),
        {
          type: 'table',
          content: [{
            type: 'tableRow',
            content: [
              {
                type: 'tableCell',
                content: [
                  { type: 'paragraph', content: [{ type: 'text', text: 'Linha A' }, { type: 'hardBreak' }, { type: 'hardBreak' }, { type: 'text', text: 'Linha B' }] },
                  ...Array.from({ length: 8 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `Extra-${i + 1}` }] })),
                ],
              },
              { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Curta B' }] }] },
            ],
          }],
        },
        { type: 'paragraph', content: [{ type: 'text', text: 'Após transporte integral.' }] },
      ],
    });
    assert.strictEqual(integralHb.docJsonEqual, true);
    assert.strictEqual(integralHb.diagnostics.length, 0);
    assert.strictEqual(integralHb.pages, 2);
    assert.deepStrictEqual(integralHb.breaks.map(b => b.reasons), [['table_integral_transport']]);
    assert.strictEqual(integralHb.brs[0].rect.sheetIdx, 1);
    assert.strictEqual(integralHb.brs[1].rect.sheetIdx, 1);
    assert.strictEqual(integralHb.audit2D.cellOutOfBounds, 0);
    assert.strictEqual(integralHb.audit2D.externalOutOfBounds, 0);

    console.log('TABLE_1XN_EMPTY_VISUAL_UNIT_E2E_PASS', JSON.stringify({
      browserVersion: await browser.version(),
      lineHeightDelta,
      textRef: { pages: textRef.pages, breakPos: textRef.breaks[0].pos, extTop: textRef.externalParagraphs[0].top },
      singleHb: { pages: singleHb.pages, breakPos: singleHb.breaks[0].pos, suffixTop: singleHb.suffixFirstLine.top, extTop: singleHb.externalParagraphs[0].top },
      doubleHb: { pages: doubleHb.pages, breakPos: doubleHb.breaks[0].pos, br2Pos: doubleHb.brs[1].pos, br2Rect: doubleHb.brs[1].rect, suffixTop: doubleHb.suffixFirstLine.top, extTop: doubleHb.externalParagraphs[0].top, alignDelta: doubleHb.audit2D.maxFrameAlignDelta },
      cr02bDoubleHb: { pages: cr02bDoubleHb.pages, breaks: cr02bDoubleHb.breaks.map(b => b.pos), spacersPerCell: cr02bDoubleHb.audit2D.perCell.map(c => c.tdSpacers.length), framesPerCell: cr02bDoubleHb.audit2D.perCell.map(c => c.frames.length), alignDelta: cr02bDoubleHb.audit2D.maxFrameAlignDelta },
      integralHb: { pages: integralHb.pages, reasons: integralHb.breaks.map(b => b.reasons) },
    }));
  } finally {
    await browser?.close();
    await server?.close();
  }
})();

