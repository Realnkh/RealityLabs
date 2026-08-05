const test = require('node:test');
const assert = require('node:assert/strict');

const { readPgm, writePgm } = require('../../datasets/lighting-people/pgm');
const {
  compositeRegion,
  changedFraction,
  toPixelRect,
} = require('../../datasets/lighting-people/composite');
const { separationDeg } = require('../../datasets/lighting-people/light-direction');
const {
  planPairs,
  withDefaults,
  DEFAULTS,
} = require('../../datasets/lighting-people/pair-plan');
const {
  detectSubjectRegion,
  pixelVariance,
} = require('../../datasets/lighting-people/region-detect');
const {
  featureLeakage,
  summarizeLeakage,
} = require('../../datasets/lighting-people/leakage');
const {
  assignSplits,
  findSubjectLeakage,
} = require('../../datasets/lighting-people/split');
const {
  parseArgs,
  parseRegion,
} = require('../../datasets/lighting-people/build-composites');

function frame(width, height, fill) {
  return {
    width,
    height,
    maxValue: 255,
    pixels: Uint8Array.from({ length: width * height }, (_, i) =>
      typeof fill === 'function' ? fill(i % width, Math.floor(i / width)) : fill
    ),
  };
}

test('PGM round-trips through write and read', () => {
  const original = frame(7, 5, (x, y) => (x * 31 + y * 17) % 256);
  const decoded = readPgm(writePgm({ ...original, comments: ['@DOME@ test'] }));

  assert.equal(decoded.width, 7);
  assert.equal(decoded.height, 5);
  assert.equal(decoded.maxValue, 255);
  assert.deepEqual([...decoded.pixels], [...original.pixels]);
  assert.deepEqual(decoded.comments, ['@DOME@ test']);
});

