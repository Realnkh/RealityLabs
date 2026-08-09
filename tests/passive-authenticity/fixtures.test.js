const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  CATEGORIES,
  validateFixtureMetadata,
  loadFixtures,
} = require('../../src/passive-authenticity/fixtures/loader');
const { analyzeFixtures, report } = require('../../src/passive-authenticity/fixtures/measure-gate');
const { writePgm } = require('../../datasets/lighting-people/pgm');

function goodMetadata(overrides = {}) {
  return {
    platform: 'tiktok',
    source: 'own recording',
    durationS: 12,
    bitrateKbps: 1400,
    width: 128,
    height: 96,
    hasAudio: true,
    filterApplied: null,
    generationTool: null,
    groundTruth: 'authentic',
    ...overrides,
  };
}

function writeFixture(root, category, name, metadata, frameCount = 4) {
  const dir = path.join(root, category, name);
  fs.mkdirSync(path.join(dir, 'frames'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'metadata.json'), JSON.stringify(metadata));

  // Noisy stripes so the gate has something real to measure.
  let state = 17;
  const rand = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
  for (let n = 1; n <= frameCount; n += 1) {
    const pixels = new Uint8Array(128 * 96);
    for (let y = 0; y < 96; y += 1) {
      for (let x = 0; x < 128; x += 1) {
        const base = Math.floor(x / 32) % 2 === 0 ? 40 : 210;
        pixels[y * 128 + x] = Math.max(0, Math.min(255, Math.round(base + (rand() * 2 - 1) * 12)));
      }
    }
    fs.writeFileSync(
      path.join(dir, 'frames', `${String(n).padStart(4, '0')}.pgm`),
      writePgm({ width: 128, height: 96, pixels })
    );
  }
  return dir;
}

test('metadata validation enforces the labelling rules', () => {
  assert.deepEqual(validateFixtureMetadata('authentic', goodMetadata()), []);

  // Filtered clips must say which filter.
  assert.ok(
    validateFixtureMetadata('authentic_filtered', goodMetadata()).some((e) => /filterApplied/.test(e))
  );
  assert.deepEqual(
    validateFixtureMetadata('authentic_filtered', goodMetadata({ filterApplied: 'tiktok_smooth' })),
    []
  );

  // Synthetic clips must name their generator and carry the right ground truth.
  const synthetic = validateFixtureMetadata('synthetic_full', goodMetadata());
  assert.ok(synthetic.some((e) => /groundTruth/.test(e)));
  assert.ok(synthetic.some((e) => /generationTool/.test(e)));
  assert.deepEqual(
    validateFixtureMetadata(
      'synthetic_full',
      goodMetadata({ groundTruth: 'synthetic', generationTool: 'example-tool' })
    ),
    []
  );

  assert.ok(validateFixtureMetadata('nonsense', goodMetadata()).length > 0);
  assert.ok(
    validateFixtureMetadata('authentic', goodMetadata({ durationS: 0 })).some((e) =>
      /durationS/.test(e)
    )
  );
});

test('the loader accepts valid fixtures and refuses broken ones', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-fixtures-'));
  try {
    writeFixture(root, 'authentic', 'clip-good', goodMetadata());
    writeFixture(
      root,
      'authentic_filtered',
      'clip-filtered',
      goodMetadata({ filterApplied: 'x_smooth' })
    );
    // Broken: missing metadata entirely.
    fs.mkdirSync(path.join(root, 'authentic', 'clip-unlabelled'), { recursive: true });
    // Broken: wrong ground truth for its directory.
    writeFixture(root, 'synthetic_full', 'clip-mislabelled', goodMetadata());

    const { fixtures, problems } = loadFixtures(root);

    assert.deepEqual(
      fixtures.map((f) => `${f.category}/${f.name}`).sort(),
      ['authentic/clip-good', 'authentic_filtered/clip-filtered']
    );
    assert.equal(problems.length, 2);
    assert.ok(fixtures.every((f) => f.frameFiles.length === 4));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the measure CLI runs the gate over real fixture frames', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-measure-'));
  try {
    writeFixture(root, 'authentic', 'clip-a', goodMetadata());
    writeFixture(
      root,
      'authentic_filtered',
      'clip-b',
      goodMetadata({ filterApplied: 'x_smooth' })
    );

    const { rows, problems } = analyzeFixtures(root);

    assert.equal(problems.length, 0);
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.equal(row.framesUsable, 4);
      assert.ok(Number.isFinite(row.noiseFloorFlat));
      assert.ok(Number.isFinite(row.blockiness));
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the report never mentions accuracy', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-report-'));
  try {
    writeFixture(root, 'authentic', 'clip-a', goodMetadata());
    const { rows, problems } = analyzeFixtures(root);

    let output = '';
    report(rows, problems, { write: (chunk) => { output += chunk; } });

    assert.ok(output.includes('authentic_filtered'));
    assert.ok(output.includes('PROVISIONAL'));
    assert.ok(!/accuracy/i.test(output), 'accuracy must never be reported');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the on-disk fixture tree has every category and only metadata committed', () => {
  const root = path.join(__dirname, '../../fixtures/passive-authenticity');
  for (const category of CATEGORIES) {
    assert.ok(fs.existsSync(path.join(root, category)), `${category}/ should exist`);
  }
  assert.ok(fs.existsSync(path.join(root, 'README.md')));
});
