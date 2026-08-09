// Region annotations: human-drawn ground truth for the `findings[]` a Layer 6
// model will one day emit.
//
// The image-level manifest in `label-store.js` answers "is this whole image
// synthetic". A region annotation answers "which part, and why" — which is what
// a detection head predicts, and what 6A and 6D findings already carry.
//
// Two rules shape this module:
//
//   1. The vocabulary is the runtime finding vocabulary, minus
//      `unknown_synthetic_signal`. A model may report that it does not know;
//      a person filing training ground truth may not.
//   2. A drawn box is a *claim by the annotator*, and claims differ in kind.
//      `known` means the annotator has the original or generated the image.
//      `inferred` means they looked at it and formed a judgement. Training a
//      detector on inferred regions teaches it human intuition rather than
//      generation artifacts, so inferred regions are excluded from export by
//      default — the same gate `training_permission=unconfirmed` applies at the
//      image level.

const {
  DATASET_MANIPULATION_TYPES,
} = require('./label-store');

const REGION_LABELS = Object.freeze({
  MANIPULATED: 'manipulated',
  AUTHENTIC: 'authentic',
});

// How the annotator knows. This is not a confidence score — it is the
// difference between a fact and an opinion, and they must not be averaged.
const REGION_BASIS = Object.freeze({
  KNOWN: 'known',
  INFERRED: 'inferred',
});

const CERTAINTIES = Object.freeze(['low', 'medium', 'high']);

// Detection classes for a YOLO export. Only manipulated regions are positives;
// authentic regions are kept in the CSV as hard negatives but are not emitted
// as a class, because "background" is implicit in detection training.
const DETECTION_CLASSES = Object.freeze([...DATASET_MANIPULATION_TYPES]);

const REGION_COLUMNS = Object.freeze([
  'sample_id',
  'region_id',
  'label',
  'manipulation_type',
  'basis',
  'certainty',
  'x',
  'y',
  'width',
  'height',
  'explanation',
  'annotated_at',
]);

function boundedText(value, maximumLength, fallback = '') {
  return typeof value === 'string' ? value.slice(0, maximumLength) : fallback;
}

// The house convention: normalized, top-left origin, inside the frame.
function normalizeBounds(value) {
  const bounds = {
    x: Number(value?.x),
    y: Number(value?.y),
    width: Number(value?.width),
    height: Number(value?.height),
  };
  const valid =
    Object.values(bounds).every(Number.isFinite) &&
    bounds.x >= 0 &&
    bounds.y >= 0 &&
    bounds.width > 0 &&
    bounds.height > 0 &&
    bounds.x + bounds.width <= 1.001 &&
    bounds.y + bounds.height <= 1.001;

  if (!valid) return null;

  const round = (number) => Number(number.toFixed(6));
  return {
    x: round(bounds.x),
    y: round(bounds.y),
    width: round(bounds.width),
    height: round(bounds.height),
  };
}

function normalizeRegion(entry) {
  if (!entry || typeof entry !== 'object') return null;

  const bounds = normalizeBounds(entry.bounds);
  if (!bounds) return null;
  if (typeof entry.sampleId !== 'string' || entry.sampleId.length === 0) {
    return null;
  }
  if (typeof entry.regionId !== 'string' || entry.regionId.length === 0) {
    return null;
  }

  const label = Object.values(REGION_LABELS).includes(entry.label)
    ? entry.label
    : REGION_LABELS.MANIPULATED;

  return {
    sampleId: entry.sampleId.slice(0, 128),
    regionId: entry.regionId.slice(0, 128),
    label,
    // An authentic region has no manipulation type; forcing one would put a
    // hard negative into a positive class.
    manipulationType:
      label === REGION_LABELS.MANIPULATED
        ? DATASET_MANIPULATION_TYPES.includes(entry.manipulationType)
          ? entry.manipulationType
          : 'generative_edit'
        : 'none',
    basis: Object.values(REGION_BASIS).includes(entry.basis)
      ? entry.basis
      : REGION_BASIS.INFERRED,
    certainty: CERTAINTIES.includes(entry.certainty) ? entry.certainty : 'medium',
    bounds,
    // The "why", in the annotator's words. Capped to match the finding contract.
    explanation: boundedText(entry.explanation, 240),
    annotatedAt: Number.isFinite(Number(entry.annotatedAt))
      ? Number(entry.annotatedAt)
      : Date.now(),
  };
}

function normalizeRegionList(value, { limit = 64 } = {}) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, limit).map(normalizeRegion).filter(Boolean);
}

// Only `known` regions are ground truth. Inferred regions stay in the session
// and in the CSV, labelled as inferred, but never reach a training export.
function isTrainable(region) {
  return region.basis === REGION_BASIS.KNOWN;
}

