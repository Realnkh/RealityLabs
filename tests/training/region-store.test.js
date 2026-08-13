const test = require('node:test');
const assert = require('node:assert/strict');

const {
  BOUNDARY_COLUMNS,
  BOUNDARY_KINDS,
  BOUNDARY_SIGNALS,
  DETECTION_CLASSES,
  REGION_BASIS,
  REGION_LABELS,
  boundaryExportWarnings,
  boundaryRows,
  isBoundaryTrainable,
  isTrainable,
  normalizeRegion,
  normalizeRegionList,
  regionExportWarnings,
  summarizeBoundaries,
  summarizeRegions,
  toBoundaryCsv,
  toRegionCsv,
  toYoloLabelFiles,
  toYoloLine,
  yoloDataYaml,
} = require('../../src/training/region-store');
const {
  BOUNDARY_TYPES,
  FINDING_TYPES,
} = require('../../src/layers/layer-06-manipulation-analysis/layer-06e-composite-boundary-consistency/model-result');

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

// The detector-side counterpart of the unexplained-boundary warning. An
// explanation is how a reviewer audits a `known` claim after the fact, so its
// absence is reported rather than tolerated.
test('an exported region with no reason is reported, not silently exported', () => {
  const warnings = regionExportWarnings([
    region({ regionId: 'r1', explanation: '' }),
    region({ regionId: 'r2', explanation: '   ' }),
    region({ regionId: 'r3' }),
  ]);

  assert.match(warnings.join(' '), /2 exported regions record a manipulation/);
  assert.match(warnings.join(' '), /cannot be reviewed/i);
});

// An inferred region never reaches the export, so it cannot be the thing an
// export warning complains about; the inferred warning already covers it.
test('an unexplained region that never exports raises no reason warning', () => {
  const warnings = regionExportWarnings([
    region({ regionId: 'r1', basis: 'inferred', explanation: '' }),
  ]);

  assert.ok(!warnings.some((warning) => /cannot be reviewed/i.test(warning)));
});

// Authentic regions are hard negatives, not claims that something was done, so
// there is nothing for an annotator to explain.
test('an unexplained authentic region raises no reason warning', () => {
  const warnings = regionExportWarnings([
    region({ regionId: 'r1' }),
    region({ regionId: 'r2', label: 'authentic', explanation: '' }),
  ]);

  assert.ok(!warnings.some((warning) => /cannot be reviewed/i.test(warning)));
});

// --- the boundary axis -----------------------------------------------------

function join(overrides = {}) {
  return region({
    boundaryKind: 'hairline',
    boundarySignals: ['blend_seam'],
    ...overrides,
  });
}

// The training vocabulary is declared locally so `src/training` never imports a
// layer. That copy is only safe if drift fails loudly, which is what this is.
test('the boundary vocabulary stays a subset of 6E runtime vocabulary', () => {
  for (const kind of BOUNDARY_KINDS) {
    assert.ok(BOUNDARY_TYPES.includes(kind), `${kind} is not a 6E boundary type`);
  }
  for (const signal of BOUNDARY_SIGNALS) {
    assert.ok(FINDING_TYPES.includes(signal), `${signal} is not a 6E finding type`);
  }

  // A model may report that it cannot place the join; a person may not.
  assert.equal(BOUNDARY_KINDS.includes('unknown_boundary'), false);
  assert.equal(BOUNDARY_SIGNALS.includes('unknown_boundary_signal'), false);
});

test('an unplaced join is null, never a fallback kind', () => {
  assert.equal(region().boundaryKind, null);
  assert.equal(region({ boundaryKind: 'forehead' }).boundaryKind, null);
  assert.equal(region({ boundaryKind: 'unknown_boundary' }).boundaryKind, null);
  assert.equal(join().boundaryKind, 'hairline');
});

test('signals are dropped without a join and deduplicated with one', () => {
  assert.deepEqual(region({ boundarySignals: ['blend_seam'] }).boundarySignals, []);
  assert.deepEqual(
    join({ boundarySignals: ['matte_halo', 'matte_halo', 'nonsense'] })
      .boundarySignals,
    ['matte_halo']
  );
});

// The mirror of "an authentic region carries no manipulation type".
test('an authentic join carries no discontinuity signal', () => {
  const authentic = join({ label: 'authentic', boundarySignals: ['blend_seam'] });

  assert.equal(authentic.boundaryKind, 'hairline');
  assert.deepEqual(authentic.boundarySignals, []);
});

