// Probe observations for the pipeline monitor.
//
// A probe is a synthetic request that never touches the screen. It exists so the
// monitor can show how the pipeline behaves on inputs that are hard to produce
// on demand — a stale model result, a result bound to the wrong frame, a
// negative result that must not become proof of authenticity.
//
// Probes are always labelled as probes. They are inspected in the monitor, and
// they are never presented to the user as an observation of real content.

const { randomBytes, randomUUID } = require('node:crypto');
const { describeAsset, normalizeAsset } = require('../adapters/file-inspect');

const PROBE_SCENARIOS = Object.freeze([
  Object.freeze({
    id: 'baseline',
    name: 'No providers connected',
    summary:
      'Every forensic provider is absent. Manipulation must stay unresolved, and every record must read insufficient.',
  }),
  Object.freeze({
    id: 'clean_negatives',
    name: 'All tests come back negative',
    summary:
      '6A, 6B, and 6C each report no signal detected. Manipulation must still not be supported — a negative test is not proof of authenticity.',
  }),
  Object.freeze({
    id: 'lighting_anomaly',
    name: '6A reports an illumination anomaly',
    summary:
      'A bound, fresh lighting result raises a probabilistic positive, so fusion moves manipulation to suspicious.',
  }),
  Object.freeze({
    id: 'synthetic_detected',
    name: '6C reports a synthetic signal',
    summary:
      'A bound, fresh synthetic-media result raises a probabilistic positive without asserting the content is fake.',
  }),
  Object.freeze({
    id: 'binding_failed',
    name: '6C result bound to another frame',
    summary:
      'The fingerprint does not match this observation, so the result is rejected outright rather than downweighted.',
  }),
  Object.freeze({
    id: 'stale_result',
    name: '6C result outside the freshness window',
    summary:
      'The result is 30s old against a 10s window, so it is rejected and reported as insufficient with no confidence.',
  }),
  Object.freeze({
    id: 'envelope_blocked',
    name: '6D processing blocks the 6A test',
    summary:
      'Heavy tone mapping means illumination cannot be separated from the applied processing, so 6A returns out of envelope instead of a negative.',
  }),
  Object.freeze({
    id: 'file_bound',
    name: 'File bound by digest',
    summary:
      'The file path binds exact bytes at A1 instead of a perceptual fingerprint. With no reference digest, integrity stays unresolved rather than passing.',
  }),
  Object.freeze({
    id: 'file_digest_mismatch',
    name: 'File differs from its reference digest',
    summary:
      'A cryptographic comparison fails, which decisively disputes integrity within its scope — the first determinate negative the pipeline can produce.',
  }),
  Object.freeze({
    id: 'file_container_mismatch',
    name: 'File bytes contradict the declared extension',
    summary:
      'The name claims JPEG and the bytes are a PDF. Layer 4 records a contradiction; it does not call the file malicious.',
  }),
]);

// Minimal container headers. A probe needs only enough bytes for the adapter to
// sniff a format and produce a stable digest.
const PROBE_BYTES = Object.freeze({
  png: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]),
  pdf: Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]),
});

// The probe's single region. Model results reference it exactly as a renderer
// would, so the monitor shows region-scoped records rather than a bare frame.
const PROBE_REGION_ID = 'candidate-1';

const FILE_SCENARIOS = Object.freeze([
  'file_bound',
  'file_digest_mismatch',
  'file_container_mismatch',
]);

const SCENARIO_IDS = Object.freeze(
  PROBE_SCENARIOS.map((scenario) => scenario.id)
);

function lightingResult({ fingerprint, sampledAt, status }) {
  return {
    testedPointOfInterestId: PROBE_REGION_ID,
    status,
    frameFingerprint: fingerprint,
    sampledAt,
    confidence: status === 'anomaly_detected' ? 0.81 : 0.74,
    testedScope: 'Probe region · synthetic input',
    model: {
      name: 'probe-lighting-model',
      version: '0.0.0-probe',
    },
    findings: [],
  };
}

function facialMappingResult({ fingerprint, sampledAt, status }) {
  return {
    testedPointOfInterestId: PROBE_REGION_ID,
    status,
    frameFingerprint: fingerprint,
    sampledAt,
    confidence: 0.77,
    testedScope: 'Probe face track · synthetic input',
    model: {
      name: 'probe-face-map-model',
      version: '0.0.0-probe',
    },
    findings: [],
    faces: [],
    temporalWindow: { frameCount: 12, durationMs: 800 },
    metrics: {
      landmarkTopologyConsistency: 0.82,
      temporalGeometryConsistency: 0.79,
      modelAnomalyProbability: 0.23,
      evidenceSufficiency: 0.86,
    },
  };
}

function syntheticMediaResult({ fingerprint, sampledAt, status }) {
  const detected = status === 'synthetic_signal_detected';
  return {
    testedPointOfInterestId: PROBE_REGION_ID,
    status,
    frameFingerprint: fingerprint,
    sampledAt,
    confidence: detected ? 0.88 : 0.71,
    testedScope: 'Probe region · synthetic input',
    contentType: 'still_image',
    model: {
      name: 'probe-synthetic-detector',
      version: '0.0.0-probe',
      trainingDatasetVersion: 'probe-set',
      calibrationVersion: 'probe-calibration',
    },
    testedManipulationTypes: ['fully_synthetic', 'face_swap'],
    findings: [],
    metrics: {
      syntheticProbability: detected ? 0.88 : 0.12,
      evidenceSufficiency: 0.9,
      distributionShiftScore: 0.14,
      patchCoverage: 0.78,
    },
  };
}

