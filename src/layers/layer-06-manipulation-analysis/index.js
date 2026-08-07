const { CLAIMS, createEvidence } = require('../../contracts');
const lightingConsistency = require('./layer-06a-lighting-consistency');
const facialMappingConsistency = require(
  './layer-06b-facial-mapping-consistency'
);
const syntheticMediaDetection = require(
  './layer-06c-synthetic-media-detection'
);
const processingProfile = require('./layer-06d-processing-profile');
const {
  processingEnvelopeFor,
} = require('./layer-06d-processing-profile/model-result');
const compositeBoundaryConsistency = require(
  './layer-06e-composite-boundary-consistency'
);
const perioralCoupling = require('./layer-06f-perioral-coupling');
const periocularCoupling = require('./layer-06g-periocular-coupling');

async function evaluate(context) {
  const { observation, normalized } = context;
  const telemetryEvidence = createEvidence({
    observationId: observation.observationId,
    layer: 6,
    claim: CLAIMS.MANIPULATION,
    method: 'local_visual_telemetry',
    result: 'forensic_model_not_connected',
    evidenceClass: 'insufficient',
    confidence: null,
    scope: 'Current downsampled screen frame',
    limitations: [
      'Brightness, variance, and edge measurements are diagnostics, not deepfake detection.',
      'No forensic vision model is connected in this MVP.',
    ],
    details: {
      lumaMean: normalized.lumaMean,
      lumaVariance: normalized.lumaVariance,
      edgeDensity: normalized.edgeDensity,
    },
  });

  // Layer 6 owns the envelope so that 6A and 6B never import 6D. Each envelope
  // is derived from the profile alone and injected through the shared context.
  const envelopeFor = (consumer) =>
    processingEnvelopeFor({
      profile: normalized?.processingProfileAnalysis,
      observation,
      consumer,
    });

  const lightingEvidence = await lightingConsistency.evaluate({
    ...context,
    processingEnvelope: envelopeFor('lighting_consistency'),
  });
  const facialMappingEvidence = await facialMappingConsistency.evaluate({
    ...context,
    processingEnvelope: envelopeFor('facial_mapping'),
  });
  const syntheticMediaEvidence = await syntheticMediaDetection.evaluate(context);
  const processingProfileEvidence = await processingProfile.evaluate(context);
  const compositeBoundaryEvidence = await compositeBoundaryConsistency.evaluate(
    context
  );
  const perioralCouplingEvidence = await perioralCoupling.evaluate({
    ...context,
    processingEnvelope: envelopeFor('perioral_coupling'),
  });
  const periocularCouplingEvidence = await periocularCoupling.evaluate({
    ...context,
    processingEnvelope: envelopeFor('periocular_coupling'),
  });
  return [
    telemetryEvidence,
    lightingEvidence,
    facialMappingEvidence,
    syntheticMediaEvidence,
    processingProfileEvidence,
    compositeBoundaryEvidence,
    perioralCouplingEvidence,
    periocularCouplingEvidence,
  ];
}

module.exports = { evaluate };
