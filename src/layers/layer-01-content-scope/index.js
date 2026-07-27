const { randomUUID } = require('node:crypto');
const { CLAIMS, createEvidence } = require('../../contracts');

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

async function evaluate({ request }) {
  const observationId = randomUUID();
  const observedAt = request.frame.sampledAt;
  const pointsOfInterest = (request.pointsOfInterest || [])
    .slice(0, 12)
    .map(normalizePointOfInterest)
    .filter(Boolean)
    .map((point) => ({
      observationId: randomUUID(),
      parentObservationId: observationId,
      ...point,
      observedAt,
      frameFingerprint: request.frame.fingerprint,
      assuranceLevel: 'A0',
      limitations: [
        'The region was inferred from rendered pixels.',
        'A candidate region is not proof that the content is a complete post.',
      ],
    }));

  const observation = {
    observationId,
    sourceId: request.source.id,
    sourceName: request.source.name,
    captureMethod: 'electron-display-capture',
    intent: request.intent,
    observedAt,
    frameWidth: request.frame.width,
    frameHeight: request.frame.height,
    fingerprint: request.frame.fingerprint,
    assuranceLevel: 'A0',
    pointsOfInterest,
  };

  const evidence = createEvidence({
    observationId,
    layer: 1,
    claim: CLAIMS.CONTENT_IDENTITY,
    method: 'session_bound_frame_fingerprint',
    result: request.frame.fingerprint ? 'bound' : 'unbound',
    evidenceClass: request.frame.fingerprint
      ? 'determinate_positive'
      : 'determinate_negative',
    confidence: request.frame.fingerprint ? 1 : 0,
    scope: `Rendered pixels sampled from ${request.source.name}`,
    timestamp: observedAt,
    freshnessMs: 10_000,
    limitations: [
      'Binds a sampled rendered frame, not the source file or hidden content.',
      'Does not establish provenance, truth, or natural origin.',
    ],
    details: {
      width: request.frame.width,
      height: request.frame.height,
      fingerprint: request.frame.fingerprint,
      pointOfInterestCount: pointsOfInterest.length,
      pointOfInterestObservationIds: pointsOfInterest.map(
        (point) => point.observationId
      ),
    },
  });

  return { observation, evidence };
}

module.exports = { evaluate };
