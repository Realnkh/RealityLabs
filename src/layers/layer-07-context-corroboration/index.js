const { CLAIMS, createEvidence } = require('../../contracts');
const {
  CONTEXT_ANALYSIS_STATUS,
  CONTEXT_CLAIM_STATUS,
  normalizeContextAnalysisResult,
} = require('./context-result');

const RESULT_FRESHNESS_MS = 120_000;

const BASE_LIMITATIONS = Object.freeze([
  'Corroboration can reproduce errors from a shared upstream source.',
  'Search coverage is incomplete and can omit relevant primary evidence.',
  'A context match does not establish that media is unedited or naturally generated.',
  'Observed screen content is untrusted data and is never treated as instructions.',
]);

function hasAuthoritativeCitation(claim, relation) {
  return claim.citations.some(
    (citation) =>
      ['primary_record', 'official_statement'].includes(
        citation.sourceType
      ) && citation.relation === relation
  );
}

function classificationFor(claim) {
  if (claim.status === CONTEXT_CLAIM_STATUS.CORROBORATED) {
    const authoritative =
      claim.verificationLevel === 'authoritative_record' &&
      hasAuthoritativeCitation(claim, 'supports');
    return {
      result: 'context_claim_corroborated',
      evidenceClass: authoritative
        ? 'determinate_positive'
        : 'probabilistic_negative',
      evidenceDirection: 'supports_context',
    };
  }

  if (claim.status === CONTEXT_CLAIM_STATUS.CONTRADICTED) {
    const authoritative =
      claim.verificationLevel === 'authoritative_record' &&
      hasAuthoritativeCitation(claim, 'contradicts');
    return {
      result: 'context_claim_contradicted',
      evidenceClass: authoritative
        ? 'determinate_negative'
        : 'probabilistic_positive',
      evidenceDirection: 'contradicts_context',
    };
  }

  if (claim.status === CONTEXT_CLAIM_STATUS.MIXED) {
    return {
      result: 'mixed_context_evidence',
      evidenceClass: 'probabilistic_positive',
      evidenceDirection: 'mixed',
    };
  }

  if (claim.status === CONTEXT_CLAIM_STATUS.OUT_OF_SCOPE) {
    return {
      result: 'context_claim_out_of_scope',
      evidenceClass: 'out_of_scope',
      evidenceDirection: 'none',
    };
  }

  return {
    result: 'insufficient_context_evidence',
    evidenceClass: 'insufficient',
    evidenceDirection: 'none',
  };
}

function providerEvidence({
  observation,
  analysis,
  result,
  evidenceClass = 'insufficient',
  limitation,
  providerStatus,
}) {
  return createEvidence({
    observationId: observation.observationId,
    layer: 7,
    claim: CLAIMS.CONTEXT,
    method: 'context_corroboration_provider',
    result,
    evidenceClass,
    confidence: null,
    scope:
      analysis?.testedScope ||
      'Claims visible in the current rendered screen observation',
    source: analysis ? 'context_provider' : 'local',
    timestamp: analysis?.sampledAt || observation.observedAt,
    freshnessMs: RESULT_FRESHNESS_MS,
    limitations: [...BASE_LIMITATIONS, limitation],
    verifierVersion: analysis?.provider?.version || '0.1.0',
    details: {
      providerName: analysis?.provider?.name || null,
      providerStatus,
      rawClaimTextRetained: false,
      rawSourceContentRetained: false,
    },
  });
}

function invalidClaimEvidence(observation, analysis, claim, limitation) {
  return createEvidence({
    observationId: observation.observationId,
    layer: 7,
    claim: CLAIMS.CONTEXT,
    method: 'context_corroboration_provider',
    result: 'context_claim_result_invalid',
    evidenceClass: 'insufficient',
    confidence: null,
    scope: analysis.testedScope,
    source: 'context_provider',
    timestamp: analysis.sampledAt,
    freshnessMs: RESULT_FRESHNESS_MS,
    independenceGroup: `context_claim:${claim.claimDigest || claim.claimId}`,
    limitations: [...BASE_LIMITATIONS, ...analysis.limitations, limitation],
    verifierVersion: analysis.provider.version,
    details: {
      providerName: analysis.provider.name,
      providerStatus: 'invalid_claim',
      claimId: claim.claimId || null,
      claimDigest: claim.claimDigest || null,
      claimType: claim.claimType,
      rawClaimTextRetained: false,
      rawSourceContentRetained: false,
    },
  });
}

