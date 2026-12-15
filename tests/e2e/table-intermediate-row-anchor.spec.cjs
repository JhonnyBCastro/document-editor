const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const puppeteer = require('puppeteer');
const { createServer } = require('vite');
const { loadVerifiedSpecimen } = require('./specimen-selector.cjs');
const { compareSemanticPreservation } = require('./semantic-compare.cjs');

async function settleDocWithSemantic(page, doc) {
  return page.evaluate(async (d) => {
    const s = window.__canonE2E;
    s.instance.editor.commands.setContent(d);
    const afterImportDoc = s.instance.editor.getJSON();
    const snap = (await s.whenLayoutStable()) ?? s.getSnapshot();
    const afterStabilizationDoc = s.instance.editor.getJSON();
    return { snap, afterImportDoc, afterStabilizationDoc };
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
      return {
        singleSheet: hits.length === 1,
        sheetIdx: hits.length === 1 ? hits[0] : bestSheet,
        worstDelta: Number(bestDelta.toFixed(2)),
      };
    };

    const insideBox = (a, b, tol) =>
      a.top >= b.top - tol && a.bottom <= b.bottom + tol && a.left >= b.left - tol && a.right <= b.right + tol;
    const overlapsVertically = (a, b) => a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;

    let externalClientRects = 0;
    let externalOutOfBounds = 0;
    const externalSheetIndices = new Set();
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
              const es = evalSheets(lr, TOL_CONTENT);
              externalSheetIndices.add(es.sheetIdx);
              if (!es.singleSheet) externalOutOfBounds++;
            }
          }
        }
      }
    }

    const rowSheetSummary = Array.from(document.querySelectorAll('.ProseMirror tr')).map((tr, rIdx) => {
      const sheetSet = new Set();
      let oob = 0;
      const walker = document.createTreeWalker(tr, NodeFilter.SHOW_TEXT, {
        acceptNode: n => (n.parentElement?.closest('.page-break-widget, .document-cell-fragment-overlay') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
      });
      let tn;
      while ((tn = walker.nextNode())) {
        if (!tn.textContent?.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(tn);
        for (const lr of Array.from(range.getClientRects())) {
          if (lr.width <= 0.1 || lr.height <= 0.1) continue;
          const es = evalSheets(lr, TOL_CONTENT);
          sheetSet.add(es.sheetIdx);
          if (!es.singleSheet) oob++;
        }
      }
      return { rIdx, sheets: Array.from(sheetSet).sort(), oob };
    });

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

    return {
      sheetsCount: sheets.length,
      totalSpacers: allSpacers.length,
      externalClientRects,
      externalOutOfBounds,
      externalSheetIndices: Array.from(externalSheetIndices).sort(),
      cellClientRects,
      cellOutOfBounds,
      cellFrameMismatch,
      cellSpacerOverlap,
      invalidFrames,
      rowSheetSummary,
      perCell,
    };
  });
}

