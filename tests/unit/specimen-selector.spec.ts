import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
    EXPECTED_SPECIMEN_SHA256,
    SpecimenSelectionError,
    getDefaultSpecimenPath,
    loadVerifiedSpecimen,
} = require('../e2e/specimen-selector.cjs');

const tempDirs: string[] = [];

afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
        try {
            fs.chmodSync(dir, 0o700);
            for (const entry of fs.readdirSync(dir)) {
                try { fs.chmodSync(path.join(dir, entry), 0o600); } catch {}
            }
            fs.rmSync(dir, { recursive: true, force: true });
        } catch {}
    }
});

describe('Deterministic specimen selector for documento-1797269337692.json', () => {
    it('loads and verifies the custodied specimen copy against EXPECTED_SPECIMEN_SHA256', () => {
        const expectedDefault = getDefaultSpecimenPath();
        const res = loadVerifiedSpecimen();
        expect(res.selectedPath).toBe(expectedDefault);
        expect(res.sha256).toBe(EXPECTED_SPECIMEN_SHA256);
        expect(res.byteLength).toBeGreaterThan(0);
        expect(res.doc?.type).toBe('doc');
        expect(res.doc?.content?.[0]?.type).toBe('table');
    });

    it('fails explicitly with SPECIMEN_MISSING when file does not exist (no silent synthetic fallback)', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pos379-missing-'));
        tempDirs.push(tmp);
        const missingPath = path.join(tmp, 'does-not-exist.json');

        let caught: any;
        try {
            loadVerifiedSpecimen({ specimenPath: missingPath });
        } catch (err) {
            caught = err;
        }
        expect(caught).toBeInstanceOf(SpecimenSelectionError);
        expect(caught.code).toBe('SPECIMEN_MISSING');
        expect(caught.details.selectedPath).toBe(missingPath);
    });

    it('fails explicitly with SPECIMEN_HASH_MISMATCH when file bytes diverge from expected SHA-256', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pos379-mismatch-'));
        tempDirs.push(tmp);
        const alteredPath = path.join(tmp, 'altered-specimen.json');
        fs.writeFileSync(alteredPath, JSON.stringify({ type: 'doc', content: [{ type: 'paragraph' }] }), 'utf8');

        let caught: any;
        try {
            loadVerifiedSpecimen({ specimenPath: alteredPath });
        } catch (err) {
            caught = err;
        }
        expect(caught).toBeInstanceOf(SpecimenSelectionError);
        expect(caught.code).toBe('SPECIMEN_HASH_MISMATCH');
        expect(caught.details.expectedSha256).toBe(EXPECTED_SPECIMEN_SHA256);
        expect(caught.details.actualSha256).not.toBe(EXPECTED_SPECIMEN_SHA256);
    });

    it('fails explicitly with SPECIMEN_UNREADABLE for directory or unreadable target', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pos379-unreadable-'));
        tempDirs.push(tmp);

        let caughtDir: any;
        try {
            loadVerifiedSpecimen({ specimenPath: tmp });
        } catch (err) {
            caughtDir = err;
        }
        expect(caughtDir).toBeInstanceOf(SpecimenSelectionError);
        expect(caughtDir.code).toBe('SPECIMEN_UNREADABLE');

        if (typeof process.getuid === 'function' && process.getuid() !== 0) {
            const lockedFile = path.join(tmp, 'locked.json');
            fs.writeFileSync(lockedFile, '{}', 'utf8');
            fs.chmodSync(lockedFile, 0o000);
            let caughtFile: any;
            try {
                loadVerifiedSpecimen({ specimenPath: lockedFile });
            } catch (err) {
                caughtFile = err;
            }
            expect(caughtFile).toBeInstanceOf(SpecimenSelectionError);
            expect(caughtFile.code).toBe('SPECIMEN_UNREADABLE');
        }
    });

    it('fails explicitly with SPECIMEN_INVALID_JSON when verified bytes are not valid JSON', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pos379-badjson-'));
        tempDirs.push(tmp);
        const badPath = path.join(tmp, 'bad.json');
        const payload = Buffer.from('{ invalid json', 'utf8');
        fs.writeFileSync(badPath, payload);
        const badHash = crypto.createHash('sha256').update(payload).digest('hex');

        let caught: any;
        try {
            loadVerifiedSpecimen({ specimenPath: badPath, expectedSha256: badHash });
        } catch (err) {
            caught = err;
        }
        expect(caught).toBeInstanceOf(SpecimenSelectionError);
        expect(caught.code).toBe('SPECIMEN_INVALID_JSON');
    });
});
