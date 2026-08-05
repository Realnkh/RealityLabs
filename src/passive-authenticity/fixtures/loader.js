// Fixture discovery and validation for the passive-authenticity benchmark.
//
// A fixture is one clip that a human collected and labelled: a directory
// holding metadata.json plus extracted grayscale frames. The fixture set is
// what makes any of this real -- the mechanisms are testable synthetically,
// but only labelled real footage can say whether the thresholds hold on the
// world. Every fixture must carry a ground-truth label; an unlabelled clip is
// refused rather than guessed about.

const fs = require('node:fs');
const path = require('node:path');

// The seven categories from the specification. The first three are the ones
// that decide whether the system is viable at all: filtered authentic video is
// the headline false-positive test, and screen-recaptured authentic video is
// the negative control for the recapture layer.
const CATEGORIES = Object.freeze([
  'authentic',
  'authentic_filtered',
  'authentic_recaptured',
  'synthetic_full',
  'synthetic_faceswap',
  'synthetic_lipsync',
  'synthetic_recaptured',
]);

const REQUIRED_FIELDS = Object.freeze([
  'platform',
  'source',
  'durationS',
  'bitrateKbps',
  'width',
  'height',
  'hasAudio',
  'groundTruth',
]);

// Which ground truth each category must carry, and what extra field proves the
// labeller actually knew what they collected.
const CATEGORY_RULES = Object.freeze({
  authentic: { groundTruth: 'authentic', requires: [] },
  authentic_filtered: { groundTruth: 'authentic', requires: ['filterApplied'] },
  authentic_recaptured: { groundTruth: 'authentic', requires: [] },
  synthetic_full: { groundTruth: 'synthetic', requires: ['generationTool'] },
  synthetic_faceswap: { groundTruth: 'synthetic', requires: ['generationTool'] },
  synthetic_lipsync: { groundTruth: 'synthetic', requires: ['generationTool'] },
  synthetic_recaptured: { groundTruth: 'synthetic', requires: ['generationTool'] },
});

function validateFixtureMetadata(category, metadata) {
  const errors = [];
  const rule = CATEGORY_RULES[category];
  if (!rule) {
    return [`unknown category: ${category}`];
  }

  for (const field of REQUIRED_FIELDS) {
    if (metadata?.[field] === undefined || metadata?.[field] === null) {
      errors.push(`missing required field: ${field}`);
    }
  }
  if (metadata?.groundTruth && metadata.groundTruth !== rule.groundTruth) {
    errors.push(
      `category ${category} requires groundTruth "${rule.groundTruth}", got "${metadata.groundTruth}"`
    );
  }
  for (const field of rule.requires) {
    if (!metadata?.[field]) {
      errors.push(`category ${category} requires ${field}`);
    }
  }
  if (metadata?.durationS !== undefined && !(Number(metadata.durationS) > 0)) {
    errors.push(`durationS must be positive, got ${metadata.durationS}`);
  }
  if (metadata?.bitrateKbps !== undefined && !(Number(metadata.bitrateKbps) > 0)) {
    errors.push(`bitrateKbps must be positive, got ${metadata.bitrateKbps}`);
  }
  return errors;
}

// Walks rootDir/<category>/<fixture>/. Frame decoding is injected so this
// module stays free of any image-format dependency; the CLI wires in the PGM
// reader that already exists in this repository.
function loadFixtures(rootDir, { maxFramesPerFixture = 9 } = {}) {
  const fixtures = [];
  const problems = [];

  for (const category of CATEGORIES) {
    const categoryDir = path.join(rootDir, category);
    if (!fs.existsSync(categoryDir)) continue;

    const entries = fs
      .readdirSync(categoryDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();

    for (const name of entries) {
      const fixtureDir = path.join(categoryDir, name);
      const metadataPath = path.join(fixtureDir, 'metadata.json');

      if (!fs.existsSync(metadataPath)) {
        problems.push({ category, name, errors: ['metadata.json is missing'] });
        continue;
      }

      let metadata;
      try {
        metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
      } catch (error) {
        problems.push({ category, name, errors: [`metadata.json unreadable: ${error.message}`] });
        continue;
      }

      const errors = validateFixtureMetadata(category, metadata);
      if (errors.length > 0) {
        problems.push({ category, name, errors });
        continue;
      }

      const framesDir = path.join(fixtureDir, 'frames');
      const frameFiles = fs.existsSync(framesDir)
        ? fs
            .readdirSync(framesDir)
            .filter((file) => file.toLowerCase().endsWith('.pgm'))
            .sort()
            .slice(0, maxFramesPerFixture)
            .map((file) => path.join(framesDir, file))
        : [];

      fixtures.push({ category, name, dir: fixtureDir, metadata, frameFiles });
    }
  }

  return { fixtures, problems };
}

module.exports = {
  CATEGORIES,
  CATEGORY_RULES,
  REQUIRED_FIELDS,
  validateFixtureMetadata,
  loadFixtures,
};
