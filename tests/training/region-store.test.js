const test = require('node:test');
const assert = require('node:assert/strict');

const {
  DETECTION_CLASSES,
  REGION_BASIS,
  REGION_LABELS,
  isTrainable,
  normalizeRegion,
  normalizeRegionList,
  regionExportWarnings,
  summarizeRegions,
  toRegionCsv,
  toYoloLabelFiles,
  toYoloLine,
  yoloDataYaml,
} = require('../../src/training/region-store');

function region(overrides = {}) {
  return normalizeRegion({
    sampleId: 'sample-1',
    regionId: 'r1',
    label: 'manipulated',
    manipulationType: 'face_swap',
    basis: 'known',
    certainty: 'high',
    bounds: { x: 0.1, y: 0.2, width: 0.4, height: 0.3 },
    explanation: 'blend seam along the jaw',
    annotatedAt: 1_700_000_000_000,
    ...overrides,
  });
}

test('a region keeps the top-left normalized convention', () => {
  const annotated = region();

  assert.deepEqual(annotated.bounds, {
    x: 0.1,
    y: 0.2,
    width: 0.4,
    height: 0.3,
  });
});

test('bounds outside the frame are rejected rather than clamped', () => {
  assert.equal(region({ bounds: { x: 0.8, y: 0, width: 0.4, height: 0.2 } }), null);
  assert.equal(region({ bounds: { x: -0.1, y: 0, width: 0.2, height: 0.2 } }), null);
  assert.equal(region({ bounds: { x: 0, y: 0, width: 0, height: 0.2 } }), null);
  assert.equal(region({ bounds: null }), null);
});

test('a region without an id or sample is not an annotation', () => {
  assert.equal(region({ sampleId: '' }), null);
  assert.equal(region({ regionId: undefined }), null);
  assert.equal(normalizeRegion(null), null);
});

test('an unknown manipulation type falls back inside the dataset vocabulary', () => {
  assert.equal(region({ manipulationType: 'wishful' }).manipulationType, 'generative_edit');
  // The runtime enum carries this; a person filing ground truth may not use it.
  assert.equal(
    region({ manipulationType: 'unknown_synthetic_signal' }).manipulationType,
    'generative_edit'
  );
  assert.equal(DETECTION_CLASSES.includes('unknown_synthetic_signal'), false);
});

test('an authentic region carries no manipulation type', () => {
  const authentic = region({ label: 'authentic', manipulationType: 'face_swap' });

  assert.equal(authentic.label, REGION_LABELS.AUTHENTIC);
  assert.equal(authentic.manipulationType, 'none');
});

// The distinction that keeps opinion out of ground truth.
test('basis defaults to inferred, never to known', () => {
  assert.equal(region({ basis: undefined }).basis, REGION_BASIS.INFERRED);
  assert.equal(region({ basis: 'nonsense' }).basis, REGION_BASIS.INFERRED);
  assert.equal(region({ basis: 'known' }).basis, REGION_BASIS.KNOWN);

  assert.equal(isTrainable(region({ basis: 'known' })), true);
  assert.equal(isTrainable(region({ basis: 'inferred' })), false);
});

// Coordinates are emitted at fixed precision, so the expected values are the
// rounded ones — comparing against raw float arithmetic would fail on
// 0.1 + 0.2 even though the written file is correct.
test('yolo conversion moves the origin from top-left to centre', () => {
  const line = toYoloLine(region());
  const [classId, cx, cy, width, height] = line.split(' ');

  assert.equal(Number(classId), DETECTION_CLASSES.indexOf('face_swap'));
  assert.equal(cx, '0.300000');
  assert.equal(cy, '0.350000');
  assert.equal(width, '0.400000');
  assert.equal(height, '0.300000');
  assert.equal(Number(cx), 0.3);
  assert.equal(Number(cy), 0.35);
});

