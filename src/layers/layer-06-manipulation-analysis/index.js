const { CLAIMS, createEvidence } = require('../../contracts');
const lightingConsistency = require('./layer-06a-lighting-consistency');
const facialMappingConsistency = require(
  './layer-06b-facial-mapping-consistency'
);
const syntheticMediaDetection = require(
  './layer-06c-synthetic-media-detection'
);
const hairBoundaryConsistency = require(
  './layer-06d-hair-boundary-consistency'
);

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

  const lightingEvidence = await lightingConsistency.evaluate(context);
  const facialMappingEvidence = await facialMappingConsistency.evaluate(context);
  const syntheticMediaEvidence = await syntheticMediaDetection.evaluate(context);
  const hairBoundaryEvidence = await hairBoundaryConsistency.evaluate(context);
  return [
    telemetryEvidence,
    lightingEvidence,
    facialMappingEvidence,
    syntheticMediaEvidence,
    hairBoundaryEvidence,
  ];
}

module.exports = { evaluate };
