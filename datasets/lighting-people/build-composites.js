#!/usr/bin/env node
// Generates labelled lighting-consistency composites from a dataset manifest.
//
// Every sample is a real splice. Positives and negatives are produced by the
// same code path and differ only in how far apart the two light sources were,
// so a model cannot pass by detecting seams. See composite.js for why.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { readPgm, writePgm } = require('./pgm');
const { compositeRegion, changedFraction } = require('./composite');
const { detectSubjectRegion } = require('./region-detect');
const { planPairs, DEFAULTS } = require('./pair-plan');
const { summarizeLeakage } = require('./leakage');
const { assignSplits, findSubjectLeakage } = require('./split');

const USAGE = `Build Layer 6A lighting-consistency composites.

Usage:
  node datasets/lighting-people/build-composites.js --manifest <file> --out <dir> [options]

Options:
  --manifest <file>       Manifest produced by build-manifest.js (required)
  --out <dir>             Output directory for images and labels.json (required)
  --images <dir>          Image root; defaults to the manifest's directory
  --region <x,y,w,h>      Fixed normalized region instead of per-group detection
  --per-group <n>         Samples per class per subject-pose (default ${DEFAULTS.perGroup})
  --consistent-max <deg>  Max separation for a consistent pair (default ${DEFAULTS.consistentMaxDeg})
  --inconsistent-min <deg> Min separation for an inconsistent pair (default ${DEFAULTS.inconsistentMinDeg})
  --feather <px>          Blend width at the region border (default 6)
  --min-changed <frac>    Drop samples changing less than this fraction (default 0.02)
  --detect-frames <n>     Frames sampled for region detection (default 12)
  --seed <n>              PRNG seed (default ${DEFAULTS.seed})
  --train-ratio <f>       Subject share for train (default 0.6)
  --validation-ratio <f>  Subject share for validation (default 0.2)
  --test-ratio <f>        Subject share for test (default 0.2)
  --limit <n>             Stop after n samples (useful for a smoke run)
  --help

Splits are assigned by subject, never by sample, so no person appears in more
than one split. The build fails if that is ever violated.
`;

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') return { help: true };
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return flags;
}

function parseRegion(text) {
  const parts = String(text).split(',').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
    throw new Error(`--region must be four numbers: x,y,w,h (got "${text}")`);
  }
  const [x, y, width, height] = parts;
  return { x, y, width, height };
}

function loadFrame(imagesRoot, relativePath) {
  return readPgm(fs.readFileSync(path.join(imagesRoot, relativePath)));
}

