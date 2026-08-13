// Labeling-session state and Layer 6C manifest export.
//
// This module is deliberately separate from the observation pipeline. The
// pipeline observes a live screen and retains nothing; this tool curates a
// training corpus that already exists on disk. It records decisions about
// files, never media bytes, and it writes only a manifest and a session log.
//
// The rights gate in DATASET_SPECIFICATION.md is enforced by defaulting every
// row to training_permission=unconfirmed. An unconfirmed row is excluded from
// training and evaluation, so an unattested corpus cannot silently become a
// training set.

const { MANIPULATION_TYPES: RUNTIME_MANIPULATION_TYPES } = require(
  '../layers/layer-06-manipulation-analysis/layer-06c-synthetic-media-detection/model-result'
);

const HUMAN_LABELS = Object.freeze({
  AUTHENTIC: 'authentic',
  SYNTHETIC: 'synthetic',
  UNSURE: 'unsure',
  SKIP: 'skip',
});

// The dataset label set from DATASET_SPECIFICATION.md section 1. It is narrower
// than the runtime finding enum: 'unknown_synthetic_signal' is something a model
// may report, never something a person should file a training sample under.
const DATASET_MANIPULATION_TYPES = Object.freeze([
  'fully_synthetic',
  'face_swap',
  'face_reenactment',
  'inpainting',
  'generative_edit',
  'synthetic_background',
]);

// What the source's terms actually permit, read off a terms snapshot. This is a
// second axis beside `trainingPermission`, which records only whether a human
// has attested. Both block training when they are not satisfied, but they are
// different facts and must not collapse: "nobody has read the licence" is
// answerable by reading it, "the licence withholds training" is answerable only
// by relicensing.
//
// `evaluation_only` earns its place because good public corpora are routinely
// released under exactly that condition, and section 7 of
// DATASET_SPECIFICATION.md wants a separately reviewed release set. Filing such
// a corpus as unreviewed throws away a usable release set; filing it as
// permitted breaches the terms. Neither is recoverable once the corpus is on
// disk and the reason is only in someone's memory.
const PERMITTED_USE = Object.freeze({
  UNREVIEWED: 'unreviewed',
  TRAINING_AND_EVALUATION: 'training_and_evaluation',
  EVALUATION_ONLY: 'evaluation_only',
  PROHIBITED: 'prohibited',
});

const MANIFEST_COLUMNS = Object.freeze([
  'media_path',
  'sample_id',
  'label',
  'manipulation_type',
  'split',
  'source_id',
  'source_media_id',
  'capture_group_id',
  'derived_from_id',
  'person_id',
  'scene_id',
  'prompt_id',
  'generator_provider',
  'generator_family',
  'generator_model_version',
  'generation_date',
  'original_format',
  'width',
  'height',
  'license',
  'terms_snapshot',
  'permitted_use',
  'training_permission',
  'provenance_signal_state',
  'transformation_history',
]);

const EXPORTABLE_LABELS = new Set([
  HUMAN_LABELS.AUTHENTIC,
  HUMAN_LABELS.SYNTHETIC,
]);

const DEFAULT_RIGHTS = Object.freeze({
  sourceId: 'unspecified-collection',
  license: 'unspecified',
  termsSnapshot: '',
  permittedUse: PERMITTED_USE.UNREVIEWED,
  trainingPermission: 'unconfirmed',
  generatorProvider: 'unknown',
  generatorFamily: 'unknown',
  generatorModelVersion: 'unknown',
  provenanceSignalState: 'unaudited',
});

function isValidLabel(label) {
  return Object.values(HUMAN_LABELS).includes(label);
}

function normalizeManipulationType(value, label) {
  if (label !== HUMAN_LABELS.SYNTHETIC) return 'none';
  return DATASET_MANIPULATION_TYPES.includes(value) ? value : 'fully_synthetic';
}

function formatOf(relativePath) {
  const match = /\.([a-z0-9]+)$/i.exec(String(relativePath));
  if (!match) return 'unknown';
  const extension = match[1].toLowerCase();
  return extension === 'jpg' ? 'jpeg' : extension;
}

function normalizeLabelEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (!isValidLabel(entry.label)) return null;
  if (typeof entry.sampleId !== 'string' || entry.sampleId.length === 0) {
    return null;
  }

  return {
    sampleId: entry.sampleId.slice(0, 128),
    label: entry.label,
    manipulationType: normalizeManipulationType(
      entry.manipulationType,
      entry.label
    ),
    // How sure the person was. Recorded for auditing hard samples; it is not a
    // model target.
    certainty: ['low', 'medium', 'high'].includes(entry.certainty)
      ? entry.certainty
      : 'medium',
    width: Number.isFinite(Number(entry.width)) ? Math.max(0, Math.round(Number(entry.width))) : 0,
    height: Number.isFinite(Number(entry.height))
      ? Math.max(0, Math.round(Number(entry.height)))
      : 0,
    decidedAt: Number.isFinite(Number(entry.decidedAt))
      ? Number(entry.decidedAt)
      : Date.now(),
    elapsedMs: Number.isFinite(Number(entry.elapsedMs))
      ? Math.max(0, Math.round(Number(entry.elapsedMs)))
      : 0,
    notes: typeof entry.notes === 'string' ? entry.notes.slice(0, 280) : '',
  };
}

