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
const { buildTrace, createTracer } = require('./trace');

async function runValidationSession(request, options = {}) {
  const tracer = createTracer({ enabled: Boolean(options.trace) });
  const startedAt = Date.now();

  const policy = await tracer.stage('layer-00', () => layer00.evaluate({ request }));
  const { observation, evidence: scopeEvidence } = await tracer.stage(
    'layer-01',
    () => layer01.evaluate({ request, policy })
  );
  const acquisition = await tracer.stage('layer-02', () =>
    layer02.evaluate({ request, observation, policy })
  );

  const providerContext = {
    request,
    policy,
    observation,
    normalized: acquisition.normalized,
    // Layers read the tracer as plain context data; they never import it.
    tracer,
  };
  const contextAnalysis = request.contextAnalysis
    ? {
        ...request.contextAnalysis,
        observationId: observation.observationId,
      }
    : null;

  const providerEvidence = await Promise.all([
    tracer.stage('layer-03', () => layer03.evaluate(providerContext)),
    tracer.stage('layer-04', () => layer04.evaluate(providerContext)),
    tracer.stage('layer-05', () => layer05.evaluate(providerContext)),
    tracer.stage('layer-06', () => layer06.evaluate(providerContext)),
    tracer.stage('layer-07', () =>
      layer07.evaluate({ ...providerContext, contextAnalysis })
    ),
    tracer.stage('layer-08', () => layer08.evaluate(providerContext)),
    tracer.stage('layer-09', () => layer09.evaluate(providerContext)),
  ]);

  const evidence = [scopeEvidence, ...providerEvidence.flat()];
  const assessments = await tracer.stage('layer-10', () =>
    layer10.evaluate({
      request,
      policy,
      observation,
      evidence,
    })
  );
  const response = await tracer.stage('layer-11', () =>
    layer11.evaluate({
      request,
      policy,
      observation,
      evidence,
      assessments,
    })
  );

  const result = {
    sessionId: observation.observationId,
    observedAt: observation.observedAt,
    assuranceLevel: observation.assuranceLevel,
    pointsOfInterest: observation.pointsOfInterest,
    assessments,
    response,
    diagnostics: acquisition.diagnostics,
  };

  if (tracer.enabled) {
    result.trace = buildTrace({
      tracer,
      request,
      policy,
      observation,
      normalized: acquisition.normalized,
      evidence,
      assessments,
      response,
      startedAt,
    });
  }

  return result;
}

module.exports = { runValidationSession };
