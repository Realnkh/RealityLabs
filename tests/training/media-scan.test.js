const test = require('node:test');
const assert = require('node:assert/strict');

const {
  buildCorpus,
  inferGroundTruth,
  isMediaPath,
  mimeTypeFor,
  sampleIdFor,
  seededShuffle,
  splitFor,
} = require('../../src/training/media-scan');

function entries(...paths) {
  return paths.map((relativePath) => ({ relativePath, sizeBytes: 1024 }));
}

test('accepts common still-image formats and rejects everything else', () => {
  assert.equal(isMediaPath('a/b/photo.PNG'), true);
  assert.equal(isMediaPath('a/b/photo.jpeg'), true);
  assert.equal(isMediaPath('a/b/clip.mp4'), false);
  assert.equal(isMediaPath('a/b/notes.txt'), false);
  assert.equal(isMediaPath('a/b/no-extension'), false);
});

test('maps extensions to image mime types', () => {
  assert.equal(mimeTypeFor('x/y.jpg'), 'image/jpeg');
  assert.equal(mimeTypeFor('x/y.webp'), 'image/webp');
  assert.equal(mimeTypeFor('x/y.dat'), 'application/octet-stream');
});

test('infers folder ground truth from whole tokens, not substrings', () => {
  assert.equal(inferGroundTruth('data/synthetic/one.png'), 'synthetic');
  assert.equal(inferGroundTruth('data/ai-generated/one.png'), 'synthetic');
  assert.equal(inferGroundTruth('data/authentic/one.png'), 'authentic');
  assert.equal(inferGroundTruth('data/real_photos/one.png'), 'authentic');
  // "training" must not read as a label token, and "contains" must not read as "ai".
  assert.equal(inferGroundTruth('training/contains/one.png'), null);
  assert.equal(inferGroundTruth('unsorted/one.png'), null);
});

test('a segment carrying both label families is treated as unlabeled', () => {
  assert.equal(inferGroundTruth('data/real-vs-fake/one.png'), null);
});

test('sample ids are stable and path-unique', () => {
  assert.equal(sampleIdFor('a/photo.png'), sampleIdFor('a/photo.png'));
  assert.notEqual(sampleIdFor('a/photo.png'), sampleIdFor('b/photo.png'));
  assert.match(sampleIdFor('a/My Photo (1).png'), /^my-photo-1-[0-9a-f]{8}$/);
});

test('shuffling is deterministic for a seed and changes with the seed', () => {
  const items = Array.from({ length: 40 }, (_, index) => index);

  assert.deepEqual(seededShuffle(items, 'alpha'), seededShuffle(items, 'alpha'));
  assert.notDeepEqual(seededShuffle(items, 'alpha'), seededShuffle(items, 'beta'));
  assert.deepEqual([...seededShuffle(items, 'alpha')].sort((a, b) => a - b), items);
});

test('splits are stable per capture group and cover all three partitions', () => {
  const groups = Array.from({ length: 300 }, (_, index) => `group-${index}`);
  const assigned = groups.map((group) => splitFor(group));

  assert.equal(splitFor('group-1'), splitFor('group-1'));
  for (const split of ['train', 'validation', 'test']) {
    assert.ok(assigned.includes(split), `expected some rows in ${split}`);
  }
  const trainShare = assigned.filter((split) => split === 'train').length / 300;
  assert.ok(trainShare > 0.5 && trainShare < 0.85, `train share was ${trainShare}`);
});

test('building a corpus interleaves the classes rather than keeping folder runs', () => {
  const corpus = buildCorpus(
    entries(
      ...Array.from({ length: 12 }, (_, i) => `authentic/a-${i}.png`),
      ...Array.from({ length: 12 }, (_, i) => `synthetic/s-${i}.png`)
    )
  );

  assert.equal(corpus.counts.total, 24);
  assert.equal(corpus.counts.authentic, 12);
  assert.equal(corpus.counts.synthetic, 12);

  const truths = corpus.items.map((item) => item.groundTruth);
  const switches = truths.filter(
    (truth, index) => index > 0 && truth !== truths[index - 1]
  ).length;
  assert.ok(switches >= 6, `expected interleaving, saw ${switches} switches`);
});

test('building a corpus drops non-media entries and keeps ordering stable', () => {
  const input = entries('a/one.png', 'a/notes.txt', 'a/two.jpg');
  const first = buildCorpus(input);
  const second = buildCorpus(input);

  assert.equal(first.counts.total, 2);
  assert.deepEqual(
    first.items.map((item) => item.sampleId),
    second.items.map((item) => item.sampleId)
  );
});

test('the default corpus seed follows the Transpaency identity', () => {
  assert.equal(buildCorpus(entries('a/one.png')).seed, 'transpaency');
});

test('every corpus item starts as its own capture group', () => {
  const corpus = buildCorpus(entries('a/one.png'));
  const [item] = corpus.items;

  assert.equal(item.captureGroupId, item.sampleId);
  assert.equal(item.sourceMediaId, item.sampleId);
});
