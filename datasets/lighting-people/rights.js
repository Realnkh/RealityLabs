// The two rights axes a Layer 6A manifest carries, from DATASET_SPECIFICATION.md
// section 3.
//
// `permittedUse` is a fact about the licence, answerable by reading it.
// `trainingPermission` is a fact about a person, answerable only by that person.
// They must not collapse, because they fail for different reasons and only one
// of them is fixable by doing more work: "nobody has read the terms" is answered
// by reading them, "the terms withhold training" is answered only by finding a
// different source. It is the same distinction the evidence contract draws
// between `insufficient` and a negative result.
//
// **Attestation cannot outrank the licence.** Attesting records that you read
// the terms; it is not a power to widen them. So a fully attested source under
// `evaluation_only` stays unconfirmed no matter how carefully it was checked.
//
// Restated here rather than imported from src/training/label-store.js:
// datasets/lighting-people/ has no dependency on src/, the two corpora have
// different manifest shapes, and the shared thing is the specification, not an
// implementation. The three gates that mint `training_permission` — this one,
// the label store, and datasets/real-capture/manifest.py — have to agree on the
// rule, and each states it where its own operator will read it.

const PERMITTED_USE = Object.freeze({
  UNREVIEWED: 'unreviewed',
  TRAINING_AND_EVALUATION: 'training_and_evaluation',
  EVALUATION_ONLY: 'evaluation_only',
  PROHIBITED: 'prohibited',
});

const PERMITTED_USE_VALUES = Object.freeze(Object.values(PERMITTED_USE));

// Anything unrecognised reads as `unreviewed`. A typo must never widen a grant,
// so the failure mode of a malformed manifest is a row that cannot train rather
// than a row that trains without permission.
function normalizePermittedUse(value) {
  const candidate = String(value ?? '').trim().toLowerCase();
  return PERMITTED_USE_VALUES.includes(candidate)
    ? candidate
    : PERMITTED_USE.UNREVIEWED;
}

// `attested` is the operator's claim; the rest is what makes it checkable. An
// attestation with no licence or no terms reference is a claim with nothing
// behind it, so it degrades to unconfirmed rather than being rejected — the
// rows still build, they just cannot train.
//
// The two failure modes are reported separately because they need different
// fixes: `attestationIncomplete` is a missing record, `trainingUseNotPermitted`
// is a licence that says no.
function resolveRights({
  license = '',
  termsSnapshot = '',
  permittedUse,
  attested = false,
} = {}) {
  const licenseName = String(license ?? '').trim();
  const terms = String(termsSnapshot ?? '').trim();
  const resolvedUse = normalizePermittedUse(permittedUse);

  const attestationComplete = Boolean(attested && licenseName && terms);
  const permitsTraining = resolvedUse === PERMITTED_USE.TRAINING_AND_EVALUATION;

  return {
    license: licenseName,
    termsSnapshot: terms,
    permittedUse: resolvedUse,
    trainingPermission:
      attestationComplete && permitsTraining ? 'confirmed' : 'unconfirmed',
    attestationIncomplete: Boolean(attested) && !attestationComplete,
    trainingUseNotPermitted: attestationComplete && !permitsTraining,
  };
}

module.exports = {
  PERMITTED_USE,
  PERMITTED_USE_VALUES,
  normalizePermittedUse,
  resolveRights,
};
