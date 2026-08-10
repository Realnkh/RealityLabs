// Observation-scoped execution trace for the layered pipeline.
//
// The tracer is injected by the orchestrator and passed to layers as plain data
// on the shared context, so no layer ever imports it. When tracing is disabled
// the no-op tracer forwards the call and records nothing, which keeps the
// monitored and unmonitored code paths identical.
//
// A trace carries stage timings plus evidence that already crossed the
// sanitization boundary. It never carries raw pixels, patches, embeddings, or
// landmarks, and it is not written to disk.

const { randomUUID } = require('node:crypto');

const STAGE_CATALOG = Object.freeze({
  'layer-00': Object.freeze({
    layer: 0,
    name: 'Governance & policy',
    group: 'gate',
    wave: 0,
    role: 'Chooses required claims and the assurance level for this intent.',
  }),
  'layer-01': Object.freeze({
    layer: 1,
    name: 'Content & scope',
    group: 'boundary',
    wave: 0,
    role: 'Binds the observation to one sampled frame fingerprint.',
  }),
  'layer-02': Object.freeze({
    layer: 2,
    name: 'Safe acquisition',
    group: 'boundary',
    wave: 0,
    role: 'Normalizes the frame summary and treats screen content as data.',
  }),
  'layer-03': Object.freeze({
    layer: 3,
    name: 'Provenance',
    group: 'provider',
    wave: 1,
    role: 'Looks for signed provenance. Owns C2PA, EXIF, and watermarks.',
  }),
  'layer-04': Object.freeze({
    layer: 4,
    name: 'Integrity & freshness',
    group: 'provider',
    wave: 1,
    role: 'Compares this frame against the previous fingerprint.',
  }),
  'layer-05': Object.freeze({
    layer: 5,
    name: 'Source identity',
    group: 'provider',
    wave: 1,
    role: 'Reports the capture-source label without asserting who published it.',
  }),
  'layer-06': Object.freeze({
    layer: 6,
    name: 'Manipulation analysis',
    group: 'provider',
    wave: 1,
    role: 'Hosts the independent 6A–6D subproviders and never merges them.',
  }),
  'layer-06a': Object.freeze({
    layer: '6A',
    name: 'Lighting consistency',
    group: 'subprovider',
    wave: 1,
    role: 'Tests illumination agreement across the tested region.',
  }),
  'layer-06b': Object.freeze({
    layer: '6B',
    name: 'Facial mapping',
    group: 'subprovider',
    wave: 1,
    role: 'Tests landmark topology and temporal geometry consistency.',
  }),
  'layer-06c': Object.freeze({
    layer: '6C',
    name: 'Synthetic media',
    group: 'subprovider',
    wave: 1,
    role: 'Tests for learned generative artifacts. Ignores provenance.',
  }),
  'layer-06d': Object.freeze({
    layer: '6D',
    name: 'Processing profile',
    group: 'subprovider',
    wave: 1,
    role: 'Tests whether processing is globally uniform or locally patched.',
  }),
  'layer-06e': Object.freeze({
    layer: '6E',
    name: 'Composite boundary',
    group: 'subprovider',
    wave: 1,
    role: 'Tests whether both sides of a blend join behave like one capture.',
  }),
  'layer-06f': Object.freeze({
    layer: '6F',
    name: 'Perioral coupling',
    group: 'subprovider',
    wave: 1,
    role: 'Tests whether mouth motion couples to the rest of the face.',
  }),
  'layer-06g': Object.freeze({
    layer: '6G',
    name: 'Periocular coupling',
    group: 'subprovider',
    wave: 1,
    role: 'Tests whether eye-region motion couples to the rest of the face.',
  }),
  'layer-07': Object.freeze({
    layer: 7,
    name: 'Context corroboration',
    group: 'provider',
    wave: 1,
    role: 'Seeks independent corroboration outside the frame.',
  }),
  'layer-08': Object.freeze({
    layer: 8,
    name: 'Live presence',
    group: 'provider',
    wave: 1,
    role: 'Routes liveness checks when policy requests them.',
  }),
  'layer-09': Object.freeze({
    layer: 9,
    name: 'Intent & action binding',
    group: 'provider',
    wave: 1,
    role: 'Binds a consequential action to a consented intent.',
  }),
  'layer-10': Object.freeze({
    layer: 10,
    name: 'Evidence fusion',
    group: 'fusion',
    wave: 2,
    role: 'The only stage allowed to fuse evidence into per-claim assessments.',
  }),
  'layer-11': Object.freeze({
    layer: 11,
    name: 'Response & audit',
    group: 'response',
    wave: 3,
    role: 'Turns assessments into an action and an unsigned local receipt.',
  }),
});

const STAGE_ORDER = Object.freeze(Object.keys(STAGE_CATALOG));

const MAX_STAGES = 64;

const NOOP_TRACER = Object.freeze({
  enabled: false,
  stage(id, run) {
    return run();
  },
  stages() {
    return [];
  },
});

function descriptorFor(id) {
  return (
    STAGE_CATALOG[id] || {
      layer: null,
      name: id,
      group: 'unknown',
      wave: 1,
      role: '',
    }
  );
}

// A stage may return a single evidence record, an array of them, or a wrapper
// such as Layer 1's { observation, evidence }. Anything else contributes no ids.
function collectEvidenceIds(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 2) return [];
  if (Array.isArray(value)) {
    return value.flatMap((item) => collectEvidenceIds(item, depth + 1));
  }
  if (typeof value.evidenceId === 'string') return [value.evidenceId];
  if (value.evidence) return collectEvidenceIds(value.evidence, depth + 1);
  return [];
}

