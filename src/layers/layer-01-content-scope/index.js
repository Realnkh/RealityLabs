const { randomUUID } = require('node:crypto');
const { CLAIMS, createEvidence } = require('../../contracts');

// Layer 1 binds the exact subject of the assessment. The model calls for a
// "cryptographic digest where possible" and a "perceptual fingerprint where
// exact bytes are unavailable" — those are different bindings with different
// strength, so the observation records which one it holds rather than flattening
// both into one field.
//
// `observation.fingerprint` stays the canonical binding value either way, which
// is what every Layer 6 subprovider checks its result against.
const BINDINGS = Object.freeze({
  FILE_ASSET: 'cryptographic_digest',
  SCREEN_FRAME: 'perceptual_fingerprint',
});

function normalizePointOfInterest(point) {
  const bounds = {
    x: Number(point?.bounds?.x),
    y: Number(point?.bounds?.y),
    width: Number(point?.bounds?.width),
    height: Number(point?.bounds?.height),
  };
  const hasValidBounds =
    Object.values(bounds).every(Number.isFinite) &&
    bounds.x >= 0 &&
    bounds.y >= 0 &&
    bounds.width > 0 &&
    bounds.height > 0 &&
    bounds.x + bounds.width <= 1.001 &&
    bounds.y + bounds.height <= 1.001;

  if (!hasValidBounds) return null;

  return {
    // The renderer's own handle for this region. Model results reference it
    // because they are computed before Layer 1 has minted an observation id.
    clientDetectionId:
      typeof point.clientDetectionId === 'string'
        ? point.clientDetectionId.slice(0, 80)
        : null,
    kind:
      typeof point.kind === 'string'
        ? point.kind.slice(0, 80)
        : 'candidate_content_region',
    label:
      typeof point.label === 'string'
        ? point.label.slice(0, 80)
        : 'Possible content',
    bounds,
    visibleFraction: Math.max(
      0,
      Math.min(1, Number(point.visibleFraction) || 0)
    ),
    confidence: Math.max(0, Math.min(1, Number(point.confidence) || 0)),
    discoveryMethod:
      typeof point.discoveryMethod === 'string'
        ? point.discoveryMethod.slice(0, 120)
        : 'unknown',
  };
}

// Exact bytes reach A1 under the assurance ladder: the observation is no longer
// limited to what a screen happened to render. That is a statement about the
// binding only — it says nothing about origin, and every downstream provider
// still has to earn its own result.
function fileAssetBinding(request) {
  const asset = request.asset;
  return {
    modality: 'file_asset',
    observedAt: asset.sampledAt,
    fingerprint: asset.digest || '',
    bindingClass: BINDINGS.FILE_ASSET,
    assuranceLevel: 'A1',
    method: 'content_digest_binding',
    boundResult: 'bound_to_exact_bytes',
    scope: `Exact bytes of ${request.source.name}`,
    limitations: [
      'Binds the exact bytes supplied to this session, not the origin, edit history, or publication context of the file.',
      'Does not establish provenance, truth, or natural origin.',
    ],
    details: {
      digestAlgorithm: asset.digestAlgorithm,
      byteLength: asset.byteLength,
      container: asset.container,
      modality: asset.modality,
    },
  };
}

function screenFrameBinding(request) {
  return {
    modality: 'screen_frame',
    observedAt: request.frame.sampledAt,
    fingerprint: request.frame.fingerprint || '',
    bindingClass: BINDINGS.SCREEN_FRAME,
    assuranceLevel: 'A0',
    method: 'session_bound_frame_fingerprint',
    boundResult: 'bound',
    scope: `Rendered pixels sampled from ${request.source.name}`,
    limitations: [
      'Binds a sampled rendered frame, not the source file or hidden content.',
      'Does not establish provenance, truth, or natural origin.',
    ],
    details: {
      width: request.frame.width,
      height: request.frame.height,
    },
  };
}

async function evaluate({ request }) {
  const observationId = randomUUID();
  const binding = request.asset
    ? fileAssetBinding(request)
    : screenFrameBinding(request);
  const observedAt = binding.observedAt;

  const pointsOfInterest = (request.pointsOfInterest || [])
    .slice(0, 12)
    .map(normalizePointOfInterest)
    .filter(Boolean)
    .map((point) => ({
      observationId: randomUUID(),
      parentObservationId: observationId,
      ...point,
      observedAt,
      frameFingerprint: binding.fingerprint,
      assuranceLevel: binding.assuranceLevel,
      limitations: [
        'The region was inferred from rendered pixels.',
        'A candidate region is not proof that the content is a complete post.',
      ],
    }));

  const observation = {
    observationId,
    sourceId: request.source.id,
    sourceName: request.source.name,
    modality: binding.modality,
    captureMethod:
      binding.modality === 'file_asset'
        ? 'local-file-inspection'
        : 'electron-display-capture',
    intent: request.intent,
    observedAt,
    frameWidth: request.frame?.width ?? null,
    frameHeight: request.frame?.height ?? null,
    fingerprint: binding.fingerprint,
    bindingClass: binding.bindingClass,
    asset: request.asset || null,
    assuranceLevel: binding.assuranceLevel,
    pointsOfInterest,
  };

  const evidence = createEvidence({
    observationId,
    layer: 1,
    claim: CLAIMS.CONTENT_IDENTITY,
    method: binding.method,
    result: binding.fingerprint ? binding.boundResult : 'unbound',
    evidenceClass: binding.fingerprint
      ? 'determinate_positive'
      : 'determinate_negative',
    confidence: binding.fingerprint ? 1 : 0,
    assuranceLevel: binding.assuranceLevel,
    scope: binding.scope,
    timestamp: observedAt,
    freshnessMs: 10_000,
    limitations: binding.limitations,
    details: {
      ...binding.details,
      bindingClass: binding.bindingClass,
      fingerprint: binding.fingerprint,
      pointOfInterestCount: pointsOfInterest.length,
      pointOfInterestObservationIds: pointsOfInterest.map(
        (point) => point.observationId
      ),
    },
  });

  return { observation, evidence };
}

module.exports = { BINDINGS, evaluate };