function claimEvidence(observation, analysis, claim) {
  const applicable = [
    CONTEXT_CLAIM_STATUS.CORROBORATED,
    CONTEXT_CLAIM_STATUS.CONTRADICTED,
    CONTEXT_CLAIM_STATUS.MIXED,
  ].includes(claim.status);

  if (applicable && claim.confidence === null) {
    return invalidClaimEvidence(
      observation,
      analysis,
      claim,
      'The applicable claim result did not include a finite confidence value.'
    );
  }

  if (applicable && !claim.claimDigest) {
    return invalidClaimEvidence(
      observation,
      analysis,
      claim,
      'The applicable claim result was not bound to a claim digest.'
    );
  }

  if (applicable && claim.sourceChains.length === 0) {
    return invalidClaimEvidence(
      observation,
      analysis,
      claim,
      'The applicable claim result did not identify an independent source chain.'
    );
  }

  if (
    applicable &&
    claim.verificationLevel === 'independent_sources' &&
    claim.sourceChains.length < 2
  ) {
    return invalidClaimEvidence(
      observation,
      analysis,
      claim,
      'The result claimed independent corroboration but identified fewer than two source chains.'
    );
  }

  const authoritativeRelation =
    claim.status === CONTEXT_CLAIM_STATUS.CORROBORATED
      ? 'supports'
      : claim.status === CONTEXT_CLAIM_STATUS.CONTRADICTED
        ? 'contradicts'
        : null;
  if (
    applicable &&
    claim.verificationLevel === 'authoritative_record' &&
    authoritativeRelation &&
    !hasAuthoritativeCitation(claim, authoritativeRelation)
  ) {
    return invalidClaimEvidence(
      observation,
      analysis,
      claim,
      'The result claimed authoritative verification without a matching primary or official citation.'
    );
  }

  const classification = classificationFor(claim);
  const repeatedChain =
    claim.citations.length > claim.sourceChains.length
      ? [
          'Multiple citations share an upstream source chain and count as one independent source.',
        ]
      : [];
  const confidence = ['insufficient', 'out_of_scope'].includes(
    classification.evidenceClass
  )
    ? null
    : claim.confidence;

  return createEvidence({
    observationId: observation.observationId,
    layer: 7,
    claim: CLAIMS.CONTEXT,
    method: 'context_corroboration_provider',
    result: classification.result,
    evidenceClass: classification.evidenceClass,
    confidence,
    scope: analysis.testedScope,
    source: 'context_provider',
    timestamp: analysis.sampledAt,
    freshnessMs: RESULT_FRESHNESS_MS,
    independenceGroup: `context_claim:${claim.claimDigest || claim.claimId}`,
    limitations: [
      ...BASE_LIMITATIONS,
      ...analysis.limitations,
      ...claim.limitations,
      ...repeatedChain,
    ],
    verifierVersion: analysis.provider.version,
    details: {
      providerName: analysis.provider.name,
      providerDatasetVersion: analysis.provider.datasetVersion,
      evidenceDirection: classification.evidenceDirection,
      claimId: claim.claimId || null,
      claimDigest: claim.claimDigest || null,
      claimSummary: claim.claimSummary || null,
      claimType: claim.claimType,
      verificationLevel: claim.verificationLevel,
      searchedSourceCount: claim.searchedSourceCount,
      independentSourceChainCount: claim.sourceChains.length,
      sourceChains: claim.sourceChains,
      citations: claim.citations,
      rawClaimTextRetained: false,
      rawSourceContentRetained: false,
    },
  });
}

async function evaluate({ observation, contextAnalysis, normalized }) {
  const analysis = normalizeContextAnalysisResult(
    contextAnalysis || normalized?.contextAnalysis
  );

  if (!analysis) {
    return [
      providerEvidence({
        observation,
        analysis: null,
        result: 'context_provider_not_connected',
        limitation:
          'No context-corroboration provider result was supplied for this observation.',
        providerStatus: 'not_connected',
      }),
    ];
  }

  const bindingValid =
    analysis.observationId === observation.observationId &&
    analysis.frameFingerprint === observation.fingerprint;
  if (!bindingValid) {
    return [
      providerEvidence({
        observation,
        analysis,
        result: 'context_analysis_binding_failed',
        limitation:
          'The provider result was not bound to the current observation and frame fingerprint.',
        providerStatus: 'binding_failed',
      }),
    ];
  }

  const resultAgeMs = analysis.sampledAt
    ? Math.abs(observation.observedAt - analysis.sampledAt)
    : Number.POSITIVE_INFINITY;
  if (resultAgeMs > RESULT_FRESHNESS_MS) {
    return [
      providerEvidence({
        observation,
        analysis,
        result: 'context_analysis_stale',
        limitation:
          'The context-corroboration result is outside the allowed freshness window.',
        providerStatus: 'stale',
      }),
    ];
  }

  if (analysis.status === CONTEXT_ANALYSIS_STATUS.OUT_OF_SCOPE) {
    return [
      providerEvidence({
        observation,
        analysis,
        result: 'context_analysis_out_of_scope',
        evidenceClass: 'out_of_scope',
        limitation:
          'The provider does not support the visible claim or content type.',
        providerStatus: 'out_of_scope',
      }),
    ];
  }

  if (
    analysis.status === CONTEXT_ANALYSIS_STATUS.INSUFFICIENT ||
    analysis.claims.length === 0
  ) {
    return [
      providerEvidence({
        observation,
        analysis,
        result: 'insufficient_context_evidence',
        limitation:
          'The provider did not return enough claim-level evidence.',
        providerStatus: 'insufficient',
      }),
    ];
  }

  return analysis.claims.map((claim) =>
    claimEvidence(observation, analysis, claim)
  );
}

module.exports = { evaluate };
