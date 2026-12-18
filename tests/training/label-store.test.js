const test = require('node:test');
const assert = require('node:assert/strict');

const {
  DATASET_MANIPULATION_TYPES,
  MANIFEST_COLUMNS,
  RUNTIME_MANIPULATION_TYPES,
  createSession,
  exportWarnings,
  manifestRows,
  normalizeLabelEntry,
  normalizeRights,
  normalizeSession,
  summarize,
  toCsv,
} = require('../../src/training/label-store');
const { buildCorpus } = require('../../src/training/media-scan');

function corpus(...paths) {
  return buildCorpus(
    paths.map((relativePath) => ({ relativePath, sizeBytes: 2048 }))
  );
}

function label(overrides = {}) {
  return normalizeLabelEntry({
    sampleId: 'sample-1',
    label: 'synthetic',
    width: 1024,
    height: 1024,
    ...overrides,
  });
}

function labelsFor(items, choose) {
  const labels = {};
  for (const item of items) {
    const entry = choose(item);
    if (!entry) continue;
    labels[item.sampleId] = normalizeLabelEntry({
      width: 1024,
      height: 1024,
      ...entry,
      sampleId: item.sampleId,
    });
  }
  return labels;
}

test('dataset labels stay a subset of the runtime manipulation enum', () => {
  for (const type of DATASET_MANIPULATION_TYPES) {
    assert.ok(
      RUNTIME_MANIPULATION_TYPES.includes(type),
      `${type} drifted from the Layer 6C runtime enum`
    );
  }
  // A person must not be able to file a sample under a runtime-only outcome.
  assert.equal(
    DATASET_MANIPULATION_TYPES.includes('unknown_synthetic_signal'),
    false
  );
});

test('rejects entries without a valid label or sample id', () => {
  assert.equal(normalizeLabelEntry(null), null);
  assert.equal(normalizeLabelEntry({ sampleId: 'a', label: 'maybe' }), null);
  assert.equal(normalizeLabelEntry({ sampleId: '', label: 'authentic' }), null);
});

test('authentic entries never carry a manipulation type', () => {
  const entry = label({ label: 'authentic', manipulationType: 'face_swap' });

  assert.equal(entry.manipulationType, 'none');
});

test('an unknown manipulation type falls back to fully_synthetic', () => {
  assert.equal(label({ manipulationType: 'nonsense' }).manipulationType, 'fully_synthetic');
  assert.equal(label({ manipulationType: 'inpainting' }).manipulationType, 'inpainting');
});

test('rights default to unconfirmed and only an exact match confirms', () => {
  assert.equal(normalizeRights({}).trainingPermission, 'unconfirmed');
  assert.equal(
    normalizeRights({
      permittedUse: 'training_and_evaluation',
      trainingPermission: 'yes',
    }).trainingPermission,
    'unconfirmed'
  );
  assert.equal(
    normalizeRights({
      permittedUse: 'training_and_evaluation',
      trainingPermission: 'confirmed',
    }).trainingPermission,
    'confirmed'
  );
});

test('permitted use defaults to unreviewed and rejects unknown values', () => {
  assert.equal(normalizeRights({}).permittedUse, 'unreviewed');
  assert.equal(normalizeRights({ permittedUse: 'sure' }).permittedUse, 'unreviewed');
  assert.equal(
    normalizeRights({ permittedUse: 'evaluation_only' }).permittedUse,
    'evaluation_only'
  );
});

// The gate this whole module exists for: attesting is not a way around what the
// licence actually says. A corpus released for benchmarking only stays out of
// training no matter who signs off on it.
test('attestation cannot confirm training the licence does not permit', () => {
  for (const permittedUse of ['unreviewed', 'evaluation_only', 'prohibited']) {
    assert.equal(
      normalizeRights({ permittedUse, trainingPermission: 'confirmed' })
        .trainingPermission,
      'unconfirmed',
      `${permittedUse} must not be attestable into training`
    );
  }
});

// The two axes answer different questions and a row must keep both answers.
// Collapsing evaluation_only into unreviewed would lose the only fact that
// makes a release evaluation set usable.
test('an evaluation-only source keeps its permitted use on the exported row', () => {
  const { items } = corpus('a/one.png');
  const labels = labelsFor(items, () => ({ label: 'authentic' }));

  const [row] = manifestRows({
    items,
    labels,
    rights: {
      permittedUse: 'evaluation_only',
      trainingPermission: 'confirmed',
    },
  });

  assert.equal(row.permitted_use, 'evaluation_only');
  assert.equal(row.training_permission, 'unconfirmed');
});

test('summarize scores calls against folder ground truth', () => {
  const { items } = corpus(
    'authentic/a1.png',
    'authentic/a2.png',
    'synthetic/s1.png',
    'synthetic/s2.png'
  );
  // Three correct calls, one authentic sample mistaken for synthetic.
  const labels = labelsFor(items, (item) =>
    item.relativePath === 'authentic/a2.png'
      ? { label: 'synthetic' }
      : { label: item.groundTruth }
  );

  const summary = summarize({ items, labels });

  assert.equal(summary.counts.labeled, 4);
  assert.equal(summary.scored, 4);
  assert.equal(summary.matrix.authenticAsSynthetic, 1);
  assert.equal(summary.matrix.syntheticAsSynthetic, 2);
  assert.equal(summary.accuracy, 0.75);
  assert.equal(summary.authenticRecall, 0.5);
  assert.equal(summary.syntheticRecall, 1);
});