test('PGM parser tolerates comments between any header tokens', () => {
  const raster = Buffer.from([1, 2, 3, 4, 5, 6]);
  const buffer = Buffer.concat([
    Buffer.from('P5\n#first\n3\n#between dimensions\n2\n#before maxval\n255\n', 'latin1'),
    raster,
  ]);
  const decoded = readPgm(buffer);

  assert.equal(decoded.width, 3);
  assert.equal(decoded.height, 2);
  assert.deepEqual([...decoded.pixels], [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(decoded.comments, ['first', 'between dimensions', 'before maxval']);
});

test('PGM parser rejects malformed and truncated input', () => {
  assert.throws(() => readPgm(Buffer.from('P2\n1 1\n255\n7\n')), /magic P5/);
  assert.throws(
    () => readPgm(Buffer.concat([Buffer.from('P5\n4 4\n255\n'), Buffer.alloc(3)])),
    /Truncated/
  );
  assert.throws(
    () => readPgm(Buffer.concat([Buffer.from('P5\n2 2\n65535\n'), Buffer.alloc(4)])),
    /16-bit/
  );
});

test('composite replaces only the requested region', () => {
  const base = frame(10, 10, 0);
  const donor = frame(10, 10, 200);
  const region = { x: 0.2, y: 0.2, width: 0.4, height: 0.4 };

  const out = compositeRegion({ base, donor, region });
  const { x, y, w, h } = toPixelRect(region, 10, 10);

  for (let row = 0; row < 10; row += 1) {
    for (let col = 0; col < 10; col += 1) {
      const inside = col >= x && col < x + w && row >= y && row < y + h;
      assert.equal(out.pixels[row * 10 + col], inside ? 200 : 0);
    }
  }
});

test('feathering blends the border but leaves the interior fully donor', () => {
  const base = frame(20, 20, 0);
  const donor = frame(20, 20, 100);
  const region = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };

  const out = compositeRegion({ base, donor, region, feather: 3 });
  const { x, y, w, h } = toPixelRect(region, 20, 20);

  const corner = out.pixels[y * 20 + x];
  const centre = out.pixels[(y + Math.floor(h / 2)) * 20 + x + Math.floor(w / 2)];

  assert.ok(corner > 0 && corner < 100, `border should blend, got ${corner}`);
  assert.equal(centre, 100);
});

test('composite rejects mismatched frames and out-of-bounds regions', () => {
  const base = frame(10, 10, 0);

  assert.throws(
    () => compositeRegion({ base, donor: frame(8, 10, 0), region: { x: 0, y: 0, width: 1, height: 1 } }),
    /size mismatch/
  );
  assert.throws(
    () => compositeRegion({ base, donor: base, region: { x: 0.8, y: 0, width: 0.5, height: 0.5 } }),
    /outside the frame/
  );
  assert.throws(
    () => compositeRegion({ base, donor: base, region: { x: 0, y: 0, width: 0, height: 0.5 } }),
    /no area/
  );
});

test('changedFraction reports how much of the region actually moved', () => {
  const base = frame(10, 10, 0);
  const region = { x: 0, y: 0, width: 0.5, height: 0.5 };

  const identical = compositeRegion({ base, donor: frame(10, 10, 0), region });
  assert.equal(changedFraction(base, identical, region), 0);

  const different = compositeRegion({ base, donor: frame(10, 10, 255), region });
  assert.equal(changedFraction(base, different, region), 1);
});

test('separation uses spherical geometry, not raw azimuth difference', () => {
  const frontal = { azimuthDeg: 0, elevationDeg: 0 };

  assert.equal(separationDeg(frontal, frontal), 0);
  assert.ok(Math.abs(separationDeg(frontal, { azimuthDeg: 90, elevationDeg: 0 }) - 90) < 1e-9);

  // Opposite azimuths near the pole are nearly the same direction; azimuth
  // difference alone would call this 180 degrees.
  const nearPole = separationDeg(
    { azimuthDeg: -130, elevationDeg: 90 },
    { azimuthDeg: 130, elevationDeg: 90 }
  );
  assert.ok(nearPole < 1e-6, `expected near-zero separation, got ${nearPole}`);

  assert.equal(separationDeg(frontal, { azimuthDeg: null, elevationDeg: 0 }), null);
});

function manifestFor(conditions) {
  return {
    images: conditions.map(([azimuthDeg, elevationDeg]) => ({
      relativePath: `s/s_P00A${azimuthDeg}E${elevationDeg}.pgm`,
      subjectId: 'yaleB11',
      pose: 'P00',
      lighting: { kind: 'single_directional_source', azimuthDeg, elevationDeg },
    })),
  };
}

test('pair plan balances the two classes and honours the configured thresholds', () => {
  const consistentMaxDeg = 15;
  const inconsistentMinDeg = 90;
  const { pairs } = planPairs(
    manifestFor([[0, 0], [5, 0], [10, 0], [120, 0], [130, 20], [-130, 20]]),
    { perGroup: 2, consistentMaxDeg, inconsistentMinDeg }
  );

  const consistent = pairs.filter((p) => p.label === 'lighting_consistent');
  const inconsistent = pairs.filter((p) => p.label === 'lighting_inconsistent');

  assert.equal(consistent.length, inconsistent.length);
  assert.equal(consistent.length, 2);
  for (const p of consistent) assert.ok(p.separationDeg <= consistentMaxDeg);
  for (const p of inconsistent) assert.ok(p.separationDeg >= inconsistentMinDeg);
});

test('defaults trade class separation against donor-direction leakage', () => {
  // 15/90 made donor lighting fully predictive on the real corpus; the shipped
  // defaults deliberately widen the consistent band to break that.
  assert.ok(
    DEFAULTS.consistentMaxDeg > 15,
    'a 15 degree consistent band leaves donor leakage at 100% on Yale B'
  );
  assert.ok(DEFAULTS.inconsistentMinDeg > DEFAULTS.consistentMaxDeg);
  assert.ok(
    DEFAULTS.inconsistentMinDeg - DEFAULTS.consistentMaxDeg >= 30,
    'classes must stay meaningfully separated'
  );
});

// Sampling the classes independently let the base frame's illumination predict
// the label ~89% of the time, so a model could skip the comparison entirely.
test('every base frame carries exactly one sample of each class', () => {
  const { pairs } = planPairs(
    manifestFor([[0, 0], [5, 0], [10, 0], [120, 0], [130, 20], [-130, 20], [95, 0]]),
    { perGroup: 4 }
  );

  const byBase = new Map();
  for (const pair of pairs) {
    if (!byBase.has(pair.base.relativePath)) byBase.set(pair.base.relativePath, []);
    byBase.get(pair.base.relativePath).push(pair.label);
  }

  assert.ok(byBase.size > 0);
  for (const [base, labels] of byBase) {
    const sorted = [...labels].sort();
    assert.deepEqual(
      sorted,
      ['lighting_consistent', 'lighting_inconsistent'],
      `base ${base} must appear once per class, got ${sorted.join(',')}`
    );
  }
});

test('pair plan skips groups where no base has both a near and a far donor', () => {
  // Two tight clusters: every frame has near neighbours, none has a far one
  // within the same cluster, but cross-cluster pairs exist. Bases therefore do
  // qualify here, so use a single cluster to force the skip.
  const { pairs, skipped } = planPairs(manifestFor([[0, 0], [5, 0], [10, 0]]));

  assert.equal(pairs.length, 0);
  assert.equal(skipped.length, 1);
  assert.match(skipped[0].reason, /near and a far donor/);
});

test('pair plan keeps every pair inside one subject and pose', () => {
  const manifest = manifestFor([[0, 0], [5, 0], [120, 0], [-120, 0]]);
  manifest.images.push({
    relativePath: 'other/other_P01A+000E+00.pgm',
    subjectId: 'yaleB12',
    pose: 'P01',
    lighting: { kind: 'single_directional_source', azimuthDeg: 0, elevationDeg: 0 },
  });

  const { pairs } = planPairs(manifest, { perGroup: 4 });

  assert.ok(pairs.length > 0);
  for (const pair of pairs) {
    assert.equal(pair.base.relativePath.startsWith('s/'), true);
    assert.equal(pair.donor.relativePath.startsWith('s/'), true);
    assert.equal(pair.subjectId, 'yaleB11');
    assert.equal(pair.pose, 'P00');
  }
});

test('pair plan is deterministic for a given seed and ignores ambient frames', () => {
  const manifest = manifestFor([[0, 0], [5, 0], [120, 0], [-120, 0], [130, 20]]);
  manifest.images.push({
    relativePath: 's/s_P00_Ambient.pgm',
    subjectId: 'yaleB11',
    pose: 'P00',
    lighting: { kind: 'ambient', azimuthDeg: null, elevationDeg: null },
  });

  const a = planPairs(manifest, { seed: 7, perGroup: 2 });
  const b = planPairs(manifest, { seed: 7, perGroup: 2 });
  assert.deepEqual(a.pairs, b.pairs);

  const used = a.pairs.flatMap((p) => [p.base.relativePath, p.donor.relativePath]);
  assert.ok(!used.some((p) => p.includes('Ambient')));
});


// A CLI that maps absent flags to undefined used to wipe out every threshold,
// producing zero pairs and no error at all.
test('explicit undefined options fall back to defaults instead of erasing them', () => {
  const manifest = manifestFor([[0, 0], [5, 0], [120, 0], [-120, 0], [130, 20]]);

  const merged = withDefaults({ perGroup: undefined, consistentMaxDeg: undefined });
  assert.equal(merged.perGroup, DEFAULTS.perGroup);
  assert.equal(merged.consistentMaxDeg, DEFAULTS.consistentMaxDeg);

  const { pairs, skipped } = planPairs(manifest, {
    perGroup: 1,
    consistentMaxDeg: undefined,
    inconsistentMinDeg: undefined,
    seed: undefined,
  });

  assert.ok(pairs.length > 0, 'undefined thresholds must not silence the planner');
  assert.equal(skipped.length, 0);
});

test('leakage scores a perfectly predictive feature at 100 and a useless one at 50', () => {
  const samples = [
    { label: 'lighting_consistent', tell: 'a', noise: 'x' },
    { label: 'lighting_consistent', tell: 'a', noise: 'y' },
    { label: 'lighting_inconsistent', tell: 'b', noise: 'x' },
    { label: 'lighting_inconsistent', tell: 'b', noise: 'y' },
  ];

  assert.equal(featureLeakage(samples, (s) => s.tell).accuracy, 100);
  assert.equal(featureLeakage(samples, (s) => s.noise).accuracy, 50);
  assert.equal(featureLeakage(samples, (s) => s.tell).distinctValues, 2);
  assert.equal(featureLeakage([], () => 'a'), null);
});

test('leakage summary reports base and donor lighting separately', () => {
  const samples = [
    {
      label: 'lighting_consistent',
      subjectId: 'yaleB11',
      pose: 'P00',
      base: { lighting: { azimuthDeg: 0, elevationDeg: 0 } },
      donor: { lighting: { azimuthDeg: 5, elevationDeg: 0 } },
    },
    {
      label: 'lighting_inconsistent',
      subjectId: 'yaleB11',
      pose: 'P00',
      base: { lighting: { azimuthDeg: 0, elevationDeg: 0 } },
      donor: { lighting: { azimuthDeg: 120, elevationDeg: 0 } },
    },
  ];

  const summary = summarizeLeakage(samples);

  // One shared base across both labels means base lighting tells you nothing.
  assert.equal(summary.baseLighting.accuracy, 50);
  // Distinct donors, one per label, fully determine it.
  assert.equal(summary.donorLighting.accuracy, 100);
  assert.equal(summary.subjectId.accuracy, 50);
});

function splitSamples(subjectCount, perSubject = 4) {
  const out = [];
  for (let s = 0; s < subjectCount; s += 1) {
    for (let n = 0; n < perSubject; n += 1) {
      out.push({
        subjectId: `yaleB${String(s + 11).padStart(2, '0')}`,
        label: n % 2 === 0 ? 'lighting_consistent' : 'lighting_inconsistent',
      });
    }
  }
  return out;
}

// Splitting by sample would put the same face in train and test, letting a
// model memorise identity instead of reasoning about illumination.
test('splits are disjoint by subject, never by sample', () => {
  const { samples, summary } = assignSplits(splitSamples(28), { seed: 3 });

  assert.equal(findSubjectLeakage(samples).length, 0);

  const train = new Set(summary.subjects.train);
  const validation = new Set(summary.subjects.validation);
  const test = new Set(summary.subjects.test);

  for (const id of train) assert.ok(!validation.has(id) && !test.has(id));
  for (const id of validation) assert.ok(!test.has(id));
  assert.equal(train.size + validation.size + test.size, 28);
  assert.equal(
    summary.counts.train + summary.counts.validation + summary.counts.test,
    samples.length
  );
});

test('every split receives at least one subject even when lopsided', () => {
  const { summary } = assignSplits(splitSamples(4), {
    seed: 1,
    ratios: { train: 0.98, validation: 0.01, test: 0.01 },
  });

  assert.ok(summary.subjects.train.length >= 1);
  assert.ok(summary.subjects.validation.length >= 1);
  assert.ok(summary.subjects.test.length >= 1);
});

test('splits are deterministic for a seed and vary across seeds', () => {
  const a = assignSplits(splitSamples(28), { seed: 5 });
  const b = assignSplits(splitSamples(28), { seed: 5 });
  const c = assignSplits(splitSamples(28), { seed: 6 });

  assert.deepEqual(a.summary.subjects, b.summary.subjects);
  assert.notDeepEqual(a.summary.subjects, c.summary.subjects);
});

test('splitting refuses a corpus too small to be subject-disjoint', () => {
  assert.throws(() => assignSplits(splitSamples(2)), /at least three subjects/);
});

test('leakage detector catches a subject spanning two splits', () => {
  const samples = [
    { subjectId: 'yaleB11', split: 'train', label: 'lighting_consistent' },
    { subjectId: 'yaleB11', split: 'test', label: 'lighting_inconsistent' },
    { subjectId: 'yaleB12', split: 'train', label: 'lighting_consistent' },
  ];

  const leaked = findSubjectLeakage(samples);
  assert.equal(leaked.length, 1);
  assert.equal(leaked[0].subjectId, 'yaleB11');
  assert.deepEqual(leaked[0].splits, ['test', 'train']);
});

test('region detection finds the area that varies across frames', () => {
  // Static background, with one bright square whose brightness changes.
  const build = (value) =>
    frame(40, 40, (x, y) => (x >= 12 && x < 28 && y >= 8 && y < 24 ? value : 90));
  const frames = [build(20), build(120), build(210), build(60)];

  const region = detectSubjectRegion(frames);

  assert.ok(region, 'expected a region');
  assert.ok(region.x >= 0.2 && region.x <= 0.32, `x=${region.x}`);
  assert.ok(region.y >= 0.13 && region.y <= 0.25, `y=${region.y}`);
  assert.ok(region.width >= 0.3 && region.width <= 0.55, `width=${region.width}`);
  assert.ok(region.x + region.width <= 1 && region.y + region.height <= 1);
});

// Computing pixel variance is the costliest step of the export, and it was
// being run once by region detection and again by the caller for segmentation.
test('region detection accepts precomputed variance and agrees with computing it', () => {
  const build = (value) =>
    frame(40, 40, (x, y) => (x >= 12 && x < 28 && y >= 8 && y < 24 ? value : 90));
  const frames = [build(20), build(120), build(210), build(60)];

  const fresh = detectSubjectRegion(frames);
  const shared = detectSubjectRegion(frames, { precomputed: pixelVariance(frames) });

  assert.deepEqual(shared, fresh);

  // With variance supplied, the frame list is no longer required.
  assert.deepEqual(
    detectSubjectRegion([], { precomputed: pixelVariance(frames) }),
    fresh
  );
});

test('region detection returns null when nothing varies', () => {
  const flat = [frame(20, 20, 100), frame(20, 20, 100)];
  assert.equal(detectSubjectRegion(flat), null);
});

test('region detection rejects too few or mismatched frames', () => {
  assert.throws(() => detectSubjectRegion([frame(10, 10, 5)]), /at least two/);
  assert.throws(
    () => detectSubjectRegion([frame(10, 10, 5), frame(12, 10, 5)]),
    /share one size/
  );
});

test('CLI parses region and flags', () => {
  assert.deepEqual(parseRegion('0.1,0.2,0.3,0.4'), {
    x: 0.1,
    y: 0.2,
    width: 0.3,
    height: 0.4,
  });
  assert.throws(() => parseRegion('0.1,0.2,0.3'), /four numbers/);
  assert.throws(() => parseRegion('a,b,c,d'), /four numbers/);

  const flags = parseArgs(['--manifest', 'm.json', '--out', 'o', '--feather', '3']);
  assert.equal(flags.manifest, 'm.json');
  assert.equal(flags.out, 'o');
  assert.equal(flags.feather, '3');
});
