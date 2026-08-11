// Deterministic corpus helpers for the labeling workbench.
//
// Everything here is a pure function of the relative path so that the same
// folder always produces the same sample ids, the same interleaved order, and
// the same split assignment on every machine and every run.

const MEDIA_EXTENSIONS = Object.freeze([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.bmp',
  '.avif',
]);

const MIME_TYPES = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
});

// Folder-name conventions used only to score the person labeling. This is never
// a model feature — Layer 6C must learn from pixels, not from paths.
const AUTHENTIC_TOKENS = Object.freeze([
  'authentic',
  'real',
  'genuine',
  'natural',
  'camera',
  'photo',
  'nonsynthetic',
]);

const SYNTHETIC_TOKENS = Object.freeze([
  'synthetic',
  'ai',
  'aigenerated',
  'generated',
  'fake',
  'gan',
  'diffusion',
  'deepfake',
  'midjourney',
  'stablediffusion',
  'dalle',
  'sora',
]);

function extensionOf(relativePath) {
  const name = String(relativePath).toLowerCase();
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot);
}

function isMediaPath(relativePath) {
  return MEDIA_EXTENSIONS.includes(extensionOf(relativePath));
}

function mimeTypeFor(relativePath) {
  return MIME_TYPES[extensionOf(relativePath)] || 'application/octet-stream';
}

function pathSegments(relativePath) {
  return String(relativePath)
    .split(/[\\/]+/)
    .filter(Boolean);
}

function tokensOf(segment) {
  return segment
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

// Matches whole tokens, not substrings, so "training" never reads as "train"
// style label evidence and "contains" never reads as "ai".
function inferGroundTruth(relativePath) {
  const segments = pathSegments(relativePath);
  // The file name itself is included: many corpora name files, not folders.
  for (const segment of segments) {
    const tokens = tokensOf(segment);
    const synthetic = tokens.some((token) => SYNTHETIC_TOKENS.includes(token));
    const authentic = tokens.some((token) => AUTHENTIC_TOKENS.includes(token));
    if (synthetic && !authentic) return 'synthetic';
    if (authentic && !synthetic) return 'authentic';
  }
  return null;
}

function hash32(text) {
  let hash = 0x811c9dc5;
  const value = String(text);
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function createRandom(seed) {
  let state = hash32(seed) || 0x9e3779b9;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x100000000;
  };
}

// Fisher-Yates with a seeded generator. The point of shuffling is that
// synthetic and authentic samples arrive interleaved, so the person labeling
// cannot ride a streak of one class through a whole folder.
function seededShuffle(items, seed) {
  const random = createRandom(seed);
  const shuffled = [...items];
  for (let index = shuffled.length - 1; index > 0; index--) {
    const swap = Math.floor(random() * (index + 1));
    [shuffled[index], shuffled[swap]] = [shuffled[swap], shuffled[index]];
  }
  return shuffled;
}

function slugify(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function sampleIdFor(relativePath) {
  const segments = pathSegments(relativePath);
  const fileName = segments[segments.length - 1] || 'sample';
  const stem = fileName.replace(/\.[^.]+$/, '');
  const digest = hash32(relativePath).toString(16).padStart(8, '0');
  const slug = slugify(stem);
  return slug ? `${slug}-${digest}` : `sample-${digest}`;
}

// Splits are assigned from the capture group so that, once real grouping is
// supplied, every derivative of one original lands in the same partition.
function splitFor(captureGroupId, weights = { train: 70, validation: 15, test: 15 }) {
  const total = weights.train + weights.validation + weights.test;
  const bucket = hash32(`split:${captureGroupId}`) % total;
  if (bucket < weights.train) return 'train';
  if (bucket < weights.train + weights.validation) return 'validation';
  return 'test';
}

function buildCorpusItem(entry) {
  const relativePath = String(entry.relativePath).replaceAll('\\', '/');
  const sampleId = sampleIdFor(relativePath);

  return {
    sampleId,
    relativePath,
    sizeBytes: Number(entry.sizeBytes) || 0,
    mimeType: mimeTypeFor(relativePath),
    // Without a real derivation history every file is its own capture group.
    // The export README explains why that is a pilot-only assumption.
    captureGroupId: sampleId,
    sourceMediaId: sampleId,
    split: splitFor(sampleId),
    groundTruth: inferGroundTruth(relativePath),
    folder: pathSegments(relativePath).slice(0, -1).join('/') || '.',
  };
}

function buildCorpus(entries, { seed = 'transparency' } = {}) {
  const items = entries
    .filter((entry) => isMediaPath(entry.relativePath))
    .map(buildCorpusItem);

  const ordered = seededShuffle(items, seed);
  const withGroundTruth = ordered.filter((item) => item.groundTruth);

  return {
    seed,
    items: ordered,
    counts: {
      total: ordered.length,
      withGroundTruth: withGroundTruth.length,
      authentic: withGroundTruth.filter(
        (item) => item.groundTruth === 'authentic'
      ).length,
      synthetic: withGroundTruth.filter(
        (item) => item.groundTruth === 'synthetic'
      ).length,
      train: ordered.filter((item) => item.split === 'train').length,
      validation: ordered.filter((item) => item.split === 'validation').length,
      test: ordered.filter((item) => item.split === 'test').length,
    },
  };
}

module.exports = {
  AUTHENTIC_TOKENS,
  MEDIA_EXTENSIONS,
  SYNTHETIC_TOKENS,
  buildCorpus,
  buildCorpusItem,
  hash32,
  inferGroundTruth,
  isMediaPath,
  mimeTypeFor,
  sampleIdFor,
  seededShuffle,
  splitFor,
};