test('a boundary needs known basis and a placed join to export', () => {
  assert.equal(isBoundaryTrainable(join()), true);
  assert.equal(isBoundaryTrainable(join({ basis: 'inferred' })), false);
  assert.equal(isBoundaryTrainable(region({ basis: 'known' })), false);
});

// The point of the split: one drawn box, two disjoint label spaces.
test('a join location never becomes a detection class', () => {
  for (const kind of BOUNDARY_KINDS) {
    assert.equal(DETECTION_CLASSES.includes(kind), false);
  }

  const annotated = join({ manipulationType: 'face_swap' });
  const [classId] = toYoloLine(annotated).split(' ');
  assert.equal(Number(classId), DETECTION_CLASSES.indexOf('face_swap'));
});

// 6E learns continuity, not manipulation, so both classes are exported.
test('authentic joins are exported as continuous, not discarded', () => {
  const rows = boundaryRows([
    join({ regionId: 'r1' }),
    join({ regionId: 'r2', label: 'authentic' }),
    join({ regionId: 'r3', basis: 'inferred' }),
    region({ regionId: 'r4' }),
  ]);

  assert.equal(rows.length, 2);
  assert.equal(rows[0].continuity, 'discontinuous');
  assert.equal(rows[0].boundary_signals, 'blend_seam');
  assert.equal(rows[1].continuity, 'continuous');
  assert.equal(rows[1].boundary_signals, '');
});

test('the boundary csv is its own artifact with its own columns', () => {
  const csv = toBoundaryCsv([
    join({ boundarySignals: ['blend_seam', 'matte_halo'] }),
  ]);
  const lines = csv.trim().split('\n');

  assert.equal(lines[0], BOUNDARY_COLUMNS.join(','));
  assert.equal(BOUNDARY_COLUMNS.includes('manipulation_type'), false);
  assert.match(lines[1], /blend_seam;matte_halo/);
});

test('the region csv carries both axes for what the exports drop', () => {
  const csv = toRegionCsv([join({ basis: 'inferred' })]);

  assert.match(csv.split('\n')[0], /boundary_kind,boundary_signals$/);
  assert.match(csv, /hairline/);
});

test('the boundary summary counts kinds and signals separately', () => {
  const summary = summarizeBoundaries([
    join({ regionId: 'r1' }),
    join({ regionId: 'r2', boundaryKind: 'jawline', boundarySignals: ['matte_halo'] }),
    join({ regionId: 'r3', label: 'authentic' }),
    join({ regionId: 'r4', basis: 'inferred' }),
    region({ regionId: 'r5' }),
  ]);

  assert.equal(summary.annotated, 4);
  assert.equal(summary.trainable, 3);
  assert.equal(summary.discontinuous, 2);
  assert.equal(summary.continuous, 1);
  assert.deepEqual(summary.byKind, { hairline: 2, jawline: 1 });
  assert.deepEqual(summary.bySignal, { blend_seam: 1, matte_halo: 1 });
});

test('boundary warnings name what 6E cannot yet learn', () => {
  assert.match(
    boundaryExportWarnings([region()]).join(' '),
    /supplies nothing to 6E/i
  );

  assert.match(
    boundaryExportWarnings([join({ basis: 'inferred' })]).join(' '),
    /inferred rather than known/i
  );

  // The failure that would look fine in validation and generalize to nothing.
  const seamsOnly = boundaryExportWarnings([
    join({ regionId: 'r1' }),
    join({ regionId: 'r2' }),
  ]).join(' ');
  assert.match(seamsOnly, /continuity test/i);
  assert.match(seamsOnly, /does not generalize/i);

  assert.match(
    boundaryExportWarnings([join({ label: 'authentic' })]).join(' '),
    /no positive examples/i
  );

  assert.match(
    boundaryExportWarnings([join({ boundarySignals: [] })]).join(' '),
    /without naming what shows/i
  );
});

test('a malformed list yields no regions rather than throwing', () => {
  assert.deepEqual(normalizeRegionList(null), []);
  assert.deepEqual(normalizeRegionList([null, {}, 'nope']), []);
  assert.equal(normalizeRegionList(Array(200).fill(region())).length, 64);
});
