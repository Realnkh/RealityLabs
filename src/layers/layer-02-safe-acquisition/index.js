async function evaluate({ request, observation }) {
  const hasValidDimensions =
    Number.isFinite(request.frame.width) &&
    Number.isFinite(request.frame.height) &&
    request.frame.width > 0 &&
    request.frame.height > 0;

  return {
    layer: 2,
    observationId: observation.observationId,
    normalized: {
      modality: 'screen_frame_summary',
      hasValidDimensions,
      width: request.frame.width,
      height: request.frame.height,
      fingerprint: request.frame.fingerprint,
      previousFingerprint: request.frame.previousFingerprint,
      lumaMean: request.frame.lumaMean,
      lumaVariance: request.frame.lumaVariance,
      edgeDensity: request.frame.edgeDensity,
      lightingConsistencyAnalysis: request.lightingConsistencyAnalysis
        ? {
            ...request.lightingConsistencyAnalysis,
            observationId: observation.observationId,
          }
        : null,
      facialMappingAnalysis: request.facialMappingAnalysis
        ? {
            ...request.facialMappingAnalysis,
            observationId: observation.observationId,
          }
        : null,
      syntheticMediaAnalysis: request.syntheticMediaAnalysis
        ? {
            ...request.syntheticMediaAnalysis,
            observationId: observation.observationId,
          }
        : null,
      processingProfileAnalysis: request.processingProfileAnalysis
        ? {
            ...request.processingProfileAnalysis,
            observationId: observation.observationId,
          }
        : null,
      compositeBoundaryAnalysis: request.compositeBoundaryAnalysis
        ? {
            ...request.compositeBoundaryAnalysis,
            observationId: observation.observationId,
          }
        : null,
      rawFrameTransferredToMainProcess: false,
      rawFrameRetained: false,
    },
    diagnostics: hasValidDimensions ? [] : ['Frame dimensions are invalid.'],
  };
}

module.exports = { evaluate };
