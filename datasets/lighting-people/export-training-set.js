#!/usr/bin/env node
// Exports the indexed corpus in the form the Layer 6A trainer consumes.
//
// The trainer does not want pre-made composites. Its dataset loader takes an
// authentic image plus a greyscale person mask and synthesises its own four
// branches per sample (original, globally relit, locally relit, insufficient),
// deriving the anomaly and mask targets from the relighting it applied. So the
// job here is to emit well-lit authentic frames, a mask marking subject against
// context, and the manifest columns validate_manifest.py requires.
//
// The composites from build-composites.js remain useful as a held-out
// evaluation set with known ground-truth separation angles, which is something
// the trainer's own augmentation cannot provide.

const fs = require('node:fs');
const path = require('node:path');

const { readPgm } = require('./pgm');
const { encodeGreyscalePng } = require('./png');
const { detectSubjectRegion, pixelVariance } = require('./region-detect');
const { segmentSubject, boxFillRatio } = require('./segment');
const { assignSplits, findSubjectLeakage } = require('./split');
const { resolveRights } = require('./rights');

const USAGE = `Export Layer 6A trainer-ready images, masks, and manifest.

Usage:
  node datasets/lighting-people/export-training-set.js --manifest <file> --out <dir> [options]

Options:
  --manifest <file>      Manifest from build-manifest.js (required)
  --out <dir>            Output root (required)
  --images <dir>         Image root; defaults to the manifest's directory
  --per-group <n>        Frames exported per subject-pose (default 4)
  --max-azimuth <deg>    Skip frames beyond this |azimuth| (default 45)
  --max-elevation <deg>  Skip frames beyond this |elevation| (default 45)
  --min-subject-mean <n> Skip frames whose subject region is darker than this
                         mean luminance, 0-255 (default 40)
  --detect-frames <n>    Frames sampled for region detection (default 12)
  --mask-shape <kind>    silhouette (default) or box
  --max-dark-fraction <f> Reject a silhouette whose masked pixels are never lit
                         in more than this fraction of the mask (default 0.25)
  --seed <n>             Split seed (default 1)
  --help

Masks default to a subject silhouette derived from inter-lighting variance.
The trainer relights inside the mask and uses it as its localization target, so
box masks teach it that manipulated regions are axis-aligned rectangles; real
edits are subject-shaped. --mask-shape box exists for comparison only.

Extreme light directions leave much of the subject in shadow; those frames are
poor authentic inputs because the trainer relights them further. The azimuth,
elevation, and brightness gates exclude them.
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

// Bounding-box fallback, kept only for --mask-shape box.
//
// This is not the default and should not be: the trainer relights inside the
// mask and uses it as its localization target, so rectangular masks teach the
// model that manipulated regions are axis-aligned boxes. Real edits are
// subject-shaped. MODEL_DEVELOPMENT.md asks for a person mask, not a box.
function maskFor(region, width, height) {
  const x = Math.round(region.x * width);
  const y = Math.round(region.y * height);
  const w = Math.round(region.width * width);
  const h = Math.round(region.height * height);
  const pixels = new Uint8Array(width * height);

  for (let row = y; row < Math.min(height, y + h); row += 1) {
    pixels.fill(255, row * width + x, row * width + Math.min(width, x + w));
  }
  return pixels;
}

// Fraction of masked pixels that never reach `threshold` in any sampled frame.
// The subject is lit by at least some light directions; background and cast
// shadow are not, so this separates a genuine silhouette from one that has
// swallowed the wall.
function darkFractionInside(frames, mask, threshold = 60) {
  if (frames.length === 0) return 0;

  const peak = new Uint8Array(mask.length);
  for (const frame of frames) {
    for (let i = 0; i < peak.length; i += 1) {
      if (frame.pixels[i] > peak[i]) peak[i] = frame.pixels[i];
    }
  }

  let inside = 0;
  let dark = 0;
  for (let i = 0; i < mask.length; i += 1) {
    if (mask[i] < 128) continue;
    inside += 1;
    if (peak[i] < threshold) dark += 1;
  }
  return inside === 0 ? 1 : dark / inside;
}

function meanInsideMask(image, mask) {
  let total = 0;
  let count = 0;
  for (let i = 0; i < mask.length; i += 1) {
    if (mask[i] >= 128) {
      total += image.pixels[i];
      count += 1;
    }
  }
  return count === 0 ? 0 : total / count;
}

function csvEscape(value) {
  const text = String(value ?? '');
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

// The manifest already resolved these, and this re-resolves them anyway.
//
// build-manifest.js writes a JSON file that can be hand-edited, copied between
// corpora, or produced by an older build, so `trainingPermission: confirmed`
// arriving here is a claim, not a guarantee. Re-applying the ladder at the
// boundary is the same discipline Layer 10 uses when it re-checks bindings a
// provider already checked: the cost is one function call, and the failure it
// prevents is a row training under a licence that never permitted it.
function trainingRights(source = {}) {
  const rights = resolveRights({
    license: source.license,
    termsSnapshot: source.termsSnapshot,
    permittedUse: source.permittedUse,
    attested: source.trainingPermission === 'confirmed',
  });

  return {
    license: rights.license,
    terms_snapshot: rights.termsSnapshot,
    permitted_use: rights.permittedUse,
    training_permission: rights.trainingPermission,
  };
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
  const imagesRoot = flags.images ? path.resolve(flags.images) : path.dirname(manifestPath);
  const outDir = path.resolve(flags.out);

  const perGroup = Number(flags['per-group'] ?? 4);
  const maxAzimuth = Number(flags['max-azimuth'] ?? 45);
  const maxElevation = Number(flags['max-elevation'] ?? 45);
  const minSubjectMean = Number(flags['min-subject-mean'] ?? 40);
  const detectFrames = Number(flags['detect-frames'] ?? 12);
  const maskShape = flags['mask-shape'] ?? 'silhouette';
  const maxDarkFraction = Number(flags['max-dark-fraction'] ?? 0.25);
  if (!['silhouette', 'box'].includes(maskShape)) {
    process.stderr.write(`--mask-shape must be silhouette or box (got "${maskShape}")\n`);
    process.exitCode = 2;
    return;
  }
  const silhouetteStats = [];

  const groups = new Map();
  for (const image of manifest.images) {
    if (!Number.isFinite(image.lighting?.azimuthDeg)) continue;
    const key = `${image.subjectId}::${image.pose ?? 'none'}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(image);
  }

  const candidates = [];
  const skipped = [];

  for (const [key, images] of [...groups.entries()].sort()) {
    const sorted = [...images].sort((a, b) =>
      a.relativePath.localeCompare(b.relativePath)
    );

    const frames = sorted
      .slice(0, detectFrames)
      .map((i) => readPgm(fs.readFileSync(path.join(imagesRoot, i.relativePath))));

    // Computed once and shared: both the region and the silhouette derive from
    // the same inter-lighting variance, and it is the costliest step here.
    const measured = pixelVariance(frames);

    const region = detectSubjectRegion(frames, { precomputed: measured });
    if (!region) {
      skipped.push({ group: key, reason: 'no subject region detected' });
      continue;
    }

    let groupMask = null;
    if (maskShape === 'silhouette') {
      const { variance, width, height } = measured;
      const segmented = segmentSubject(variance, width, height);
      if (!segmented) {
        // A rectangle here would reintroduce the shortcut, so drop the group
        // rather than degrade its masks silently.
        skipped.push({ group: key, reason: 'no plausible silhouette segmented' });
        continue;
      }

      // A masked pixel that is never bright in any sampled frame is not
      // subject: it is background or cast shadow swallowed by the threshold.
      // Measured across the corpus this sits at 0.3% median and 9.2% worst, so
      // the gate catches a regression rather than trimming normal output.
      const darkFraction = darkFractionInside(frames, segmented.pixels);
      if (darkFraction > maxDarkFraction) {
        skipped.push({
          group: key,
          reason: `mask is ${(darkFraction * 100).toFixed(1)}% never-lit pixels`,
        });
        continue;
      }

      groupMask = segmented.pixels;
      silhouetteStats.push({
        group: key,
        coverage: segmented.coverage,
        boxFill: boxFillRatio(segmented.pixels, width, height),
        darkFraction,
      });
    }

    // Prefer the most frontal directions: least shadowed, so the trainer's own
    // relighting starts from an evenly lit subject.
    const wellLit = sorted
      .filter(
        (i) =>
          Math.abs(i.lighting.azimuthDeg) <= maxAzimuth &&
          Math.abs(i.lighting.elevationDeg) <= maxElevation
      )
      .sort(
        (a, b) =>
          Math.hypot(a.lighting.azimuthDeg, a.lighting.elevationDeg) -
          Math.hypot(b.lighting.azimuthDeg, b.lighting.elevationDeg)
      );

    if (wellLit.length === 0) {
      skipped.push({ group: key, reason: 'no frame within the angle gates' });
      continue;
    }

    let taken = 0;
    for (const record of wellLit) {
      if (taken >= perGroup) break;
      const image = readPgm(fs.readFileSync(path.join(imagesRoot, record.relativePath)));
      const mask = groupMask ?? maskFor(region, image.width, image.height);
      const subjectMean = meanInsideMask(image, mask);
      if (subjectMean < minSubjectMean) {
        skipped.push({
          group: key,
          reason: `subject region too dark (mean ${subjectMean.toFixed(1)})`,
        });
        continue;
      }
      candidates.push({ record, image, mask, region, subjectMean });
      taken += 1;
    }
  }

  if (candidates.length === 0) {
    process.stderr.write('No frames passed the export gates.\n');
    process.exitCode = 1;
    return;
  }

  const split = assignSplits(
    candidates.map((c) => ({ subjectId: c.record.subjectId, label: 'authentic' })),
    { seed: flags.seed ? Number(flags.seed) : undefined }
  );
  const leaked = findSubjectLeakage(split.samples);
  if (leaked.length > 0) {
    process.stderr.write(`Subject leakage: ${JSON.stringify(leaked)}\n`);
    process.exitCode = 1;
    return;
  }

  const rows = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const { record, image, mask } = candidates[i];
    const assignedSplit = split.samples[i].split;
    const stem = path
      .basename(record.relativePath)
      .replace(/\.[^.]+$/, '')
      .replace(/[^A-Za-z0-9_-]/g, '_');

    const imageDir = path.join(outDir, 'images', assignedSplit);
    const maskDir = path.join(outDir, 'masks', assignedSplit);
    fs.mkdirSync(imageDir, { recursive: true });
    fs.mkdirSync(maskDir, { recursive: true });

    fs.writeFileSync(
      path.join(imageDir, `${stem}.png`),
      encodeGreyscalePng({ width: image.width, height: image.height, pixels: image.pixels })
    );
    fs.writeFileSync(
      path.join(maskDir, `${stem}.png`),
      encodeGreyscalePng({ width: image.width, height: image.height, pixels: mask })
    );

    rows.push({
      image_path: `images/${assignedSplit}/${stem}.png`,
      mask_path: `masks/${assignedSplit}/${stem}.png`,
      split: assignedSplit,
      person_id: record.subjectId,
      // Pose is the capture geometry; keeping it in scene_id stops the same
      // framing appearing in two splits, which the validator also checks.
      scene_id: `${record.subjectId}-${record.pose ?? 'none'}`,
      source_id: manifest.source?.datasetId ?? 'unknown',
      ...trainingRights(manifest.source),
    });
  }

  const columns = [
    'image_path',
    'mask_path',
    'split',
    'person_id',
    'scene_id',
    'source_id',
    'license',
    'terms_snapshot',
    'permitted_use',
    'training_permission',
  ];
  const csv = [
    columns.join(','),
    ...rows.map((row) => columns.map((c) => csvEscape(row[c])).join(',')),
  ].join('\n');
  fs.writeFileSync(path.join(outDir, 'lighting-manifest.csv'), `${csv}\n`);

  const counts = rows.reduce((acc, r) => {
    acc[r.split] = (acc[r.split] ?? 0) + 1;
    return acc;
  }, {});

  const meanOf = (values) =>
    values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
  const coverages = silhouetteStats.map((s) => s.coverage);
  const fills = silhouetteStats.map((s) => s.boxFill).filter(Number.isFinite);

  process.stdout.write(
    `Exported      : ${rows.length} image/mask pairs\n`
      + `  train       : ${counts.train ?? 0}\n`
      + `  validation  : ${counts.validation ?? 0}\n`
      + `  test        : ${counts.test ?? 0}\n`
      + `Subjects      : ${split.summary.subjects.train.length} train, `
      + `${split.summary.subjects.validation.length} validation, `
      + `${split.summary.subjects.test.length} test\n`
      + `Mask shape    : ${maskShape}\n`
      + (silhouetteStats.length
        ? `  coverage    : ${(meanOf(coverages) * 100).toFixed(1)}% mean `
          + `(${(Math.min(...coverages) * 100).toFixed(1)}-${(Math.max(...coverages) * 100).toFixed(1)}%)\n`
          + `  box fill    : ${meanOf(fills).toFixed(3)} mean `
          + `(1.000 would mean rectangles)\n`
          + `  never-lit   : ${(meanOf(silhouetteStats.map((s) => s.darkFraction)) * 100).toFixed(1)}% mean `
          + `(${(Math.max(...silhouetteStats.map((s) => s.darkFraction)) * 100).toFixed(1)}% worst)\n`
        : '')
      + `Skipped       : ${skipped.length}\n`
      + `Permitted use : ${trainingRights(manifest.source).permitted_use}\n`
      + `Permission    : ${trainingRights(manifest.source).training_permission}\n`
      + `Manifest      : ${path.join(outDir, 'lighting-manifest.csv')}\n`
  );
}

if (require.main === module) main();

module.exports = {
  parseArgs,
  maskFor,
  meanInsideMask,
  darkFractionInside,
  csvEscape,
  trainingRights,
};
