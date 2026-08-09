// Layer 2 normalizes an observation into the shape the evidence providers read,
// and attaches the authoritative observation id to every model result so the
// Layer 6 subproviders can check their binding.
//
// The two acquisition paths produce genuinely different evidence. A screen frame
// carries visual telemetry and no bytes; a file carries bytes and no decoded
// pixels. Neither shape is padded out with placeholder values for the other's
// fields — an absent measurement is reported as absent.

// Every model result is stamped with the authoritative observation id here.
// Layer 2 is the only place that does this, which is what makes the
// subproviders' binding check meaningful.
function bindAnalyses(request, observationId) {
  const bind = (analysis) =>
    analysis ? { ...analysis, observationId } : null;

  return {
    lightingConsistencyAnalysis: bind(request.lightingConsistencyAnalysis),
    facialMappingAnalysis: bind(request.facialMappingAnalysis),
    syntheticMediaAnalysis: bind(request.syntheticMediaAnalysis),
    processingProfileAnalysis: bind(request.processingProfileAnalysis),
    compositeBoundaryAnalysis: bind(request.compositeBoundaryAnalysis),
  };
}

function normalizeFrame({ request, observation }) {
  const hasValidDimensions =
    Number.isFinite(request.frame.width) &&
    Number.isFinite(request.frame.height) &&
    request.frame.width > 0 &&
    request.frame.height > 0;

  return {
    normalized: {
      modality: 'screen_frame_summary',
      bindingClass: observation.bindingClass,
      hasValidDimensions,
      width: request.frame.width,
      height: request.frame.height,
      fingerprint: request.frame.fingerprint,
      previousFingerprint: request.frame.previousFingerprint,
      // Sensor readings only. Layer 4 owns what a distance between them means.
      perceptualHash: request.frame.perceptualHash || null,
      recentPerceptualHashes: Array.isArray(request.frame.recentPerceptualHashes)
        ? request.frame.recentPerceptualHashes
        : [],
      lumaMean: request.frame.lumaMean,
      lumaVariance: request.frame.lumaVariance,
      edgeDensity: request.frame.edgeDensity,
      asset: null,
      ...bindAnalyses(request, observation.observationId),
      rawFrameTransferredToMainProcess: false,
      rawFrameRetained: false,
    },
    diagnostics: hasValidDimensions ? [] : ['Frame dimensions are invalid.'],
  };
}

function normalizeAsset({ request, observation }) {
  const asset = request.asset;
  const diagnostics = [];
  if (!asset.container) {
    diagnostics.push('The container format was not recognised from the bytes.');
  }
  if (asset.byteLength === 0) {
    diagnostics.push('The file is empty.');
  }

  return {
    normalized: {
      modality: 'file_asset',
      bindingClass: observation.bindingClass,
      // A file carries no decoded pixels through this pipeline, so the visual
      // telemetry fields are null rather than zero. Zero is a measurement.
      hasValidDimensions: false,
      width: null,
      height: null,
      fingerprint: asset.digest,
      previousFingerprint: '',
      // A file is inspected once; there is no sample-to-sample continuity.
      perceptualHash: null,
      recentPerceptualHashes: [],
      lumaMean: null,
      lumaVariance: null,
      edgeDensity: null,
      asset: {
        digest: asset.digest,
        digestAlgorithm: asset.digestAlgorithm,
        byteLength: asset.byteLength,
        container: asset.container,
        containerLabel: asset.containerLabel,
        contentModality: asset.modality,
        declaredExtension: asset.declaredExtension,
        declaredContainer: asset.declaredContainer,
        containerMatchesExtension: asset.containerMatchesExtension,
        expectedDigest: asset.expectedDigest || null,
      },
      ...bindAnalyses(request, observation.observationId),
      rawFrameTransferredToMainProcess: false,
      rawFrameRetained: false,
    },
    diagnostics,
  };
}

async function evaluate({ request, observation }) {
  const { normalized, diagnostics } =
    observation.modality === 'file_asset'
      ? normalizeAsset({ request, observation })
      : normalizeFrame({ request, observation });

  return {
    layer: 2,
    observationId: observation.observationId,
    normalized,
    diagnostics,
  };
}

module.exports = { evaluate };
