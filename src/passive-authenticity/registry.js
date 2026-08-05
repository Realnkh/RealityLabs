// Layer registration and the duration gate.
//
// Duration is this system's entropy budget. A five-second clip physically
// cannot support a long-horizon consistency measurement, so layers declare a
// minimum and abstain below it. A consequence worth stating plainly: this
// product is structurally far stronger on long-form content -- meetings,
// interviews, streams -- than on short-form feed video. Short clips will mostly
// return NO_SIGNAL, and that is correct behaviour rather than a gap.

const { isColumn } = require('./columns');
const { abstain, ABSTAIN } = require('./layer-result');

// Duration tiers from the specification, kept as data so a test can assert
// each layer's declared minimum lands in the intended tier.
const DURATION_TIERS = Object.freeze([
  { maxS: 5, availableColumns: ['artifacts', 'composite', 'origin', 'context'] },
  { maxS: 30, availableColumns: ['artifacts', 'composite', 'origin', 'context', 'audiovisual'] },
  {
    maxS: 300,
    availableColumns: ['artifacts', 'composite', 'origin', 'context', 'audiovisual', 'temporal'],
  },
  {
    maxS: Infinity,
    availableColumns: ['artifacts', 'composite', 'origin', 'context', 'audiovisual', 'temporal'],
  },
]);

// Names must say what a layer measures, never where it sits in an ordering.
//
// Digits cannot simply be banned: `c2pa_manifest` is one of the specified
// layers and C2PA is the name of the standard. So the rule rejects numeric
// *identifiers* -- a `layer7`-style prefix, or a token that is nothing but a
// number with an optional letter, like `6a` or `l6` -- while allowing a digit
// inside a word that carries meaning.
function assertSemanticName(name) {
  if (!/^[a-z][a-z0-9_]*$/.test(name)) {
    throw new Error(`Layer name must be lower snake_case: ${name}`);
  }

  const tokens = name.split('_');
  for (const token of tokens) {
    if (/^layer\d+[a-z]*$/.test(token)) {
      throw new Error(
        `Layer name must not carry a numeric identifier (${token}): ${name}`
      );
    }
    if (/^[a-z]?\d+[a-z]?$/.test(token)) {
      throw new Error(
        `Layer name must not carry a numeric identifier (${token}): ${name}`
      );
    }
  }
}

const REQUIRED_PROPERTIES = Object.freeze([
  'layerName',
  'column',
  'minDurationS',
  'minBitrateKbps',
  'runsClientSide',
  'needsAudio',
]);

class LayerRegistry {
  constructor() {
    this.layers = new Map();
  }

  register(layer) {
    for (const property of REQUIRED_PROPERTIES) {
      if (layer[property] === undefined) {
        throw new Error(`Layer is missing required property: ${property}`);
      }
    }
    if (typeof layer.run !== 'function') {
      throw new Error(`Layer ${layer.layerName} has no run()`);
    }
    if (typeof layer.selfCheck !== 'function') {
      throw new Error(`Layer ${layer.layerName} has no selfCheck()`);
    }
    if (!isColumn(layer.column)) {
      throw new Error(`Layer ${layer.layerName} has unknown column ${layer.column}`);
    }
    assertSemanticName(layer.layerName);
    if (this.layers.has(layer.layerName)) {
      throw new Error(`Layer already registered: ${layer.layerName}`);
    }

    this.layers.set(layer.layerName, layer);
    return this;
  }

  get(layerName) {
    return this.layers.get(layerName) ?? null;
  }

  all() {
    // Sorted so a run order is deterministic regardless of registration order.
    return [...this.layers.values()].sort((a, b) =>
      a.layerName.localeCompare(b.layerName)
    );
  }

  forColumn(column) {
    return this.all().filter((layer) => layer.column === column);
  }

  // Called at startup so a missing dependency or reference file fails loudly
  // rather than turning into a silent abstain on every clip forever.
  selfCheckAll() {
    const failures = [];
    for (const layer of this.all()) {
      try {
        layer.selfCheck();
      } catch (error) {
        failures.push({ layerName: layer.layerName, error: error.message });
      }
    }
    return failures;
  }
}

// Why a layer will not run, or null if it should. Checked before run() so a
// layer never has to re-derive the gate conditions itself.
function skipReasonFor(layer, clip, trust) {
  if (trust && !trust.isAdmissible(layer.column)) {
    return ABSTAIN.COLUMN_INADMISSIBLE;
  }
  if (clip.durationS < layer.minDurationS) {
    return ABSTAIN.TOO_SHORT;
  }
  if (clip.bitrateKbps < layer.minBitrateKbps) {
    return ABSTAIN.BITRATE_TOO_LOW;
  }
  if (layer.needsAudio && !clip.hasAudio) {
    return ABSTAIN.NO_AUDIO;
  }
  return null;
}

// Runs one layer, converting a gate failure or a thrown error into an abstain.
// A layer that crashes must not take the whole analysis with it, and must not
// be treated as having found nothing unusual either -- it abstains.
function runLayer(layer, clip, trust) {
  const skip = skipReasonFor(layer, clip, trust);
  if (skip) {
    return abstain({
      layerName: layer.layerName,
      column: layer.column,
      reason: skip,
      evidence: { skippedBeforeRun: true },
    });
  }

  const started = Date.now();
  try {
    return layer.run(clip, trust);
  } catch (error) {
    return abstain({
      layerName: layer.layerName,
      column: layer.column,
      reason: `layer_threw: ${error.message}`,
      latencyMs: Date.now() - started,
      evidence: { threw: true },
    });
  }
}

module.exports = {
  LayerRegistry,
  runLayer,
  skipReasonFor,
  assertSemanticName,
  DURATION_TIERS,
};
