// Assigns samples to train/validation/test splits by subject.
//
// Splitting by sample would put the same person in train and test: with 28
// subjects and 36 samples each, a model can memorise faces and score well
// without learning anything about illumination. Layer 6C's manifest validator
// already refuses a person_id that appears in more than one split, and this
// corpus is held to the same rule.
//
// Both samples derived from one base frame share a subject, so subject-level
// assignment also keeps a base's consistent and inconsistent pair together and
// prevents the near-identical images from straddling a split boundary.

const DEFAULT_RATIOS = Object.freeze({ train: 0.6, validation: 0.2, test: 0.2 });

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function assignSubjects(subjectIds, ratios, seed) {
  const sorted = [...subjectIds].sort();
  const random = mulberry32(seed);

  // Fisher-Yates over a sorted list keeps the shuffle reproducible for a seed.
  for (let i = sorted.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [sorted[i], sorted[j]] = [sorted[j], sorted[i]];
  }

  const total = ratios.train + ratios.validation + ratios.test;
  const trainCount = Math.max(1, Math.round((ratios.train / total) * sorted.length));
  const validationCount = Math.max(
    1,
    Math.round((ratios.validation / total) * sorted.length)
  );

  // Every split needs at least one subject, and test takes the remainder, so
  // trim train before letting test fall to zero.
  let train = sorted.slice(0, trainCount);
  let validation = sorted.slice(trainCount, trainCount + validationCount);
  let test = sorted.slice(trainCount + validationCount);

  if (test.length === 0 && train.length > 1) {
    test = train.slice(-1);
    train = train.slice(0, -1);
  }
  if (validation.length === 0 && train.length > 1) {
    validation = train.slice(-1);
    train = train.slice(0, -1);
  }

  const bySubject = new Map();
  for (const id of train) bySubject.set(id, 'train');
  for (const id of validation) bySubject.set(id, 'validation');
  for (const id of test) bySubject.set(id, 'test');
  return bySubject;
}

function assignSplits(samples, options = {}) {
  const ratios = { ...DEFAULT_RATIOS, ...(options.ratios ?? {}) };
  const seed = options.seed ?? 1;

  const subjectIds = [...new Set(samples.map((s) => s.subjectId))];
  if (subjectIds.length < 3) {
    throw new Error(
      `Need at least three subjects for a subject-disjoint split, found ${subjectIds.length}`
    );
  }

  const bySubject = assignSubjects(subjectIds, ratios, seed);
  const assigned = samples.map((sample) => ({
    ...sample,
    split: bySubject.get(sample.subjectId),
  }));

  const counts = { train: 0, validation: 0, test: 0 };
  const labelCounts = {};
  const subjectsBySplit = { train: new Set(), validation: new Set(), test: new Set() };
  for (const sample of assigned) {
    counts[sample.split] += 1;
    const key = `${sample.split}/${sample.label}`;
    labelCounts[key] = (labelCounts[key] ?? 0) + 1;
    subjectsBySplit[sample.split].add(sample.subjectId);
  }

  return {
    samples: assigned,
    summary: {
      seed,
      ratios,
      counts,
      labelCounts,
      subjects: {
        train: [...subjectsBySplit.train].sort(),
        validation: [...subjectsBySplit.validation].sort(),
        test: [...subjectsBySplit.test].sort(),
      },
    },
  };
}

// Returns the subjects that leaked across splits; empty means the split is
// clean. Callers should treat a non-empty result as a hard failure.
function findSubjectLeakage(samples) {
  const splitsBySubject = new Map();
  for (const sample of samples) {
    if (!splitsBySubject.has(sample.subjectId)) {
      splitsBySubject.set(sample.subjectId, new Set());
    }
    splitsBySubject.get(sample.subjectId).add(sample.split);
  }

  return [...splitsBySubject.entries()]
    .filter(([, splits]) => splits.size > 1)
    .map(([subjectId, splits]) => ({ subjectId, splits: [...splits].sort() }));
}

module.exports = { assignSplits, findSubjectLeakage, DEFAULT_RATIOS };
