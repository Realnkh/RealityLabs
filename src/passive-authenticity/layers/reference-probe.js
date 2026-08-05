// The wiring proof. NOT one of the nineteen specified layers.
//
// This exists so the interface, registry, duration gate, and fusion can be
// exercised end to end before any real measurement is implemented. It measures
// nothing about authenticity and must never contribute to a verdict in
// production: it abstains unless a caller explicitly hands it a value, which
// only tests do.
//
// Delete it once two or more real layers are registered.

const { COLUMN } = require('../columns');
const { createLayerResult, abstain, ABSTAIN } = require('../layer-result');

const reference_probe = {
  layerName: 'reference_probe',
  column: COLUMN.ARTIFACTS,
  minDurationS: 0,
  minBitrateKbps: 0,
  runsClientSide: true,
  needsAudio: false,

  selfCheck() {
    // No dependencies and no reference data, so nothing can be missing.
  },

  run(clip) {
    const started = Date.now();

    // Production path: this layer has no measurement to make.
    const injected = clip.uploadMetadata?.referenceProbe;
    if (!injected || !Number.isFinite(injected.anomaly)) {
      return abstain({
        layerName: this.layerName,
        column: this.column,
        reason: ABSTAIN.NOT_IMPLEMENTED,
        latencyMs: Date.now() - started,
        evidence: {
          note: 'wiring probe only; measures nothing about authenticity',
          durationS: clip.durationS,
          bitrateKbps: clip.bitrateKbps,
        },
      });
    }

    return createLayerResult({
      layerName: this.layerName,
      column: this.column,
      anomaly: injected.anomaly,
      confidence: Number.isFinite(injected.confidence) ? injected.confidence : 1,
      latencyMs: Date.now() - started,
      evidence: {
        note: 'value injected by a test; not a measurement',
        durationS: clip.durationS,
        bitrateKbps: clip.bitrateKbps,
      },
    });
  },
};

module.exports = { reference_probe };
