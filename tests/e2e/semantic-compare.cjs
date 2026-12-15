const assert = require('node:assert');

const SCHEMA_DEFAULT_ATTRS = {
  tableCell: { colspan: 1, rowspan: 1, colwidth: null, align: null },
  tableHeader: { colspan: 1, rowspan: 1, colwidth: null, align: null },
};

function normalizeNode(node, pathStr, normalizations) {
  if (!node || typeof node !== 'object') return node;
  const out = { type: node.type };

  if (node.text !== undefined) {
    out.text = node.text;
  }

  if (node.attrs && typeof node.attrs === 'object') {
    const defaults = SCHEMA_DEFAULT_ATTRS[node.type] || {};
    const cleanAttrs = {};
    for (const k of Object.keys(node.attrs).sort()) {
      const v = node.attrs[k];
      if (k in defaults && JSON.stringify(v) === JSON.stringify(defaults[k])) {
        normalizations.push({ path: `${pathStr}.attrs.${k}`, kind: 'default_attr_omitted', value: v });
        continue;
      }
      cleanAttrs[k] = v;
    }
    if (Object.keys(cleanAttrs).length > 0) {
      out.attrs = cleanAttrs;
    }
  }

  if (Array.isArray(node.marks) && node.marks.length > 0) {
    out.marks = node.marks.map(m => ({
      type: m.type,
      ...(m.attrs ? { attrs: Object.fromEntries(Object.keys(m.attrs).sort().map(k => [k, m.attrs[k]])) } : {}),
    }));
  } else if (Array.isArray(node.marks) && node.marks.length === 0) {
    normalizations.push({ path: `${pathStr}.marks`, kind: 'empty_marks_omitted', value: [] });
  }

  if (Array.isArray(node.content) && node.content.length > 0) {
    out.content = node.content.map((child, idx) => normalizeNode(child, `${pathStr}.content[${idx}]`, normalizations));
  } else if (Array.isArray(node.content) && node.content.length === 0) {
    normalizations.push({ path: `${pathStr}.content`, kind: 'empty_content_omitted', value: [] });
  }

  return out;
}

function collectTextSummary(node, acc = []) {
  if (!node || typeof node !== 'object') return acc;
  if (typeof node.text === 'string') acc.push(node.text);
  if (Array.isArray(node.content)) {
    for (const c of node.content) collectTextSummary(c, acc);
  }
  return acc;
}

function compareSemanticPreservation({ inputDoc, afterImportDoc, afterStabilizationDoc }) {
  assert.deepStrictEqual(
    afterStabilizationDoc,
    afterImportDoc,
    'Documento estabilizado divergiu do JSON imediatamente após importação'
  );

  const rawExactEqual = JSON.stringify(inputDoc) === JSON.stringify(afterStabilizationDoc);
  const inputNormalizations = [];
  const stabNormalizations = [];
  const normInput = normalizeNode(inputDoc, '$', inputNormalizations);
  const normStab = normalizeNode(afterStabilizationDoc, '$', stabNormalizations);

  assert.deepStrictEqual(
    normStab,
    normInput,
    'Representação normalizada após estabilização divergiu estruturalmente/semanticamente da entrada'
  );

  const inputTexts = collectTextSummary(inputDoc);
  const stabTexts = collectTextSummary(afterStabilizationDoc);
  assert.deepStrictEqual(stabTexts, inputTexts, 'Sequência integral de textos divergiu após estabilização');

  return {
    rawExactEqual,
    stabilizationMatchesImportExact: true,
    normalizedSemanticEqual: true,
    textLeafCount: stabTexts.length,
    schemaDefaultRulesApplied: SCHEMA_DEFAULT_ATTRS,
    inputNormalizationsCount: inputNormalizations.length,
    stabNormalizationsCount: stabNormalizations.length,
    inputNormalizationsSample: inputNormalizations.slice(0, 8),
    stabNormalizationsSample: stabNormalizations.slice(0, 8),
  };
}

module.exports = {
  SCHEMA_DEFAULT_ATTRS,
  normalizeNode,
  compareSemanticPreservation,
};
