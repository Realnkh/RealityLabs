// Policy chooses what must be established before an intent is satisfied. It may
// require evidence; it must never manufacture certainty when evidence is
// unavailable, so nothing here writes or weakens an evidence record.

const REQUIRED_CLAIMS = Object.freeze({
  // Passive screen watching binds a region and claims nothing further.
  monitor: Object.freeze(['content_identity']),
  // Inspecting a file is asked precisely because the user wants to know where it
  // came from and whether it changed, so those claims are required rather than
  // optional — and they will read `unresolved` until a validator is connected.
  inspect: Object.freeze(['content_identity', 'integrity', 'provenance']),
  guard: Object.freeze([
    'content_identity',
    'integrity',
    'source_identity',
    'intent_consent',
  ]),
});

async function evaluate({ request }) {
  const intent = REQUIRED_CLAIMS[request.intent] ? request.intent : 'monitor';
  const highRisk = intent === 'guard';
  // Exact bytes are what lift an observation above A0; a rendered frame cannot
  // reach A1 no matter which intent asked for it.
  const hasAssetPath = Boolean(request.asset);

  return {
    layer: 0,
    policyVersion: 'mvp-local-0.1',
    intent,
    captureAllowed: true,
    rawFrameRetention: 'none',
    rawAssetRetention: 'none',
    pointOfInterestDiscovery: {
      enabled: true,
      maximumVisibleRegions: 12,
      productUiExcluded: true,
      rawPixelsLeaveRenderer: false,
      semanticIdentityAllowed: false,
    },
    assuranceRequired: highRisk || hasAssetPath ? 'A1' : 'A0',
    requiredClaims: [...REQUIRED_CLAIMS[intent]],
    invokeLivePresence: false,
    invokeActionBinding: highRisk,
  };
}

module.exports = { REQUIRED_CLAIMS, evaluate };
