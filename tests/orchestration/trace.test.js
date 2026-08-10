const test = require('node:test');
const assert = require('node:assert/strict');

const {
  STAGE_ORDER,
  createTracer,
  withUnreachedStages,
} = require('../../src/orchestration/trace');
const {
  runValidationSession,
} = require('../../src/orchestration/validation-session');

function request(overrides = {}) {
  return {
    intent: 'monitor',
    source: {
      id: 'screen:1:0',
      name: 'Primary screen',
    },
    frame: {
      width: 1920,
      height: 1080,
      sampledAt: Date.now(),
      fingerprint: 'a'.repeat(64),
      previousFingerprint: '',
      lumaMean: 112.4,
      lumaVariance: 832.2,
      edgeDensity: 0.18,
    },
    ...overrides,
  };
}

test('tracing is off by default and adds no trace to the result', async () => {
  const result = await runValidationSession(request());

  assert.equal(result.trace, undefined);
});

test('an enabled trace records every pipeline stage in layer order', async () => {
  const result = await runValidationSession(request(), { trace: true });
  const ids = result.trace.stages.map((stage) => stage.id);

  assert.deepEqual(ids, [...STAGE_ORDER]);
  assert.ok(result.trace.stages.every((stage) => stage.status === 'ok'));
  assert.ok(
    result.trace.stages.every((stage) => Number.isFinite(stage.durationMs))
  );
});

test('the trace times Layer 6 subproviders independently of Layer 6', async () => {
  const result = await runValidationSession(request(), { trace: true });
  const byId = Object.fromEntries(
    result.trace.stages.map((stage) => [stage.id, stage])
  );

  for (const id of [
    'layer-06a',
    'layer-06b',
    'layer-06c',
    'layer-06d',
    'layer-06e',
    'layer-06f',
    'layer-06g',
  ]) {
    assert.equal(byId[id].status, 'ok', `${id} should have run`);
    assert.equal(byId[id].group, 'subprovider');
    assert.equal(byId[id].evidenceIds.length, 1, `${id} emits one record`);
  }

  // Layer 6 returns its own telemetry record plus the seven subprovider records.
  assert.equal(byId['layer-06'].evidenceIds.length, 8);
});

test('stage evidence ids resolve against the trace evidence list', async () => {
  const result = await runValidationSession(request(), { trace: true });
  const known = new Set(
    result.trace.evidence.map((item) => item.evidenceId)
  );
  const referenced = result.trace.stages.flatMap((stage) => stage.evidenceIds);

  assert.ok(referenced.length > 0);
  for (const evidenceId of referenced) {
    assert.ok(known.has(evidenceId), `${evidenceId} is missing from evidence`);
  }
});

// Prose may legitimately mention pixels — scopes and limitations describe them.
// What must never appear is a field that actually carries them.
const RAW_DATA_KEYS =
  /^(pixels|imageData|image|patch|patches|patchTensor|tensor|embedding|embeddings|landmarks|crop|crops|faceCrop|frameData|buffer|bytes|thumbnail)$/i;
const MAX_NUMERIC_ARRAY = 32;

function assertCarriesNoRawData(value, path = 'trace') {
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
    assert.fail(`${path} carries a binary buffer`);
  }
  if (Array.isArray(value)) {
    const numeric = value.every((item) => typeof item === 'number');
    assert.ok(
      !numeric || value.length <= MAX_NUMERIC_ARRAY,
      `${path} carries a ${value.length}-element numeric array`
    );
    value.forEach((item, index) =>
      assertCarriesNoRawData(item, `${path}[${index}]`)
    );
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      assert.ok(
        !RAW_DATA_KEYS.test(key),
        `${path}.${key} is a raw-data carrier`
      );
      assertCarriesNoRawData(child, `${path}.${key}`);
    }
  }
}

test('the trace reports frame telemetry without carrying raw frame data', async () => {
  const result = await runValidationSession(request(), { trace: true });

  assert.equal(result.trace.frame.lumaMean, 112.4);
  assert.equal(result.trace.frame.rawFrameRetained, false);
  assert.equal(result.trace.frame.rawFrameTransferredToMainProcess, false);
  assert.equal(result.trace.frame.fingerprint, 'a'.repeat(64));
  assertCarriesNoRawData(result.trace);
});

test('the trace reports which model providers were connected', async () => {
  const result = await runValidationSession(request(), { trace: true });

  assert.deepEqual(result.trace.connectedProviders, {
    lighting: false,
    facialMapping: false,
    syntheticMedia: false,
    processingProfile: false,
  });
});

test('a failing stage is recorded as an error and the failure still propagates', async () => {
  const tracer = createTracer({ enabled: true });

  await assert.rejects(
    tracer.stage('layer-03', async () => {
      throw new Error('provider exploded');
    }),
    /provider exploded/
  );

  const [stage] = tracer.stages();
  assert.equal(stage.status, 'error');
  assert.equal(stage.error.message, 'provider exploded');
  assert.ok(Number.isFinite(stage.durationMs));
});

test('a disabled tracer runs the stage and records nothing', async () => {
  const tracer = createTracer({ enabled: false });

  assert.equal(await tracer.stage('layer-03', async () => 'value'), 'value');
  assert.equal(tracer.enabled, false);
  assert.deepEqual(tracer.stages(), []);
});

test('stages that never ran are reported as not_reached, not omitted', () => {
  const stages = withUnreachedStages([
    {
      id: 'layer-00',
      layer: 0,
      name: 'Governance & policy',
      group: 'gate',
      wave: 0,
      status: 'ok',
      startedAt: 1,
      endedAt: 2,
      durationMs: 1,
      evidenceIds: [],
      error: null,
    },
  ]);

  assert.equal(stages.length, STAGE_ORDER.length);
  assert.equal(stages[0].status, 'ok');
  assert.ok(
    stages.slice(1).every((stage) => stage.status === 'not_reached')
  );
});
