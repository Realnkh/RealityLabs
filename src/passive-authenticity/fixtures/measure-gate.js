#!/usr/bin/env node
// Runs the confounder gate over the fixture set and reports the numbers the
// specification asks for -- which is how the gate's provisional thresholds
// get validated or corrected once real footage exists.
//
// Reported, in order:
//   1. filter-detection rate on authentic_filtered  (should be high -- the
//      gate exists to catch these)
//   2. false-filter rate on plain authentic         (should be low -- every
//      false filter call costs detection coverage)
//   3. per-category measurement medians
//
// Accuracy is deliberately never computed or printed. On a problem this
// imbalanced it is a misleading statistic, and its absence here is enforced by
// a test.

const path = require('node:path');
const fs = require('node:fs');

const { loadFixtures, CATEGORIES } = require('./loader');
const { runConfounderGate } = require('../confounder-gate');
const { createClip } = require('../clip');
// The PGM reader already in this repository; frames are extracted with the
// ffmpeg command documented in the fixtures README.
const { readPgm } = require('../../../datasets/lighting-people/pgm');

function frameFromPgm(file) {
  const image = readPgm(fs.readFileSync(file));
  return { width: image.width, height: image.height, luma: image.pixels };
}

function median(values) {
  const usable = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (usable.length === 0) return null;
  return usable[Math.floor(usable.length / 2)];
}

function analyzeFixtures(rootDir) {
  const { fixtures, problems } = loadFixtures(rootDir);
  const rows = [];

  for (const fixture of fixtures) {
    const frames = fixture.frameFiles.map(frameFromPgm);
    const clip = createClip({
      clipId: `${fixture.category}/${fixture.name}`,
      durationS: Number(fixture.metadata.durationS),
      bitrateKbps: Number(fixture.metadata.bitrateKbps),
      resolution: {
        width: Number(fixture.metadata.width),
        height: Number(fixture.metadata.height),
      },
      hasAudio: Boolean(fixture.metadata.hasAudio),
      platform: fixture.metadata.platform,
      frames,
    });

    const trust = runConfounderGate(clip);
    rows.push({
      category: fixture.category,
      name: fixture.name,
      filterDetected: trust.filterDetected,
      framesUsable: trust.quality.framesUsable,
      blockiness: trust.quality.blockiness ?? null,
      noiseFloorFlat: trust.quality.smoothingSignature?.noiseFloorFlat ?? null,
      edgeSharpness: trust.quality.smoothingSignature?.edgeSharpness ?? null,
      admissible: trust.admissible,
    });
  }

  return { rows, problems };
}

function report(rows, problems, out = process.stdout) {
  const byCategory = new Map();
  for (const row of rows) {
    if (!byCategory.has(row.category)) byCategory.set(row.category, []);
    byCategory.get(row.category).push(row);
  }

  const rate = (categoryRows, predicate) => {
    if (!categoryRows || categoryRows.length === 0) return null;
    return categoryRows.filter(predicate).length / categoryRows.length;
  };

  const filtered = byCategory.get('authentic_filtered');
  const plain = byCategory.get('authentic');

  out.write('=== confounder gate vs fixtures ===\n');
  const detectionRate = rate(filtered, (r) => r.filterDetected !== null);
  const falseFilterRate = rate(plain, (r) => r.filterDetected !== null);
  out.write(
    `1. filter detection on authentic_filtered : ${
      detectionRate === null ? 'NO FIXTURES YET' : `${(detectionRate * 100).toFixed(1)}% of ${filtered.length}`
    }\n`
  );
  out.write(
    `2. false filter calls on authentic        : ${
      falseFilterRate === null ? 'NO FIXTURES YET' : `${(falseFilterRate * 100).toFixed(1)}% of ${plain.length}`
    }\n`
  );

  out.write('\nper category:\n');
  for (const category of CATEGORIES) {
    const categoryRows = byCategory.get(category);
    if (!categoryRows) {
      out.write(`  ${category.padEnd(22)} (empty)\n`);
      continue;
    }
    out.write(
      `  ${category.padEnd(22)} n=${String(categoryRows.length).padStart(3)}  ` +
        `filterDetected=${categoryRows.filter((r) => r.filterDetected).length}  ` +
        `median blockiness=${median(categoryRows.map((r) => r.blockiness))?.toFixed(2) ?? 'n/a'}  ` +
        `median noiseFloor=${median(categoryRows.map((r) => r.noiseFloorFlat))?.toFixed(2) ?? 'n/a'}\n`
    );
  }

  if (problems.length > 0) {
    out.write(`\nrejected fixtures (${problems.length}):\n`);
    for (const problem of problems) {
      out.write(`  ${problem.category}/${problem.name}: ${problem.errors.join('; ')}\n`);
    }
  }

  out.write(
    '\nThresholds remain PROVISIONAL until authentic_filtered detection is high\n' +
      'and authentic false-filter calls are rare; adjust GATE_THRESHOLDS against\n' +
      'these numbers, not against synthetic tests.\n'
  );
}

function main() {
  const rootDir = process.argv[2]
    ? path.resolve(process.argv[2])
    : path.resolve(__dirname, '../../../fixtures/passive-authenticity');

  if (!fs.existsSync(rootDir)) {
    process.stderr.write(`Fixture root not found: ${rootDir}\n`);
    process.exitCode = 2;
    return;
  }

  const { rows, problems } = analyzeFixtures(rootDir);
  if (rows.length === 0 && problems.length === 0) {
    process.stdout.write(
      'No fixtures found. See fixtures/passive-authenticity/README.md for how\n' +
        'to record and extract them; the gate cannot be validated without them.\n'
    );
    return;
  }
  report(rows, problems);
}

if (require.main === module) main();

module.exports = { analyzeFixtures, report };
