async function evaluate({ request }) {
  const highRisk = request.intent === 'guard';

  return {
    layer: 0,
    policyVersion: 'mvp-local-0.1',
    captureAllowed: true,
    rawFrameRetention: 'none',
    pointOfInterestDiscovery: {
      enabled: true,
      maximumVisibleRegions: 12,
      productUiExcluded: true,
      rawPixelsLeaveRenderer: false,
      semanticIdentityAllowed: false,
    },
    assuranceRequired: highRisk ? 'A1' : 'A0',
    requiredClaims: highRisk
      ? ['content_identity', 'integrity', 'source_identity', 'intent_consent']
      : ['content_identity'],
    invokeLivePresence: false,
    invokeActionBinding: highRisk,
  };
}

module.exports = { evaluate };
