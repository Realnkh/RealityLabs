const { CLAIMS, createEvidence } = require('../../contracts');

// A window title and a file name are both labels the system was handed. Neither
// is an authenticated publisher, signer, or person, and this layer must not let
// either read as one.

async function evaluate({ observation, normalized }) {
  const isFile = normalized.modality === 'file_asset';

  return createEvidence({
    observationId: observation.observationId,
    layer: 5,
    claim: CLAIMS.SOURCE_IDENTITY,
    method: isFile ? 'file_name_label' : 'capture_source_label',
    result: isFile ? 'file_name_only' : 'display_label_only',
    evidenceClass: 'insufficient',
    confidence: null,
    scope: observation.sourceName,
    timestamp: observation.observedAt,
    limitations: isFile
      ? [
          'A file name is chosen by whoever last saved the file and identifies nobody.',
          'Signer identity requires the provenance and credential path in Layer 3, which has no validator connected.',
        ]
      : [
          'A window or screen label is not an authenticated publisher or person.',
          'A browser, credential, or platform adapter is required.',
        ],
  });
}

module.exports = { evaluate };