test('summarize reports no accuracy when the corpus has no ground truth', () => {
  const { items } = corpus('unsorted/one.png', 'unsorted/two.png');
  const labels = labelsFor(items, () => ({ label: 'authentic' }));

  const summary = summarize({ items, labels });

  assert.equal(summary.scored, 0);
  assert.equal(summary.accuracy, null);
  assert.equal(summary.counts.labeled, 2);
});

test('skip and unsure are counted but never exported', () => {
  const { items } = corpus('a/one.png', 'a/two.png', 'a/three.png');
  const choices = ['authentic', 'unsure', 'skip'];
  const labels = labelsFor(items, () => ({ label: choices.shift() }));

  const summary = summarize({ items, labels });
  const rows = manifestRows({ items, labels });

  assert.equal(summary.counts.labeled, 3);
  assert.equal(summary.counts.unsure, 1);
  assert.equal(summary.counts.skipped, 1);
  assert.equal(summary.exportableRows, 1);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].label, 'authentic');
});

test('manifest rows carry every specified column with authentic generator fields blanked', () => {
  const { items } = corpus('authentic/a1.png');
  const labels = labelsFor(items, () => ({ label: 'authentic' }));

  const [row] = manifestRows({
    items,
    labels,
    rights: {
      sourceId: 'consented-camera-set',
      license: 'consented-research-use',
      termsSnapshot: 'terms/consented-v1.txt',
      permittedUse: 'training_and_evaluation',
      trainingPermission: 'confirmed',
    },
  });

  assert.deepEqual(Object.keys(row).sort(), [...MANIFEST_COLUMNS].sort());
  assert.equal(row.label, 'authentic');
  assert.equal(row.manipulation_type, 'none');
  assert.equal(row.generator_provider, 'none');
  assert.equal(row.generator_family, 'none');
  assert.equal(row.generator_model_version, 'none');
  assert.equal(row.training_permission, 'confirmed');
  assert.equal(row.original_format, 'png');
  assert.equal(row.width, 1024);
  assert.ok(['train', 'validation', 'test'].includes(row.split));
});

test('synthetic rows carry the declared generator identity', () => {
  const { items } = corpus('synthetic/s1.jpg');
  const labels = labelsFor(items, () => ({
    label: 'synthetic',
    manipulationType: 'face_swap',
  }));

  const [row] = manifestRows({
    items,
    labels,
    rights: {
      generatorProvider: 'example-provider-a',
      generatorFamily: 'example-family-a',
      generatorModelVersion: 'v1',
    },
  });

  assert.equal(row.manipulation_type, 'face_swap');
  assert.equal(row.generator_family, 'example-family-a');
  assert.equal(row.original_format, 'jpeg');
});

test('csv output leads with the specified header and escapes separators', () => {
  const csv = toCsv([
    {
      media_path: 'a/one, two.png',
      sample_id: 'x',
      license: 'says "free"',
    },
  ]);
  const [header, row] = csv.trim().split('\n');

  assert.equal(header, MANIFEST_COLUMNS.join(','));
  assert.ok(row.includes('"a/one, two.png"'));
  assert.ok(row.includes('"says ""free"""'));
});

test('export warns when the rights gate would exclude every row', () => {
  const { items } = corpus('a/one.png', 'a/two.png');
  const labels = labelsFor(items, () => ({ label: 'authentic' }));
  const rows = manifestRows({ items, labels });

  const warnings = exportWarnings({ rows, rights: {} });

  assert.ok(warnings.some((warning) => /training_permission is unconfirmed/.test(warning)));
  assert.ok(warnings.some((warning) => /terms_snapshot is empty/.test(warning)));
});

test('export warns about ungrouped captures and a single generator family', () => {
  const { items } = corpus('synthetic/s1.png', 'synthetic/s2.png');
  const labels = labelsFor(items, () => ({ label: 'synthetic' }));
  const rows = manifestRows({ items, labels });

  const warnings = exportWarnings({
    rows,
    rights: { trainingPermission: 'confirmed', termsSnapshot: 'terms/x.txt' },
  });

  assert.ok(warnings.some((warning) => /held-out-generator/.test(warning)));
  assert.ok(warnings.some((warning) => /split leakage is not yet controlled/.test(warning)));
  assert.ok(warnings.some((warning) => /over 80%/.test(warning)));
});

test('an empty label set reports only that nothing is exportable', () => {
  assert.deepEqual(exportWarnings({ rows: [], rights: {} }), [
    'No exportable rows: nothing has been labeled yet.',
  ]);
});

test('a session round-trips through JSON and drops invalid labels', () => {
  const session = createSession({ corpusRoot: 'C:/corpus', seed: 'seed-1' });
  assert.equal(session.kind, 'transpaency-label-session');
  session.labels['sample-1'] = label();
  session.labels.broken = { sampleId: 'broken', label: 'nope' };

  const restored = normalizeSession(JSON.parse(JSON.stringify(session)));

  assert.equal(restored.corpusRoot, 'C:/corpus');
  assert.equal(restored.seed, 'seed-1');
  assert.equal(restored.rights.trainingPermission, 'unconfirmed');
  assert.deepEqual(Object.keys(restored.labels), ['sample-1']);
});

test('a foreign json file is not accepted as a session', () => {
  assert.equal(normalizeSession({ kind: 'something-else' }), null);
  assert.equal(normalizeSession('not an object'), null);
});
