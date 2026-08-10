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

// The orchestrator may inject a tracer as plain context data so the monitor can
// time each subprovider separately. Without one, the subprovider simply runs.
function stageRunner(context) {
  return (id, run) => (context.tracer ? context.tracer.stage(id, run) : run());
}

// Layer 6's own record describes what it measured directly, separately from the
// subproviders. A file carries no decoded pixels through this pipeline, so there
// is no telemetry to report — which is a different fact from telemetry that was
// taken and found unremarkable.
function telemetryFor({ observation, normalized }) {
  if (normalized.modality === 'file_asset') {
    return createEvidence({
      observationId: observation.observationId,
      layer: 6,
      claim: CLAIMS.MANIPULATION,
      method: 'local_visual_telemetry',
      result: 'no_decoded_pixels_in_pipeline',
      evidenceClass: 'insufficient',
      confidence: null,
      assuranceLevel: 'A1',
      scope: `Exact bytes of ${observation.sourceName}`,
      timestamp: observation.observedAt,
      limitations: [
        'The asset was bound by digest and never decoded, so no visual measurement was taken.',
        'No forensic vision model is connected in this MVP.',
      ],
      details: {
        pixelsDecoded: false,
      },
    });
  }

  return createEvidence({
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
}

async function evaluate(context) {
  const { observation, normalized } = context;
  const stage = stageRunner(context);
  const telemetryEvidence = telemetryFor({ observation, normalized });

  // Layer 6 owns the envelope so that 6A and 6B never import 6D. Each envelope
  // is derived from the profile alone and injected through the shared context.
  const envelopeFor = (consumer) =>
    processingEnvelopeFor({
      profile: normalized?.processingProfileAnalysis,
      observation,
      consumer,
    });

  const lightingEvidence = await stage('layer-06a', () =>
    lightingConsistency.evaluate({
      ...context,
      processingEnvelope: envelopeFor('lighting_consistency'),
    })
  );
  const facialMappingEvidence = await stage('layer-06b', () =>
    facialMappingConsistency.evaluate({
      ...context,
      processingEnvelope: envelopeFor('facial_mapping'),
    })
  );
  const syntheticMediaEvidence = await stage('layer-06c', () =>
    syntheticMediaDetection.evaluate(context)
  );
  const processingProfileEvidence = await stage('layer-06d', () =>
    processingProfile.evaluate(context)
  );
  const compositeBoundaryEvidence = await stage('layer-06e', () =>
    compositeBoundaryConsistency.evaluate(context)
  );
  const perioralCouplingEvidence = await stage('layer-06f', () =>
    perioralCoupling.evaluate({
      ...context,
      processingEnvelope: envelopeFor('perioral_coupling'),
    })
  );
  const periocularCouplingEvidence = await stage('layer-06g', () =>
    periocularCoupling.evaluate({
      ...context,
      processingEnvelope: envelopeFor('periocular_coupling'),
    })
  );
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