function processingProfileResult({ fingerprint, sampledAt }) {
  return {
    testedPointOfInterestId: PROBE_REGION_ID,
    status: 'localized_processing_detected',
    frameFingerprint: fingerprint,
    sampledAt,
    confidence: 0.8,
    testedScope: 'Probe region · synthetic input',
    model: {
      name: 'probe-processing-profiler',
      version: '0.0.0-probe',
    },
    signatures: [
      { type: 'tone_mapping', magnitude: 0.86, coverage: 0.9 },
      { type: 'color_grading', magnitude: 0.72, coverage: 0.85 },
    ],
    findings: [],
    metrics: {
      globalUniformity: 0.22,
      localDeviation: 0.81,
      evidenceSufficiency: 0.88,
    },
  };
}

// The file scenarios exercise the second acquisition path. They build an asset
// through the same adapter the real handler uses, so the monitor shows the
// pipeline as it actually runs rather than a hand-written fixture.
function buildFileProbeRequest({ scenario, now }) {
  const isContainerMismatch = scenario === 'file_container_mismatch';
  const fileName = isContainerMismatch ? 'invoice.jpg' : 'probe-sample.png';
  const asset = normalizeAsset(
    describeAsset({
      bytes: isContainerMismatch ? PROBE_BYTES.pdf : PROBE_BYTES.png,
      fileName,
      sampledAt: now,
    })
  );

  if (scenario === 'file_digest_mismatch') {
    asset.expectedDigest = randomBytes(32).toString('hex');
  }

  return {
    scenario,
    request: {
      intent: 'inspect',
      source: {
        id: `probe:${randomUUID()}`,
        name: `Probe · ${fileName} (no file was read)`,
      },
      asset,
      pointsOfInterest: [],
      lightingConsistencyAnalysis: null,
      facialMappingAnalysis: null,
      syntheticMediaAnalysis: null,
      processingProfileAnalysis: null,
    },
  };
}

function buildProbeRequest({
  scenario = 'baseline',
  intent = 'monitor',
  now = Date.now(),
} = {}) {
  const selected = SCENARIO_IDS.includes(scenario) ? scenario : 'baseline';
  if (FILE_SCENARIOS.includes(selected)) {
    return buildFileProbeRequest({ scenario: selected, now });
  }

  const fingerprint = randomBytes(32).toString('hex');
  const request = {
    intent: ['inspect', 'monitor', 'guard'].includes(intent) ? intent : 'monitor',
    source: {
      id: `probe:${randomUUID()}`,
      name: `Probe · ${selected} (no capture)`,
    },
    frame: {
      width: 1280,
      height: 720,
      sampledAt: now,
      fingerprint,
      previousFingerprint: '',
      lumaMean: 118.6,
      lumaVariance: 764.3,
      edgeDensity: 0.21,
    },
    pointsOfInterest: [
      {
        clientDetectionId: PROBE_REGION_ID,
        kind: 'candidate_content_region',
        label: 'Probe region',
        confidence: 0.7,
        visibleFraction: 1,
        discoveryMethod: 'probe_fixture',
        bounds: { x: 0.15, y: 0.2, width: 0.5, height: 0.45 },
      },
    ],
    lightingConsistencyAnalysis: null,
    facialMappingAnalysis: null,
    syntheticMediaAnalysis: null,
    processingProfileAnalysis: null,
  };

  if (selected === 'clean_negatives') {
    request.lightingConsistencyAnalysis = lightingResult({
      fingerprint,
      sampledAt: now,
      status: 'no_anomaly_detected',
    });
    request.facialMappingAnalysis = facialMappingResult({
      fingerprint,
      sampledAt: now,
      status: 'no_anomaly_detected',
    });
    request.syntheticMediaAnalysis = syntheticMediaResult({
      fingerprint,
      sampledAt: now,
      status: 'no_synthetic_signal_detected',
    });
  }

  if (selected === 'lighting_anomaly') {
    request.lightingConsistencyAnalysis = lightingResult({
      fingerprint,
      sampledAt: now,
      status: 'anomaly_detected',
    });
  }

  if (selected === 'synthetic_detected') {
    request.syntheticMediaAnalysis = syntheticMediaResult({
      fingerprint,
      sampledAt: now,
      status: 'synthetic_signal_detected',
    });
  }

  if (selected === 'binding_failed') {
    request.syntheticMediaAnalysis = syntheticMediaResult({
      fingerprint: randomBytes(32).toString('hex'),
      sampledAt: now,
      status: 'synthetic_signal_detected',
    });
  }

  if (selected === 'stale_result') {
    request.syntheticMediaAnalysis = syntheticMediaResult({
      fingerprint,
      sampledAt: now - 30_000,
      status: 'synthetic_signal_detected',
    });
  }

  if (selected === 'envelope_blocked') {
    request.processingProfileAnalysis = processingProfileResult({
      fingerprint,
      sampledAt: now,
    });
    request.lightingConsistencyAnalysis = lightingResult({
      fingerprint,
      sampledAt: now,
      status: 'no_anomaly_detected',
    });
  }

  return { scenario: selected, request };
}

module.exports = {
  PROBE_SCENARIOS,
  SCENARIO_IDS,
  buildProbeRequest,
};
