const layer00 = require('../layers/layer-00-governance-policy');
const layer01 = require('../layers/layer-01-content-scope');
const layer02 = require('../layers/layer-02-safe-acquisition');
const layer03 = require('../layers/layer-03-provenance');
const layer04 = require('../layers/layer-04-integrity-freshness');
const layer05 = require('../layers/layer-05-source-identity');
const layer06 = require('../layers/layer-06-manipulation-analysis');
const layer07 = require('../layers/layer-07-context-corroboration');
const layer08 = require('../layers/layer-08-live-presence');
const layer09 = require('../layers/layer-09-intent-action-binding');
const layer10 = require('../layers/layer-10-evidence-fusion');
const layer11 = require('../layers/layer-11-response-audit');

async function runValidationSession(request) {
  const policy = await layer00.evaluate({ request });
  const { observation, evidence: scopeEvidence } = await layer01.evaluate({
    request,
    policy,
  });
  const acquisition = await layer02.evaluate({
    request,
    observation,
    policy,
  });

  const providerContext = {
    request,
    policy,
    observation,
    normalized: acquisition.normalized,
  };
  const contextAnalysis = request.contextAnalysis
    ? {
        ...request.contextAnalysis,
        observationId: observation.observationId,
      }
    : null;

  const providerEvidence = await Promise.all([
    layer03.evaluate(providerContext),
    layer04.evaluate(providerContext),
    layer05.evaluate(providerContext),
    layer06.evaluate(providerContext),
    layer07.evaluate({
      ...providerContext,
      contextAnalysis,
    }),
    layer08.evaluate(providerContext),
    layer09.evaluate(providerContext),
  ]);

  const evidence = [scopeEvidence, ...providerEvidence.flat()];
  const assessments = await layer10.evaluate({
    request,
    policy,
    observation,
    evidence,
  });
  const response = await layer11.evaluate({
    request,
    policy,
    observation,
    evidence,
    assessments,
  });

  return {
    sessionId: observation.observationId,
    observedAt: observation.observedAt,
    assuranceLevel: observation.assuranceLevel,
    pointsOfInterest: observation.pointsOfInterest,
    assessments,
    response,
    diagnostics: acquisition.diagnostics,
  };
}

module.exports = { runValidationSession };
