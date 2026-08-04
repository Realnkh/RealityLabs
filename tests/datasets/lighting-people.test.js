const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  ADAPTERS,
  adapterById,
  detectAdapter,
} = require('../../datasets/lighting-people/adapters');
const {
  buildLightingGroups,
  buildManifest,
  listImageFiles,
} = require('../../datasets/lighting-people/manifest');

function writeTree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lighting-people-'));
  for (const [relativePath, contents] of Object.entries(files)) {
    const absolute = path.join(root, relativePath);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, contents);
  }
  return root;
}

test('Yale B adapter parses illumination direction from filenames', () => {
  const adapter = adapterById('extended-yale-b');

  assert.deepEqual(adapter.parse('yaleB01/yaleB01_P00A+035E+40.pgm'), {
    subjectId: 'yaleB01',
    pose: 'P00',
    conditionId: 'A+035E+40',
    lighting: {
      kind: 'single_directional_source',
      azimuthDeg: 35,
      elevationDeg: 40,
    },
  });

  assert.equal(
    adapter.parse('yaleB02/yaleB02_P00_Ambient.pgm').lighting.kind,
    'ambient'
  );
  assert.equal(adapter.parse('notes/readme.txt'), null);
});

test('Multi-Illumination adapter parses scene and light index', () => {
  const parsed = adapterById('mit-multi-illumination').parse(
    'kingston_dining10/dir_17_mip5.jpg'
  );

  assert.equal(parsed.subjectId, 'kingston_dining10');
  assert.equal(parsed.conditionId, 'dir_17');
  assert.equal(parsed.lighting.sourceIndex, 17);
  assert.equal(parsed.variant.mip, 5);
});

test('generic adapter maps named lighting directions to angles', () => {
  const adapter = adapterById('subject-condition-folders');

  assert.deepEqual(adapter.parse('subject-04/left/frame.png').lighting, {
    kind: 'named_direction',
    azimuthDeg: -90,
    elevationDeg: 0,
  });
  assert.equal(
    adapter.parse('subject-04/warehouse-mixed/frame.png').lighting.kind,
    'unspecified'
  );
});

test('adapter detection prefers the layout with the most matches', () => {
  const detected = detectAdapter([
    'yaleB01/yaleB01_P00A+000E+00.pgm',
    'yaleB01/yaleB01_P00A+070E+45.pgm',
    'yaleB01/yaleB01_P00_Ambient.pgm',
  ]);

  assert.equal(detected.id, 'extended-yale-b');
  assert.equal(detectAdapter(['loose-file.png']), null);
});

test('every adapter exposes the shared interface', () => {
  for (const adapter of ADAPTERS) {
    assert.equal(typeof adapter.id, 'string');
    assert.equal(typeof adapter.label, 'string');
    assert.equal(typeof adapter.subjectKind, 'string');
    assert.equal(typeof adapter.parse, 'function');
  }
});

test('lighting groups keep only subjects with two or more conditions', () => {
  const groups = buildLightingGroups([
    {
      subjectId: 'subject-a',
      conditionId: 'left',
      relativePath: 'a/left/1.png',
      lighting: { azimuthDeg: -90 },
    },
    {
      subjectId: 'subject-a',
      conditionId: 'right',
      relativePath: 'a/right/1.png',
      lighting: { azimuthDeg: 90 },
    },
    {
      subjectId: 'subject-b',
      conditionId: 'front',
      relativePath: 'b/front/1.png',
      lighting: { azimuthDeg: 0 },
    },
  ]);

  assert.equal(groups.length, 1);
  assert.equal(groups[0].subjectId, 'subject-a');
  assert.equal(groups[0].maxAzimuthSeparationDeg, 180);
});

test('azimuth separation is null when directions are unknown', () => {
  const groups = buildLightingGroups([
    {
      subjectId: 'scene-1',
      conditionId: 'dir_0',
      relativePath: 'scene-1/dir_0_mip5.jpg',
      lighting: { azimuthDeg: null },
    },
    {
      subjectId: 'scene-1',
      conditionId: 'dir_9',
      relativePath: 'scene-1/dir_9_mip5.jpg',
      lighting: { azimuthDeg: null },
    },
  ]);

  assert.equal(groups[0].maxAzimuthSeparationDeg, null);
});

test('listImageFiles finds nested images and ignores non-images', () => {
  const root = writeTree({
    'subject-01/left/frame.png': 'a',
    'subject-01/right/frame.png': 'b',
    'subject-01/notes.txt': 'ignore me',
  });

  assert.deepEqual(listImageFiles(root), [
    'subject-01/left/frame.png',
    'subject-01/right/frame.png',
  ]);
});

test('buildManifest records provenance, hashes, and skipped files', () => {
  const root = writeTree({
    'subject-01/left/frame.png': 'left-pixels',
    'subject-01/right/frame.png': 'right-pixels',
    'stray.png': 'unparseable',
  });

  const { manifest, skipped } = buildManifest({
    rootDir: root,
    adapter: adapterById('subject-condition-folders'),
    source: {
      datasetId: 'test-corpus',
      license: 'research-use-agreement',
      sourceUrl: 'https://example.invalid/dataset',
    },
  });

  assert.equal(manifest.manifestVersion, 1);
  assert.equal(manifest.source.license, 'research-use-agreement');
  assert.equal(manifest.counts.images, 2);
  assert.equal(manifest.counts.subjects, 1);
  assert.equal(manifest.counts.multiConditionSubjects, 1);
  assert.match(manifest.images[0].sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(skipped, ['stray.png']);
});

test('buildManifest can skip hashing', () => {
  const root = writeTree({ 'subject-01/front/frame.png': 'pixels' });
  const { manifest } = buildManifest({
    rootDir: root,
    adapter: adapterById('subject-condition-folders'),
    hash: false,
    source: { datasetId: 'test-corpus', license: 'test' },
  });

  assert.equal(manifest.images[0].sha256, null);
});