function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.help) {
    process.stdout.write(USAGE);
    return;
  }
  if (!flags.manifest || !flags.out) {
    process.stderr.write('Both --manifest and --out are required.\n\n' + USAGE);
    process.exitCode = 2;
    return;
  }

  const manifestPath = path.resolve(flags.manifest);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const imagesRoot = flags.images
    ? path.resolve(flags.images)
    : path.dirname(manifestPath);
  const outDir = path.resolve(flags.out);
  const imagesOut = path.join(outDir, 'images');
  fs.mkdirSync(imagesOut, { recursive: true });

  const feather = Number(flags.feather ?? 6);
  const minChanged = Number(flags['min-changed'] ?? 0.02);
  const detectFrames = Number(flags['detect-frames'] ?? 12);
  const limit = flags.limit ? Number(flags.limit) : Infinity;
  const fixedRegion = flags.region ? parseRegion(flags.region) : null;

  const { pairs, skipped, config } = planPairs(manifest, {
    perGroup: flags['per-group'] ? Number(flags['per-group']) : undefined,
    consistentMaxDeg: flags['consistent-max'] ? Number(flags['consistent-max']) : undefined,
    inconsistentMinDeg: flags['inconsistent-min'] ? Number(flags['inconsistent-min']) : undefined,
    seed: flags.seed ? Number(flags.seed) : undefined,
  });

  const regionByGroup = new Map();
  const samples = [];
  const dropped = [];

  for (const pair of pairs) {
    if (samples.length >= limit) break;

    let region = fixedRegion;
    if (!region) {
      if (!regionByGroup.has(pair.group)) {
        const groupImages = manifest.images
          .filter(
            (i) =>
              `${i.subjectId}::${i.pose ?? 'none'}` === pair.group &&
              Number.isFinite(i.lighting?.azimuthDeg)
          )
          .slice(0, detectFrames);
        const frames = groupImages.map((i) => loadFrame(imagesRoot, i.relativePath));
        regionByGroup.set(pair.group, detectSubjectRegion(frames));
      }
      region = regionByGroup.get(pair.group);
    }

    if (!region) {
      dropped.push({ pair: pair.base.relativePath, reason: 'no region detected' });
      continue;
    }

    const base = loadFrame(imagesRoot, pair.base.relativePath);
    const donor = loadFrame(imagesRoot, pair.donor.relativePath);
    const composited = compositeRegion({ base, donor, region, feather });
    const changed = changedFraction(base, composited, region);

    if (changed < minChanged) {
      dropped.push({
        pair: `${pair.base.relativePath} + ${pair.donor.relativePath}`,
        reason: `only ${(changed * 100).toFixed(2)}% of the region changed`,
      });
      continue;
    }

    const name = `${pair.subjectId}_${pair.pose}_${pair.label}_${String(samples.length).padStart(5, '0')}.pgm`;
    const bytes = writePgm({
      ...composited,
      comments: [
        `layer6a-composite base=${path.basename(pair.base.relativePath)}`,
        `donor=${path.basename(pair.donor.relativePath)} separationDeg=${pair.separationDeg}`,
      ],
    });
    fs.writeFileSync(path.join(imagesOut, name), bytes);

    samples.push({
      file: `images/${name}`,
      label: pair.label,
      separationDeg: pair.separationDeg,
      subjectId: pair.subjectId,
      pose: pair.pose,
      region,
      feather,
      changedFraction: Number(changed.toFixed(4)),
      base: pair.base,
      donor: pair.donor,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    });
  }

  const counts = samples.reduce((acc, s) => {
    acc[s.label] = (acc[s.label] ?? 0) + 1;
    return acc;
  }, {});

  // Subject-disjoint splits: the same person must never appear in two splits,
  // or the model can memorise faces instead of learning illumination.
  const split = assignSplits(samples, {
    seed: flags.seed ? Number(flags.seed) : undefined,
    ratios: flags['train-ratio']
      ? {
          train: Number(flags['train-ratio']),
          validation: Number(flags['validation-ratio'] ?? 0.2),
          test: Number(flags['test-ratio'] ?? 0.2),
        }
      : undefined,
  });
  const leaked = findSubjectLeakage(split.samples);
  if (leaked.length > 0) {
    process.stderr.write(
      `Subject leakage across splits: ${JSON.stringify(leaked)}\n`
    );
    process.exitCode = 1;
    return;
  }

  const labels = {
    labelsVersion: 1,
    builtAt: new Date().toISOString(),
    sourceManifest: {
      path: path.relative(process.cwd(), manifestPath),
      datasetId: manifest.source?.datasetId ?? null,
      license: manifest.source?.license ?? null,
    },
    method: {
      description:
        'Both classes are genuine splices produced by the same code path; only '
        + 'the angular separation between the two light sources differs.',
      regionSource: fixedRegion ? 'fixed' : 'per-group variance detection',
      ...config,
      feather,
      minChanged,
    },
    counts: { total: samples.length, ...counts },
    split: split.summary,
    leakage: summarizeLeakage(samples),
    samples: split.samples,
  };

  fs.writeFileSync(
    path.join(outDir, 'labels.json'),
    `${JSON.stringify(labels, null, 2)}\n`
  );

  const leak = labels.leakage;
  process.stdout.write(
    `Planned pairs : ${pairs.length}\n`
      + `Written       : ${samples.length}\n`
      + `  consistent  : ${counts.lighting_consistent ?? 0}\n`
      + `  inconsistent: ${counts.lighting_inconsistent ?? 0}\n`
      + `Dropped       : ${dropped.length}\n`
      + `Groups skipped: ${skipped.length}\n`
      + `Splits (subject-disjoint):\n`
      + `  train      : ${split.summary.counts.train} samples, `
      + `${split.summary.subjects.train.length} subjects\n`
      + `  validation : ${split.summary.counts.validation} samples, `
      + `${split.summary.subjects.validation.length} subjects\n`
      + `  test       : ${split.summary.counts.test} samples, `
      + `${split.summary.subjects.test.length} subjects\n`
      + `Leakage (50 = none, 100 = label fully determined):\n`
      + `  base lighting : ${leak.baseLighting?.accuracy ?? 'n/a'}%\n`
      + `  donor lighting: ${leak.donorLighting?.accuracy ?? 'n/a'}%\n`
      + `  subject id    : ${leak.subjectId?.accuracy ?? 'n/a'}%\n`
      + `Output        : ${outDir}\n`
  );
}

if (require.main === module) main();

module.exports = { parseArgs, parseRegion };