function csvCell(value) {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function regionRows(regions) {
  return regions.map((region) => ({
    sample_id: region.sampleId,
    region_id: region.regionId,
    label: region.label,
    manipulation_type: region.manipulationType,
    basis: region.basis,
    certainty: region.certainty,
    x: region.bounds.x,
    y: region.bounds.y,
    width: region.bounds.width,
    height: region.bounds.height,
    explanation: region.explanation,
    annotated_at: region.annotatedAt,
  }));
}

function toRegionCsv(regions) {
  const lines = [REGION_COLUMNS.join(',')];
  for (const row of regionRows(regions)) {
    lines.push(REGION_COLUMNS.map((column) => csvCell(row[column])).join(','));
  }
  return `${lines.join('\n')}\n`;
}

// Top-left origin to YOLO's centre origin. This is the only place the two
// conventions meet.
function toYoloLine(region) {
  const classId = DETECTION_CLASSES.indexOf(region.manipulationType);
  if (classId === -1) return null;

  const centreX = region.bounds.x + region.bounds.width / 2;
  const centreY = region.bounds.y + region.bounds.height / 2;
  const format = (number) => number.toFixed(6);

  return [
    classId,
    format(centreX),
    format(centreY),
    format(region.bounds.width),
    format(region.bounds.height),
  ].join(' ');
}

// One label file per sample, keyed by sample id. Only trainable, manipulated
// regions are emitted — authentic regions are background in detection training.
function toYoloLabelFiles(regions) {
  const files = new Map();

  for (const region of regions) {
    if (!isTrainable(region)) continue;
    if (region.label !== REGION_LABELS.MANIPULATED) continue;

    const line = toYoloLine(region);
    if (!line) continue;

    const existing = files.get(region.sampleId) || [];
    existing.push(line);
    files.set(region.sampleId, existing);
  }

  return [...files.entries()].map(([sampleId, lines]) => ({
    sampleId,
    contents: `${lines.join('\n')}\n`,
  }));
}

function yoloDataYaml({ root = '.', classNames = DETECTION_CLASSES } = {}) {
  const names = classNames
    .map((name, index) => `  ${index}: ${name}`)
    .join('\n');

  return [
    `path: ${root}`,
    'train: images/train',
    'val: images/val',
    'test: images/test',
    '',
    'names:',
    names,
    '',
  ].join('\n');
}

function summarizeRegions(regions) {
  const summary = {
    total: regions.length,
    manipulated: 0,
    authentic: 0,
    known: 0,
    inferred: 0,
    trainable: 0,
    byType: {},
    samplesAnnotated: new Set(),
  };

  for (const region of regions) {
    summary.samplesAnnotated.add(region.sampleId);
    if (region.label === REGION_LABELS.MANIPULATED) summary.manipulated++;
    else summary.authentic++;
    if (region.basis === REGION_BASIS.KNOWN) summary.known++;
    else summary.inferred++;
    if (isTrainable(region) && region.label === REGION_LABELS.MANIPULATED) {
      summary.trainable++;
      summary.byType[region.manipulationType] =
        (summary.byType[region.manipulationType] || 0) + 1;
    }
  }

  return { ...summary, samplesAnnotated: summary.samplesAnnotated.size };
}

// What the export cannot yet satisfy. Reported rather than papered over, in the
// same spirit as `exportWarnings` in label-store.js.
function regionExportWarnings(regions) {
  const warnings = [];
  const summary = summarizeRegions(regions);

  if (summary.total === 0) {
    warnings.push('No regions have been annotated, so nothing is exportable.');
    return warnings;
  }

  if (summary.trainable === 0) {
    warnings.push(
      'Every annotated region is marked inferred, so no region reaches the training export. Only regions whose ground truth is known are exported.'
    );
  }

  if (summary.inferred > 0) {
    warnings.push(
      `${summary.inferred} of ${summary.total} regions are inferred judgements rather than known ground truth, and are excluded from the YOLO export.`
    );
  }

  const typesUsed = Object.keys(summary.byType);
  if (summary.trainable > 0 && typesUsed.length === 1) {
    warnings.push(
      `Every exported region is "${typesUsed[0]}". A detector trained on one manipulation type does not generalize to the others.`
    );
  }

  if (summary.manipulated > 0 && summary.authentic === 0) {
    warnings.push(
      'No authentic regions were annotated. Hard negatives — genuine areas that look unusual — are what stop a detector firing on ordinary content.'
    );
  }

  return warnings;
}

module.exports = {
  CERTAINTIES,
  DETECTION_CLASSES,
  REGION_BASIS,
  REGION_COLUMNS,
  REGION_LABELS,
  isTrainable,
  normalizeRegion,
  normalizeRegionList,
  regionExportWarnings,
  regionRows,
  summarizeRegions,
  toRegionCsv,
  toYoloLabelFiles,
  toYoloLine,
  yoloDataYaml,
};
