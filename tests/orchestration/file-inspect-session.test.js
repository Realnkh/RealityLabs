const test = require('node:test');
const assert = require('node:assert/strict');

const {
  describeAsset,
  normalizeAsset,
} = require('../../src/adapters/file-inspect');
const {
  runValidationSession,
} = require('../../src/orchestration/validation-session');

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00,
]);
const PDF = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);

function inspectRequest({ bytes = PNG, fileName = 'photo.png', ...extra } = {}) {
  const asset = normalizeAsset(describeAsset({ bytes, fileName }));
  return {
    intent: 'inspect',
    source: { id: `file:${asset.digest.slice(0, 16)}`, name: fileName },
    asset: { ...asset, ...extra },
    pointsOfInterest: [],
  };
}

function statusOf(result, claim) {
  return result.assessments.find((assessment) => assessment.claim === claim)
    .status;
}

function evidenceFor(trace, method) {
  return trace.evidence.filter((item) => item.method === method);
}

test('a file observation binds by digest and reaches A1', async () => {
  const request = inspectRequest();
  const result = await runValidationSession(request, { trace: true });
  const [binding] = evidenceFor(result.trace, 'content_digest_binding');

  assert.equal(result.assuranceLevel, 'A1');
  assert.equal(binding.result, 'bound_to_exact_bytes');
  assert.equal(binding.evidenceClass, 'determinate_positive');
  assert.equal(binding.details.bindingClass, 'cryptographic_digest');
  assert.equal(binding.details.fingerprint, request.asset.digest);
  assert.equal(statusOf(result, 'content_identity'), 'supported');
});

test('the screen path still binds perceptually and stays at A0', async () => {
  const result = await runValidationSession(
    {
      intent: 'monitor',
      source: { id: 'screen:1:0', name: 'Primary screen' },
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
    },
    { trace: true }
  );
  const [binding] = evidenceFor(result.trace, 'session_bound_frame_fingerprint');

  assert.equal(result.assuranceLevel, 'A0');
  assert.equal(binding.details.bindingClass, 'perceptual_fingerprint');
  assert.equal(result.trace.asset, null);
});

// Without a reference there is nothing to compare against. That is an absent
// test, not a passed one, so integrity must not move.
test('integrity stays unresolved when no reference digest is supplied', async () => {
  const result = await runValidationSession(inspectRequest(), { trace: true });
  const [digest] = evidenceFor(result.trace, 'content_digest_comparison');

  assert.equal(digest.result, 'no_reference_digest_supplied');
  assert.equal(digest.evidenceClass, 'insufficient');
  assert.equal(digest.confidence, null);
  assert.equal(statusOf(result, 'integrity'), 'unresolved');
});

test('a matching reference digest supports integrity within its scope', async () => {
  const base = inspectRequest();
  const result = await runValidationSession(
    { ...base, asset: { ...base.asset, expectedDigest: base.asset.digest } },
    { trace: true }
  );
  const [digest] = evidenceFor(result.trace, 'content_digest_comparison');

  assert.equal(digest.result, 'digest_matches_reference');
  assert.equal(digest.evidenceClass, 'determinate_positive');
  assert.equal(statusOf(result, 'integrity'), 'supported');
  // The scope of that support is stated, not implied.
  assert.match(digest.limitations.join(' '), /says nothing about whether the reference itself/i);
});

test('a differing reference digest disputes integrity and pauses', async () => {
  const base = inspectRequest();
  const result = await runValidationSession(
    { ...base, asset: { ...base.asset, expectedDigest: 'b'.repeat(64) } },
    { trace: true }
  );
  const [digest] = evidenceFor(result.trace, 'content_digest_comparison');

  assert.equal(digest.result, 'digest_differs_from_reference');
  assert.equal(digest.evidenceClass, 'determinate_negative');
  assert.equal(statusOf(result, 'integrity'), 'disputed');
  assert.equal(result.response.action, 'pause_and_inspect');
});

test('bytes that contradict the declared extension dispute integrity', async () => {
  const result = await runValidationSession(
    inspectRequest({ bytes: PDF, fileName: 'invoice.jpg' }),
    { trace: true }
  );
  const [container] = evidenceFor(
    result.trace,
    'container_declaration_consistency'
  );

  assert.equal(container.result, 'container_contradicts_declared_extension');
  assert.equal(container.evidenceClass, 'determinate_negative');
  assert.equal(statusOf(result, 'integrity'), 'disputed');
  assert.equal(result.response.action, 'pause_and_inspect');
  // A mismatch is a finding, not an accusation.
  assert.match(container.limitations.join(' '), /not by itself evidence of deception/i);
});

