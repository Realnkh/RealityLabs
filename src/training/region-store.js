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

//   3. A region carries two independent axes. `manipulationType` is *what was
//      done*; `boundaryKind` is *where the join is*. They are recorded
//      separately and exported separately, because the models that consume them
//      are separate. Folding a join location into the detector's class list
//      would make 6C and 6E one head, and two providers that fail together are
//      one voice at Layer 10.

const {
  DATASET_MANIPULATION_TYPES,
} = require('./label-store');

const REGION_LABELS = Object.freeze({
  MANIPULATED: 'manipulated',
  AUTHENTIC: 'authentic',
});

// Where generated content is joined back onto an original. This mirrors 6E's
// runtime `BOUNDARY_TYPES` minus `unknown_boundary` — by rule 1, a model may
// report that it cannot place the join, a person filing ground truth may not.
// The vocabulary is declared here rather than imported: `src/training` is not
// part of the observation pipeline and must not depend on a layer. A test
// asserts it stays a subset of 6E's, so drift fails loudly instead of silently.
const BOUNDARY_KINDS = Object.freeze([
  'face_perimeter',
  'hairline',
  'jawline',
  'mouth_region',
  'eye_region',
  'subject_background',
  'arbitrary_region',
]);

// What shows at the join. 6E's `FINDING_TYPES` minus `unknown_boundary_signal`,
// on the same rule.
const BOUNDARY_SIGNALS = Object.freeze([
  'blend_seam',
  'noise_discontinuity',
  'frequency_discontinuity',
  'quantization_discontinuity',
  'matte_halo',
  'boundary_instability',
]);

// What 6E learns to tell apart. This is deliberately not `REGION_LABELS`: the
// detector asks "is this region manipulated", 6E asks "do both sides of this
// join behave like one capture". An authentic hairline is not a negative
// example of a face swap — it is a positive example of continuity.
const BOUNDARY_CONTINUITY = Object.freeze({
  CONTINUOUS: 'continuous',
  DISCONTINUOUS: 'discontinuous',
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
  'boundary_kind',
  'boundary_signals',
]);