(async () => {
  const repoRoot = path.resolve(__dirname, '../..');
  const specimenSelection = loadVerifiedSpecimen();
  const specimenDoc = specimenSelection.doc;
  console.log('SPECIMEN_SELECTED', JSON.stringify({
    selectedPath: specimenSelection.selectedPath,
    sha256: specimenSelection.sha256,
    byteLength: specimenSelection.byteLength,
  }));

  const outDir = process.env.POS379_OUT_DIR ? path.resolve(process.env.POS379_OUT_DIR) : null;
  if (outDir) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'specimen-input.json'), JSON.stringify(specimenDoc, null, 2));
  }

  const server = await createServer({ root: repoRoot, server: { port: 0, host: '127.0.0.1' }, logLevel: 'silent' });
  await server.listen();
  const port = server.httpServer.address().port;
  const baseUrl = `http://127.0.0.1:${port}/tests/e2e/canonical-intrarow-evolution.html`;

  let browser;
  const results = {
    specimen: {
      selectedPath: specimenSelection.selectedPath,
      sha256: specimenSelection.sha256,
      byteLength: specimenSelection.byteLength,
    },
  };
  try {
    browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox', '--disable-setuid-sandbox'] });
    results.browserVersion = await browser.version();
    const consoleErrors = [];
    const pageErrors = [];

    // Case 1a & 1b: Exact pos=379 reproducer profiles on verified custodied specimen
    for (const profile of [
      {
        name: 'specimen_arial_14',
        css: '.ProseMirror { font-family: Arial, Helvetica, sans-serif; font-size: 14px; line-height: 1.5; } .ProseMirror td, .ProseMirror th { padding: 6px 8px; font-size: 14px; line-height: 1.45; }',
      },
      {
        name: 'specimen_p01_row1_349',
        css: '.ProseMirror { font-family: Arial, Helvetica, sans-serif; font-size: 14px; line-height: 1.5; } .ProseMirror td, .ProseMirror th { padding: 6px 10px; font-size: 14px; line-height: 1.5; }',
      },
    ]) {
      const page = await browser.newPage();
      await page.setViewport({ width: 1280, height: 1400 });
      page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`${profile.name}:${m.text()}`); });
      page.on('pageerror', (e) => pageErrors.push(`${profile.name}:${String(e)}`));
      await page.goto(baseUrl, { waitUntil: 'networkidle0' });
      await page.addStyleTag({ content: profile.css });

      const { snap, afterImportDoc, afterStabilizationDoc } = await settleDocWithSemantic(page, specimenDoc);
      const semantic = compareSemanticPreservation({ inputDoc: specimenDoc, afterImportDoc, afterStabilizationDoc });
      const audit = await auditCanonicalGeometry2D(page);

      if (outDir && profile.name === 'specimen_p01_row1_349') {
        fs.writeFileSync(path.join(outDir, `${profile.name}-after-import.json`), JSON.stringify(afterImportDoc, null, 2));
        fs.writeFileSync(path.join(outDir, `${profile.name}-after-stabilization.json`), JSON.stringify(afterStabilizationDoc, null, 2));
        fs.writeFileSync(path.join(outDir, `${profile.name}-semantic.json`), JSON.stringify(semantic, null, 2));
      }

      assert.strictEqual(snap.diagnostics.length, 0, `${profile.name}: unexpected diagnostics ${JSON.stringify(snap.diagnostics)}`);
      assert.strictEqual(snap.pages.length, 2, `${profile.name}: expected 2 pages`);
      assert.strictEqual(snap.breaks.length, 1, `${profile.name}: expected 1 break`);
      assert.strictEqual(snap.breaks[0].pos, 203, `${profile.name}: expected break at row 1 boundary pos=203`);
      assert.strictEqual(snap.breaks[0].renderer, 'table-row-spacer');
      assert(snap.breaks[0].reasons.includes('natural_table_row'));
      assert.strictEqual(audit.cellOutOfBounds, 0, `${profile.name}: cellOutOfBounds must be 0`);
      assert.strictEqual(audit.cellFrameMismatch, 0, `${profile.name}: cellFrameMismatch must be 0`);
      assert.strictEqual(audit.cellSpacerOverlap, 0, `${profile.name}: cellSpacerOverlap must be 0`);
      assert.deepStrictEqual(audit.rowSheetSummary.map(r => r.sheets), [[0], [1], [1]], `${profile.name}: expected R0 on sheet 0 and R1,R2 on sheet 1`);

      results[profile.name] = {
        docKind: 'verified_specimen',
        specimenSha256: specimenSelection.sha256,
        pages: snap.pages.length,
        breakPos: snap.breaks[0].pos,
        disp: snap.breaks[0].effectiveDisplacement,
        cellOutOfBounds: audit.cellOutOfBounds,
        rowSheets: audit.rowSheetSummary.map(r => r.sheets),
        semantic,
      };
      await page.close();
    }

    // Case 2: Verified specimen with trailing post-table paragraphs
    {
      const page = await browser.newPage();
      await page.setViewport({ width: 1280, height: 1400 });
      page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`trailing:${m.text()}`); });
      page.on('pageerror', (e) => pageErrors.push(`trailing:${String(e)}`));
      await page.goto(baseUrl, { waitUntil: 'networkidle0' });
      await page.addStyleTag({ content: '.ProseMirror { font-family: Arial, Helvetica, sans-serif; font-size: 14px; line-height: 1.5; } .ProseMirror td, .ProseMirror th { padding: 6px 10px; font-size: 14px; line-height: 1.5; }' });

      const docWithPost = {
        type: 'doc',
        content: [
          ...specimenDoc.content,
          { type: 'paragraph', content: [{ type: 'text', text: 'Parágrafo posterior 1 após tabela 3x3 assimétrica.' }] },
          { type: 'paragraph', content: [{ type: 'text', text: 'Parágrafo posterior 2 contido na folha 2.' }] },
        ],
      };
      const { snap, afterImportDoc, afterStabilizationDoc } = await settleDocWithSemantic(page, docWithPost);
      const semantic = compareSemanticPreservation({ inputDoc: docWithPost, afterImportDoc, afterStabilizationDoc });
      const audit = await auditCanonicalGeometry2D(page);
      if (outDir) {
        fs.writeFileSync(path.join(outDir, 'specimen_with_post_table-input.json'), JSON.stringify(docWithPost, null, 2));
        fs.writeFileSync(path.join(outDir, 'specimen_with_post_table-after-import.json'), JSON.stringify(afterImportDoc, null, 2));
        fs.writeFileSync(path.join(outDir, 'specimen_with_post_table-after-stabilization.json'), JSON.stringify(afterStabilizationDoc, null, 2));
        fs.writeFileSync(path.join(outDir, 'specimen_with_post_table-semantic.json'), JSON.stringify(semantic, null, 2));
      }
      assert.strictEqual(snap.diagnostics.length, 0);
      assert.strictEqual(snap.pages.length, 2);
      assert.strictEqual(snap.breaks[0].pos, 203);
      assert.strictEqual(audit.cellOutOfBounds, 0);
      assert.strictEqual(audit.externalOutOfBounds, 0);
      assert.deepStrictEqual(audit.externalSheetIndices, [1]);
      results.specimen_with_post_table = {
        docKind: 'verified_specimen_with_trailing_paragraphs',
        specimenSha256: specimenSelection.sha256,
        pages: snap.pages.length,
        breakPos: snap.breaks[0].pos,
        externalSheetIndices: audit.externalSheetIndices,
        externalOutOfBounds: audit.externalOutOfBounds,
        cellOutOfBounds: audit.cellOutOfBounds,
        semantic,
      };
      await page.close();
    }

    // Case 3: Asymmetric 3x3 with intermediate row R1 > usableHeight (short c2, breakable tall c0/c1)
    {
      const page = await browser.newPage();
      await page.setViewport({ width: 1280, height: 1400 });
      page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`tall_r1:${m.text()}`); });
      page.on('pageerror', (e) => pageErrors.push(`tall_r1:${String(e)}`));
      await page.goto(baseUrl, { waitUntil: 'networkidle0' });
      await page.addStyleTag({ content: '.ProseMirror { font-family: Arial, Helvetica, sans-serif; font-size: 14px; line-height: 1.5; } .ProseMirror td, .ProseMirror th { padding: 6px 10px; font-size: 14px; line-height: 1.5; }' });

      const makeLines = (p, n) => Array.from({ length: n }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `${p}-${i + 1}` }] }));
      const docTallR1 = {
        type: 'doc',
        content: [
          {
            type: 'table',
            content: [
              { type: 'tableRow', content: [{ type: 'tableCell', content: makeLines('R0C0', 22) }, { type: 'tableCell', content: makeLines('R0C1', 8) }, { type: 'tableCell', content: makeLines('R0C2', 4) }] },
              { type: 'tableRow', content: [{ type: 'tableCell', content: makeLines('R1C0', 75) }, { type: 'tableCell', content: makeLines('R1C1', 72) }, { type: 'tableCell', content: makeLines('R1C2', 2) }] },
              { type: 'tableRow', content: [{ type: 'tableCell', content: makeLines('R2C0', 4) }, { type: 'tableCell', content: makeLines('R2C1', 4) }, { type: 'tableCell', content: makeLines('R2C2', 2) }] },
            ],
          },
          { type: 'paragraph', content: [{ type: 'text', text: 'Continuação pós-tabela após R1 alta coordenada.' }] },
        ],
      };
      const { snap } = await settleDocWithSemantic(page, docTallR1);
      const audit = await auditCanonicalGeometry2D(page);
      assert.strictEqual(snap.diagnostics.some(d => d.code === 'TABLE_CELL_RESOLUTION_FAILED'), false);
      assert.strictEqual(audit.cellOutOfBounds, 0);
      assert.strictEqual(audit.externalOutOfBounds, 0);
      assert.strictEqual(audit.cellFrameMismatch, 0);
      assert.strictEqual(audit.cellSpacerOverlap, 0);
      assert(snap.pages.length >= 3, `Expected >= 3 pages for tall R1, got ${snap.pages.length}`);
      results.synthetic_tall_intermediate_row_coordinated = {
        docKind: 'synthetic',
        syntheticId: 'SYNTH-TALL-R1-COORDINATED-001',
        pages: snap.pages.length,
        reasons: snap.breaks.map(b => b.reasons),
        cellOutOfBounds: audit.cellOutOfBounds,
        externalOutOfBounds: audit.externalOutOfBounds,
      };
      await page.close();
    }

    // Case 4: Synthetic asymmetric 3x3 with monolithic unbreakable intermediate row R1 > local ceiling
    {
      const page = await browser.newPage();
      await page.setViewport({ width: 1280, height: 1400 });
      page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`refusal:${m.text()}`); });
      page.on('pageerror', (e) => pageErrors.push(`refusal:${String(e)}`));
      await page.goto(baseUrl, { waitUntil: 'networkidle0' });
      await page.addStyleTag({ content: '.ProseMirror { font-family: Arial, Helvetica, sans-serif; font-size: 14px; line-height: 1.5; } .ProseMirror td, .ProseMirror th { padding: 6px 10px; font-size: 14px; line-height: 1.5; }' });

      const monoText = Array.from({ length: 240 }, (_, i) => `palavra_${i}_monolitica`).join(' ');
      const docMonolithicR1 = {
        type: 'doc',
        content: [
          {
            type: 'table',
            content: [
              { type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R0C0 curto' }] }] }, { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R0C1' }] }] }, { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R0C2' }] }] }] },
              { type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: monoText }] }] }, { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R1C1' }] }] }, { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R1C2 curta' }] }] }] },
              { type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R2C0' }] }] }, { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R2C1' }] }] }, { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R2C2' }] }] }] },
            ],
          },
          { type: 'paragraph', content: [{ type: 'text', text: 'Fluxo posterior mantido após recusa legítima.' }] },
        ],
      };
      const { snap } = await settleDocWithSemantic(page, docMonolithicR1);
      const audit = await auditCanonicalGeometry2D(page);
      assert.strictEqual(snap.diagnostics.some(d => d.code === 'TABLE_CELL_RESOLUTION_FAILED'), false, 'Refusal path must not fail with TABLE_CELL_RESOLUTION_FAILED');
      assert(snap.diagnostics.some(d => d.code === 'TABLE_INTRAROW_UNSUPPORTED' || d.code === 'ROWSPAN_GROUP_EXCEEDS_PAGE' || d.code === 'TABLE_CELL_UNBREAKABLE_BLOCK' || d.code === 'LAYOUT_DEGENERATE_COORDS'), `Expected refusal diagnostic, got ${JSON.stringify(snap.diagnostics)}`);
      assert.strictEqual(audit.externalOutOfBounds, 0, 'Post-table paragraph must remain physically contained after refusal');
      results.synthetic_unbreakable_r1_refusal_preserved = {
        docKind: 'synthetic',
        syntheticId: 'SYNTH-MONOLITHIC-R1-REFUSAL-001',
        diagnosticCodes: snap.diagnostics.map(d => d.code),
        externalOutOfBounds: audit.externalOutOfBounds,
        breaks: snap.breaks.map(b => ({ pos: b.pos, renderer: b.renderer, reasons: b.reasons })),
      };
      await page.close();
    }

    if (consoleErrors.length > 0 || pageErrors.length > 0) {
      throw new Error(`Console/page errors: ${JSON.stringify({ consoleErrors, pageErrors })}`);
    }
    if (outDir) {
      fs.writeFileSync(path.join(outDir, 'e2e-results.json'), JSON.stringify(results, null, 2));
    }
    console.log('TABLE_INTERMEDIATE_ROW_ANCHOR_E2E_PASS', JSON.stringify(results));
  } finally {
    if (browser) await browser.close().catch(() => null);
    if (server) await server.close().catch(() => null);
  }
})();