test('a full-frame region converts to a centred unit box', () => {
  const line = toYoloLine(
    region({ bounds: { x: 0, y: 0, width: 1, height: 1 } })
  );
  const [, cx, cy, width, height] = line.split(' ').map(Number);

  assert.equal(cx, 0.5);
  assert.equal(cy, 0.5);
  assert.equal(width, 1);
  assert.equal(height, 1);
});

test('label files group by sample and hold one line per box', () => {
  const files = toYoloLabelFiles([
    region({ regionId: 'r1' }),
    region({ regionId: 'r2', manipulationType: 'inpainting' }),
    region({ sampleId: 'sample-2', regionId: 'r3' }),
  ]);

  assert.equal(files.length, 2);
  const first = files.find((file) => file.sampleId === 'sample-1');
  assert.equal(first.contents.trim().split('\n').length, 2);
  assert.ok(first.contents.endsWith('\n'));
});

// The export gate, mirroring training_permission at the image level.
test('inferred regions never reach the training export', () => {
  const files = toYoloLabelFiles([
    region({ regionId: 'r1', basis: 'inferred' }),
    region({ regionId: 'r2', basis: 'known' }),
  ]);

  assert.equal(files.length, 1);
  assert.equal(files[0].contents.trim().split('\n').length, 1);
});

test('authentic regions are hard negatives, not a detection class', () => {
  const files = toYoloLabelFiles([
    region({ regionId: 'r1', label: 'authentic' }),
  ]);

  assert.equal(files.length, 0);
});

test('the region csv keeps everything the export drops', () => {
  const csv = toRegionCsv([
    region({ regionId: 'r1', basis: 'inferred' }),
    region({ regionId: 'r2', label: 'authentic', explanation: 'real, odd lighting' }),
  ]);
  const lines = csv.trim().split('\n');

  assert.match(lines[0], /^sample_id,region_id,label,manipulation_type,basis/);
  assert.equal(lines.length, 3);
  assert.match(csv, /inferred/);
  assert.match(csv, /authentic/);
});

test('csv escapes an explanation containing a separator', () => {
  const csv = toRegionCsv([
    region({ explanation: 'hands, teeth, and "text" all wrong' }),
  ]);

  assert.match(csv, /"hands, teeth, and ""text"" all wrong"/);
});

test('data.yaml lists every detection class by index', () => {
  const yaml = yoloDataYaml({ root: './corpus' });

  assert.match(yaml, /^path: \.\/corpus$/m);
  DETECTION_CLASSES.forEach((name, index) => {
    assert.match(yaml, new RegExp(`^  ${index}: ${name}$`, 'm'));
  });
});

test('the summary separates known ground truth from judgement', () => {
  const summary = summarizeRegions([
    region({ regionId: 'r1', basis: 'known' }),
    region({ regionId: 'r2', basis: 'inferred' }),
    region({ regionId: 'r3', label: 'authentic', basis: 'known' }),
  ]);

  assert.equal(summary.total, 3);
  assert.equal(summary.manipulated, 2);
  assert.equal(summary.authentic, 1);
  assert.equal(summary.known, 2);
  assert.equal(summary.inferred, 1);
  assert.equal(summary.trainable, 1);
  assert.equal(summary.samplesAnnotated, 1);
});

test('export warnings name what the corpus cannot yet support', () => {
  assert.match(regionExportWarnings([]).join(' '), /nothing is exportable/i);

  const allInferred = regionExportWarnings([
    region({ regionId: 'r1', basis: 'inferred' }),
  ]);
  assert.match(allInferred.join(' '), /marked inferred/i);

  const oneType = regionExportWarnings([
    region({ regionId: 'r1' }),
    region({ regionId: 'r2' }),
  ]);
  assert.match(oneType.join(' '), /does not generalize/i);
  assert.match(oneType.join(' '), /No authentic regions/i);
});

test('a malformed list yields no regions rather than throwing', () => {
  assert.deepEqual(normalizeRegionList(null), []);
  assert.deepEqual(normalizeRegionList([null, {}, 'nope']), []);
  assert.equal(normalizeRegionList(Array(200).fill(region())).length, 64);
});