// The 6E export. Separate file, separate columns, separate model — see rule 3.
const BOUNDARY_COLUMNS = Object.freeze([
  'sample_id',
  'region_id',
  'boundary_kind',
  'continuity',
  'boundary_signals',
  'certainty',
  'x',
  'y',
  'width',
  'height',
  'explanation',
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

  // Null, never a fallback kind. Most regions are not join annotations, and
  // guessing one would invent ground truth that 6E would then train on. This is
  // the same reason an abstaining layer reports `anomaly: null` and never 0.
  const boundaryKind = BOUNDARY_KINDS.includes(entry.boundaryKind)
    ? entry.boundaryKind
    : null;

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
    boundaryKind,
    // An authentic join shows no discontinuity by definition, so signals are
    // dropped rather than carried — the same shape as `manipulationType: 'none'`
    // above. An authentic hairline with a "blend seam" on it is a contradiction,
    // and silently exporting one would teach 6E that seams are continuous.
    boundarySignals:
      boundaryKind && label === REGION_LABELS.MANIPULATED
        ? [
            ...new Set(
              (Array.isArray(entry.boundarySignals)
                ? entry.boundarySignals
                : []
              ).filter((signal) => BOUNDARY_SIGNALS.includes(signal))
            ),
          ]
        : [],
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
    boundary_kind: region.boundaryKind || '',
    // Semicolon-joined: the separator is a comma, and a multi-value cell that
    // needs quoting is harder to read in a diff than one that does not.
    boundary_signals: region.boundarySignals.join(';'),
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

// ---------------------------------------------------------------------------
// The 6E boundary export.
//
// This is the "spread": one annotation pass produces detector supervision above
// and boundary supervision here, from the same drawn box, without the two ever
// sharing a label space. `boundaryKind` never becomes a YOLO class.
// ---------------------------------------------------------------------------

// A join reaches the boundary export only if it is known ground truth *and* the
// annotator actually placed it. Both gates, not either.
function isBoundaryTrainable(region) {
  return isTrainable(region) && region.boundaryKind !== null;
}

function continuityOf(region) {
  return region.label === REGION_LABELS.MANIPULATED
    ? BOUNDARY_CONTINUITY.DISCONTINUOUS
    : BOUNDARY_CONTINUITY.CONTINUOUS;
}

// Both classes are exported. 6E tests whether two sides of a join behave like
// one capture, so an authentic hairline is not a discarded negative — it is the
// only way the model learns what an uncut join looks like.
function boundaryRows(regions) {
  return regions.filter(isBoundaryTrainable).map((region) => ({
    sample_id: region.sampleId,
    region_id: region.regionId,
    boundary_kind: region.boundaryKind,
    continuity: continuityOf(region),
    boundary_signals: region.boundarySignals.join(';'),
    certainty: region.certainty,
    x: region.bounds.x,
    y: region.bounds.y,
    width: region.bounds.width,
    height: region.bounds.height,
    explanation: region.explanation,
  }));
}

function toBoundaryCsv(regions) {
  const lines = [BOUNDARY_COLUMNS.join(',')];
  for (const row of boundaryRows(regions)) {
    lines.push(BOUNDARY_COLUMNS.map((column) => csvCell(row[column])).join(','));
  }
  return `${lines.join('\n')}\n`;
}

function summarizeBoundaries(regions) {
  const summary = {
    annotated: 0,
    trainable: 0,
    continuous: 0,
    discontinuous: 0,
    byKind: {},
    bySignal: {},
  };

  for (const region of regions) {
    if (!region.boundaryKind) continue;
    summary.annotated++;
    if (!isBoundaryTrainable(region)) continue;

    summary.trainable++;
    summary.byKind[region.boundaryKind] =
      (summary.byKind[region.boundaryKind] || 0) + 1;

    if (continuityOf(region) === BOUNDARY_CONTINUITY.CONTINUOUS) {
      summary.continuous++;
    } else {
      summary.discontinuous++;
    }

    for (const signal of region.boundarySignals) {
      summary.bySignal[signal] = (summary.bySignal[signal] || 0) + 1;
    }
  }

  return summary;
}

function boundaryExportWarnings(regions) {
  const warnings = [];
  const summary = summarizeBoundaries(regions);

  if (summary.annotated === 0) {
    warnings.push(
      'No region records a boundary kind, so this corpus supplies nothing to 6E. A box without a join location trains the detector only.'
    );
    return warnings;
  }

  if (summary.trainable === 0) {
    warnings.push(
      'Every annotated boundary is inferred rather than known, so none reaches the 6E export.'
    );
    return warnings;
  }

  if (summary.continuous === 0) {
    warnings.push(
      '6E is a continuity test, and no authentic joins were annotated. Trained on seams alone it learns what a seam looks like, never what an intact hairline looks like, and will fire on both.'
    );
  }

  if (summary.discontinuous === 0) {
    warnings.push(
      'Every exported boundary is authentic. 6E has no positive examples of a join to learn from.'
    );
  }

  const kindsUsed = Object.keys(summary.byKind);
  if (kindsUsed.length === 1) {
    warnings.push(
      `Every exported boundary is "${kindsUsed[0]}". A hairline and a subject/background join fail in different ways, and one kind does not generalize to the others.`
    );
  }

  // A "seam here" with no signal named leaves 6E's finding head nothing to fit,
  // even though the continuity label is still usable.
  const unexplained = regions.filter(
    (region) =>
      isBoundaryTrainable(region) &&
      continuityOf(region) === BOUNDARY_CONTINUITY.DISCONTINUOUS &&
      region.boundarySignals.length === 0
  ).length;
  if (unexplained > 0) {
    warnings.push(
      `${unexplained} exported ${unexplained === 1 ? 'boundary marks' : 'boundaries mark'} a join as discontinuous without naming what shows there. The continuity label is usable; the finding type is not.`
    );
  }

  return warnings;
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

  // The boundary export already warns about a join marked discontinuous with no
  // signal named. This is the same gap on the detector side, and it matters for
  // the same reason `basis` does: `known` is a claim that the annotator holds
  // the original or generated the image, and an unexplained box gives a reviewer
  // no way to check that claim later. The reason is an audit trail, not a model
  // target — nothing trains on this text.
  const unexplained = regions.filter(
    (region) =>
      isTrainable(region) &&
      region.label === REGION_LABELS.MANIPULATED &&
      region.explanation.trim().length === 0
  ).length;
  if (unexplained > 0) {
    warnings.push(
      `${unexplained} exported ${unexplained === 1 ? 'region records' : 'regions record'} a manipulation without saying what shows there. The box still trains the detector; the call cannot be reviewed.`
    );
  }

  return warnings;
}

module.exports = {
  BOUNDARY_COLUMNS,
  BOUNDARY_CONTINUITY,
  BOUNDARY_KINDS,
  BOUNDARY_SIGNALS,
  CERTAINTIES,
  DETECTION_CLASSES,
  REGION_BASIS,
  REGION_COLUMNS,
  REGION_LABELS,
  boundaryExportWarnings,
  boundaryRows,
  isBoundaryTrainable,
  isTrainable,
  normalizeRegion,
  normalizeRegionList,
  regionExportWarnings,
  regionRows,
  summarizeBoundaries,
  summarizeRegions,
  toBoundaryCsv,
  toRegionCsv,
  toYoloLabelFiles,
  toYoloLine,
  yoloDataYaml,
};