function normalizeRights(rights = {}) {
  const merged = { ...DEFAULT_RIGHTS, ...rights };
  const permittedUse = Object.values(PERMITTED_USE).includes(merged.permittedUse)
    ? merged.permittedUse
    : PERMITTED_USE.UNREVIEWED;

  return {
    ...merged,
    permittedUse,
    // Attestation cannot outrank the licence. A person may decline to confirm
    // rights the terms do grant, so `confirmed` still requires an explicit
    // attestation; a person may not confirm rights the terms withhold, so
    // anything short of training_and_evaluation collapses to unconfirmed right
    // here. Catching it only in validate_manifest.py would be too late — by then
    // the corpus is assembled and the manifest reads as attested.
    trainingPermission:
      merged.trainingPermission === 'confirmed' &&
      permittedUse === PERMITTED_USE.TRAINING_AND_EVALUATION
        ? 'confirmed'
        : 'unconfirmed',
  };
}

// Scoreboard for the person labeling: coverage plus, where the corpus carries
// folder-derived ground truth, how their calls compare against it.
function summarize({ items = [], labels = {} }) {
  const counts = {
    total: items.length,
    labeled: 0,
    authentic: 0,
    synthetic: 0,
    unsure: 0,
    skipped: 0,
  };
  const matrix = {
    authenticAsAuthentic: 0,
    authenticAsSynthetic: 0,
    syntheticAsSynthetic: 0,
    syntheticAsAuthentic: 0,
  };
  let scored = 0;
  let totalElapsedMs = 0;

  for (const item of items) {
    const entry = labels[item.sampleId];
    if (!entry) continue;

    counts.labeled++;
    totalElapsedMs += entry.elapsedMs || 0;
    if (entry.label === HUMAN_LABELS.AUTHENTIC) counts.authentic++;
    if (entry.label === HUMAN_LABELS.SYNTHETIC) counts.synthetic++;
    if (entry.label === HUMAN_LABELS.UNSURE) counts.unsure++;
    if (entry.label === HUMAN_LABELS.SKIP) counts.skipped++;

    if (!item.groundTruth || !EXPORTABLE_LABELS.has(entry.label)) continue;
    scored++;
    if (item.groundTruth === 'authentic') {
      if (entry.label === 'authentic') matrix.authenticAsAuthentic++;
      else matrix.authenticAsSynthetic++;
    } else if (item.groundTruth === 'synthetic') {
      if (entry.label === 'synthetic') matrix.syntheticAsSynthetic++;
      else matrix.syntheticAsAuthentic++;
    }
  }

  const correct = matrix.authenticAsAuthentic + matrix.syntheticAsSynthetic;
  const authenticSeen =
    matrix.authenticAsAuthentic + matrix.authenticAsSynthetic;
  const syntheticSeen =
    matrix.syntheticAsSynthetic + matrix.syntheticAsAuthentic;

  return {
    counts,
    scored,
    matrix,
    accuracy: scored > 0 ? correct / scored : null,
    authenticRecall:
      authenticSeen > 0 ? matrix.authenticAsAuthentic / authenticSeen : null,
    syntheticRecall:
      syntheticSeen > 0 ? matrix.syntheticAsSynthetic / syntheticSeen : null,
    exportableRows: Object.values(labels).filter((entry) =>
      EXPORTABLE_LABELS.has(entry.label)
    ).length,
    medianSecondsPerItem:
      counts.labeled > 0
        ? Number((totalElapsedMs / counts.labeled / 1000).toFixed(2))
        : null,
  };
}

function manifestRows({ items = [], labels = {}, rights = {} }) {
  const resolved = normalizeRights(rights);

  return items
    .map((item) => {
      const entry = labels[item.sampleId];
      if (!entry || !EXPORTABLE_LABELS.has(entry.label)) return null;

      const synthetic = entry.label === HUMAN_LABELS.SYNTHETIC;
      return {
        media_path: item.relativePath,
        sample_id: item.sampleId,
        label: entry.label,
        manipulation_type: entry.manipulationType,
        split: item.split,
        source_id: resolved.sourceId,
        source_media_id: item.sourceMediaId,
        capture_group_id: item.captureGroupId,
        derived_from_id: '',
        person_id: '',
        scene_id: '',
        prompt_id: '',
        generator_provider: synthetic ? resolved.generatorProvider : 'none',
        generator_family: synthetic ? resolved.generatorFamily : 'none',
        generator_model_version: synthetic
          ? resolved.generatorModelVersion
          : 'none',
        generation_date: '',
        original_format: formatOf(item.relativePath),
        width: entry.width || '',
        height: entry.height || '',
        license: resolved.license,
        terms_snapshot: resolved.termsSnapshot,
        permitted_use: resolved.permittedUse,
        training_permission: resolved.trainingPermission,
        provenance_signal_state: resolved.provenanceSignalState,
        transformation_history: 'original',
      };
    })
    .filter(Boolean);
}

