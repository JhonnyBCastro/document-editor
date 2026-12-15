const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const EXPECTED_SPECIMEN_SHA256 = 'a09de7ef83cfe5741a15e0f891885c78f494da6c95fa38a2a2706c50766d8957';

class SpecimenSelectionError extends Error {
  constructor(code, details, message) {
    super(message);
    this.name = 'SpecimenSelectionError';
    this.code = code;
    this.details = details;
  }
}

function getDefaultSpecimenPath() {
  return path.resolve(__dirname, '../../../fixtures/documento-1797269337692.json');
}

function loadVerifiedSpecimen(options = {}) {
  const explicitPath = options.specimenPath ?? process.env.POS379_SPECIMEN_PATH ?? getDefaultSpecimenPath();
  const selectedPath = path.resolve(String(explicitPath));
  const expectedSha256 = options.expectedSha256 ?? EXPECTED_SPECIMEN_SHA256;

  let stat;
  try {
    stat = fs.statSync(selectedPath);
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
      throw new SpecimenSelectionError(
        'SPECIMEN_MISSING',
        { selectedPath, expectedSha256, fsCode: err.code },
        `SPECIMEN_MISSING: arquivo de exemplar ausente em ${selectedPath} (esperado SHA-256 ${expectedSha256})`
      );
    }
    throw new SpecimenSelectionError(
      'SPECIMEN_UNREADABLE',
      { selectedPath, expectedSha256, fsCode: err?.code ?? 'UNKNOWN' },
      `SPECIMEN_UNREADABLE: falha ao inspecionar ${selectedPath}: ${err?.message ?? err}`
    );
  }

  if (!stat.isFile()) {
    throw new SpecimenSelectionError(
      'SPECIMEN_UNREADABLE',
      { selectedPath, expectedSha256, isFile: false },
      `SPECIMEN_UNREADABLE: caminho selecionado não é arquivo regular: ${selectedPath}`
    );
  }

  let rawBytes;
  try {
    rawBytes = fs.readFileSync(selectedPath);
  } catch (err) {
    throw new SpecimenSelectionError(
      'SPECIMEN_UNREADABLE',
      { selectedPath, expectedSha256, fsCode: err?.code ?? 'UNKNOWN' },
      `SPECIMEN_UNREADABLE: falha ao ler bytes de ${selectedPath}: ${err?.message ?? err}`
    );
  }

  const actualSha256 = crypto.createHash('sha256').update(rawBytes).digest('hex');
  if (actualSha256 !== expectedSha256) {
    throw new SpecimenSelectionError(
      'SPECIMEN_HASH_MISMATCH',
      { selectedPath, expectedSha256, actualSha256, byteLength: rawBytes.length },
      `SPECIMEN_HASH_MISMATCH: SHA-256 divergente em ${selectedPath} (esperado ${expectedSha256}, obtido ${actualSha256})`
    );
  }

  let doc;
  try {
    doc = JSON.parse(rawBytes.toString('utf8'));
  } catch (err) {
    throw new SpecimenSelectionError(
      'SPECIMEN_INVALID_JSON',
      { selectedPath, expectedSha256, actualSha256 },
      `SPECIMEN_INVALID_JSON: JSON inválido em ${selectedPath}: ${err?.message ?? err}`
    );
  }

  return {
    selectedPath,
    sha256: actualSha256,
    byteLength: rawBytes.length,
    doc,
  };
}

module.exports = {
  EXPECTED_SPECIMEN_SHA256,
  SpecimenSelectionError,
  getDefaultSpecimenPath,
  loadVerifiedSpecimen,
};