function createTracer({ enabled = true, now = () => Date.now() } = {}) {
  if (!enabled) return NOOP_TRACER;

  const entries = [];

  async function stage(id, run) {
    if (entries.length >= MAX_STAGES) return run();

    const entry = {
      id,
      ...descriptorFor(id),
      status: 'running',
      startedAt: now(),
      endedAt: null,
      durationMs: null,
      evidenceIds: [],
      error: null,
    };
    entries.push(entry);

    try {
      const value = await run();
      entry.status = 'ok';
      entry.evidenceIds = collectEvidenceIds(value);
      return value;
    } catch (error) {
      entry.status = 'error';
      entry.error = {
        message: String(error?.message || error).slice(0, 240),
      };
      throw error;
    } finally {
      entry.endedAt = now();
      entry.durationMs = entry.endedAt - entry.startedAt;
    }
  }

  return {
    enabled: true,
    stage,
    stages() {
      const rank = (entry) => {
        const index = STAGE_ORDER.indexOf(entry.id);
        return index === -1 ? STAGE_ORDER.length : index;
      };
      return [...entries].sort((left, right) => rank(left) - rank(right));
    },
  };
}

// Stages that were never reached — because the pipeline threw earlier, or
// because a provider short-circuited — are reported as 'not_reached' rather
// than silently omitted. An absent stage and a stage that ran are different
// facts, and the monitor must be able to tell them apart.
function withUnreachedStages(stages) {
  const seen = new Set(stages.map((entry) => entry.id));
  const missing = STAGE_ORDER.filter((id) => !seen.has(id)).map((id) => ({
    id,
    ...descriptorFor(id),
    status: 'not_reached',
    startedAt: null,
    endedAt: null,
    durationMs: null,
    evidenceIds: [],
    error: null,
  }));

  return [...stages, ...missing].sort(
    (left, right) => STAGE_ORDER.indexOf(left.id) - STAGE_ORDER.indexOf(right.id)
  );
}

function buildTrace({
  tracer,
  request,
  policy,
  observation,
  normalized,
  evidence,
  assessments,
  response,
  startedAt,
  now = () => Date.now(),
}) {
  const completedAt = now();
  const stages = withUnreachedStages(tracer.stages());

  return {
    traceId: randomUUID(),
    observationId: observation?.observationId || null,
    startedAt,
    completedAt,
    durationMs: completedAt - startedAt,
    stages,
    policy: policy
      ? {
          policyVersion: policy.policyVersion,
          intent: request?.intent || null,
          assuranceRequired: policy.assuranceRequired,
          requiredClaims: policy.requiredClaims,
          invokeLivePresence: policy.invokeLivePresence,
          invokeActionBinding: policy.invokeActionBinding,
          rawFrameRetention: policy.rawFrameRetention,
        }
      : null,
    // A file observation carries no frame telemetry and a screen observation
    // carries no asset. Both blocks are always present and one is null, so the
    // monitor can tell "this path produced nothing" from "this path was absent".
    asset: normalized?.asset
      ? {
          digest: normalized.asset.digest,
          digestAlgorithm: normalized.asset.digestAlgorithm,
          byteLength: normalized.asset.byteLength,
          container: normalized.asset.container,
          containerLabel: normalized.asset.containerLabel,
          contentModality: normalized.asset.contentModality,
          declaredExtension: normalized.asset.declaredExtension,
          declaredContainer: normalized.asset.declaredContainer,
          containerMatchesExtension: normalized.asset.containerMatchesExtension,
          referenceSupplied: Boolean(normalized.asset.expectedDigest),
        }
      : null,
    frame: normalized
      ? {
          modality: normalized.modality,
          bindingClass: normalized.bindingClass,
          width: normalized.width,
          height: normalized.height,
          fingerprint: normalized.fingerprint,
          previousFingerprint: normalized.previousFingerprint,
          perceptualHash: normalized.perceptualHash,
          perceptualHistoryDepth: (normalized.recentPerceptualHashes || []).length,
          lumaMean: normalized.lumaMean,
          lumaVariance: normalized.lumaVariance,
          edgeDensity: normalized.edgeDensity,
          hasValidDimensions: normalized.hasValidDimensions,
          rawFrameTransferredToMainProcess:
            normalized.rawFrameTransferredToMainProcess,
          rawFrameRetained: normalized.rawFrameRetained,
        }
      : null,
    connectedProviders: normalized
      ? {
          lighting: Boolean(normalized.lightingConsistencyAnalysis),
          facialMapping: Boolean(normalized.facialMappingAnalysis),
          syntheticMedia: Boolean(normalized.syntheticMediaAnalysis),
          processingProfile: Boolean(normalized.processingProfileAnalysis),
        }
      : null,
    source: request?.source
      ? { id: request.source.id, name: request.source.name }
      : null,
    pointsOfInterest: (observation?.pointsOfInterest || []).map((point) => ({
      observationId: point.observationId,
      clientDetectionId: point.clientDetectionId,
      kind: point.kind,
      label: point.label,
      bounds: point.bounds,
      confidence: point.confidence,
      visibleFraction: point.visibleFraction,
      discoveryMethod: point.discoveryMethod,
    })),
    evidence: evidence || [],
    assessments: assessments || [],
    response: response || null,
  };
}

module.exports = {
  MAX_STAGES,
  NOOP_TRACER,
  STAGE_CATALOG,
  STAGE_ORDER,
  buildTrace,
  createTracer,
  withUnreachedStages,
};