function csvCell(value) {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function toCsv(rows) {
  const lines = [MANIFEST_COLUMNS.join(',')];
  for (const row of rows) {
    lines.push(MANIFEST_COLUMNS.map((column) => csvCell(row[column])).join(','));
  }
  return `${lines.join('\n')}\n`;
}

// Blocking problems the exported manifest carries. These are reported in the UI
// rather than silently fixed, because every one of them needs a human decision.
function exportWarnings({ rows, rights }) {
  const resolved = normalizeRights(rights);
  const warnings = [];

  if (rows.length === 0) {
    warnings.push('No exportable rows: nothing has been labeled yet.');
    return warnings;
  }

  // Named before the attestation warning, because when the terms are the
  // blocker "attest the rights" is the wrong instruction — there is nothing to
  // attest to.
  if (resolved.permittedUse === PERMITTED_USE.EVALUATION_ONLY) {
    warnings.push(
      'permitted_use is evaluation_only: these rows may back a release evaluation set, but no attestation puts them into training.'
    );
  } else if (resolved.permittedUse === PERMITTED_USE.PROHIBITED) {
    warnings.push(
      'permitted_use is prohibited: the recorded terms do not cover this project, so these rows should not be exported at all.'
    );
  }

  if (resolved.trainingPermission !== 'confirmed') {
    warnings.push(
      'training_permission is unconfirmed, so validate_manifest.py will exclude every row. Attest the rights before training.'
    );
  }
  if (!resolved.termsSnapshot) {
    warnings.push(
      'terms_snapshot is empty. Record a stable local or published terms reference.'
    );
  }

  const syntheticRows = rows.filter((row) => row.label === 'synthetic');
  if (
    syntheticRows.length > 0 &&
    syntheticRows.every((row) => row.generator_family === 'unknown')
  ) {
    warnings.push(
      'Every synthetic row shares generator_family=unknown, so validation and test are not held-out-generator splits.'
    );
  }

  if (rows.some((row) => row.capture_group_id === row.sample_id)) {
    warnings.push(
      'capture_group_id defaults to sample_id: derivatives of one original are not grouped, so split leakage is not yet controlled.'
    );
  }

  if (rows.some((row) => !row.width || !row.height)) {
    warnings.push(
      'Some rows have no stored dimensions. Open those samples so the workbench can read them.'
    );
  }

  const authenticCount = rows.length - syntheticRows.length;
  const minorityShare =
    Math.min(authenticCount, syntheticRows.length) / rows.length;
  if (minorityShare < 0.2) {
    warnings.push(
      'One label makes up over 80% of the rows. Balance the corpus before training.'
    );
  }

  return warnings;
}

function createSession({ corpusRoot, seed, createdAt = Date.now() }) {
  return {
    version: 1,
    kind: 'transpaency-label-session',
    corpusRoot,
    seed,
    createdAt,
    updatedAt: createdAt,
    rights: { ...DEFAULT_RIGHTS },
    labels: {},
  };
}

function normalizeSession(value) {
  if (!value || typeof value !== 'object') return null;
  if (value.kind !== 'transpaency-label-session') return null;

  const labels = {};
  for (const entry of Object.values(value.labels || {})) {
    const normalized = normalizeLabelEntry(entry);
    if (normalized) labels[normalized.sampleId] = normalized;
  }

  return {
    version: 1,
    kind: 'transpaency-label-session',
    corpusRoot: typeof value.corpusRoot === 'string' ? value.corpusRoot : '',
    seed: typeof value.seed === 'string' ? value.seed : 'transpaency',
    createdAt: Number(value.createdAt) || Date.now(),
    updatedAt: Number(value.updatedAt) || Date.now(),
    rights: normalizeRights(value.rights),
    labels,
  };
}

module.exports = {
  DATASET_MANIPULATION_TYPES,
  DEFAULT_RIGHTS,
  HUMAN_LABELS,
  MANIFEST_COLUMNS,
  PERMITTED_USE,
  RUNTIME_MANIPULATION_TYPES,
  createSession,
  exportWarnings,
  manifestRows,
  normalizeLabelEntry,
  normalizeRights,
  normalizeSession,
  summarize,
  toCsv,
};