// The promotion invariant: a name agreeing with its container is trivially
// arranged and must never carry an integrity claim to `supported`.
test('a matching extension is a negative result, never proof of integrity', async () => {
  const result = await runValidationSession(inspectRequest(), { trace: true });
  const [container] = evidenceFor(
    result.trace,
    'container_declaration_consistency'
  );

  assert.equal(container.result, 'no_container_contradiction_detected');
  assert.equal(container.evidenceClass, 'probabilistic_negative');
  assert.equal(statusOf(result, 'integrity'), 'unresolved');
});

test('an untestable container comparison is insufficient, not agreement', async () => {
  const result = await runValidationSession(
    inspectRequest({ bytes: Buffer.from([0x00, 0x01, 0x02]), fileName: 'x.png' }),
    { trace: true }
  );
  const [container] = evidenceFor(
    result.trace,
    'container_declaration_consistency'
  );

  assert.equal(container.result, 'container_consistency_not_testable');
  assert.equal(container.evidenceClass, 'insufficient');
  assert.equal(container.confidence, null);
});

// Provenance is unreachable from pixels but reachable from bytes. Recording both
// as the same "not available" would hide where a validator would actually pay off.
test('provenance reports a missing validator rather than a missing asset', async () => {
  const result = await runValidationSession(inspectRequest(), { trace: true });
  const [provenance] = evidenceFor(result.trace, 'asset_provenance_probe');

  assert.equal(provenance.result, 'validator_not_connected');
  assert.equal(provenance.evidenceClass, 'insufficient');
  assert.equal(provenance.details.bytesAvailable, true);
  assert.equal(provenance.details.manifestInspected, false);
  assert.equal(statusOf(result, 'provenance'), 'unresolved');
});

test('a file name is never promoted into a source identity', async () => {
  const result = await runValidationSession(inspectRequest(), { trace: true });
  const [source] = evidenceFor(result.trace, 'file_name_label');

  assert.equal(source.result, 'file_name_only');
  assert.equal(source.evidenceClass, 'insufficient');
  assert.equal(statusOf(result, 'source_identity'), 'unresolved');
});

test('an undecoded file yields no visual telemetry and no manipulation verdict', async () => {
  const result = await runValidationSession(inspectRequest(), { trace: true });
  const [telemetry] = evidenceFor(result.trace, 'local_visual_telemetry');

  assert.equal(telemetry.result, 'no_decoded_pixels_in_pipeline');
  assert.equal(telemetry.details.pixelsDecoded, false);
  assert.equal(statusOf(result, 'manipulation'), 'unresolved');
  // Layer 6 still emits its own record plus one per subprovider (6A–6E).
  assert.equal(
    result.assessments.find((item) => item.claim === 'manipulation')
      .evidenceIds.length,
    6
  );
});

// Invariant 6: container, extension, and declared type are Layer 3 and Layer 4
// signals. They must not reach the forensic subproviders as features.
test('no Layer 6 record carries container or file-name signals', async () => {
  const result = await runValidationSession(
    inspectRequest({ bytes: PDF, fileName: 'invoice.jpg' }),
    { trace: true }
  );
  const forbidden =
    /container|extension|declared|fileName|digest|provenance|c2pa|exif|watermark/i;

  const layerSix = result.trace.evidence.filter((item) =>
    String(item.layer).startsWith('6')
  );
  assert.ok(layerSix.length >= 4);

  for (const item of layerSix) {
    for (const key of Object.keys(item.details || {})) {
      assert.ok(
        !forbidden.test(key),
        `Layer ${item.layer} detail "${key}" leaks a structural signal`
      );
    }
  }
});

test('the trace carries the asset descriptor without carrying the bytes', async () => {
  const request = inspectRequest();
  const result = await runValidationSession(request, { trace: true });

  assert.equal(result.trace.asset.digest, request.asset.digest);
  assert.equal(result.trace.asset.container, 'image/png');
  assert.equal(result.trace.asset.referenceSupplied, false);
  assert.equal(result.trace.frame.bindingClass, 'cryptographic_digest');
  assert.equal(result.trace.frame.lumaMean, null);
  assert.equal(Object.hasOwn(result.trace.asset, 'bytes'), false);
});

test('inspect policy requires the claims the user opened the file to answer', async () => {
  const result = await runValidationSession(inspectRequest(), { trace: true });

  assert.deepEqual(result.trace.policy.requiredClaims, [
    'content_identity',
    'integrity',
    'provenance',
  ]);
  assert.equal(result.trace.policy.assuranceRequired, 'A1');
});
