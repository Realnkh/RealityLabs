const test = require('node:test');
const assert = require('node:assert/strict');

const {
  compareContainers,
  describeAsset,
  digestOf,
  normalizeAsset,
  sniffContainer,
} = require('../../src/adapters/file-inspect');

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00,
]);
const PDF = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);

function isoFile(brand) {
  const bytes = Buffer.alloc(16);
  bytes.write('ftyp', 4, 'ascii');
  bytes.write(brand, 8, 'ascii');
  return bytes;
}

function webpFile() {
  const bytes = Buffer.alloc(16);
  bytes.write('RIFF', 0, 'ascii');
  bytes.write('WEBP', 8, 'ascii');
  return bytes;
}

test('sniffs common still-image containers from their magic bytes', () => {
  assert.equal(sniffContainer(JPEG).mediaType, 'image/jpeg');
  assert.equal(sniffContainer(PNG).mediaType, 'image/png');
  assert.equal(sniffContainer(webpFile()).mediaType, 'image/webp');
  assert.equal(sniffContainer(PDF).mediaType, 'application/pdf');
});

test('separates ISO base media brands rather than lumping them as mp4', () => {
  assert.equal(sniffContainer(isoFile('avif')).mediaType, 'image/avif');
  assert.equal(sniffContainer(isoFile('heic')).mediaType, 'image/heic');
  assert.equal(sniffContainer(isoFile('isom')).mediaType, 'video/mp4');
  assert.equal(sniffContainer(isoFile('qt  ')).mediaType, 'video/quicktime');
});

test('carries a modality so providers know what can be evaluated', () => {
  assert.equal(sniffContainer(JPEG).modality, 'still_image');
  assert.equal(sniffContainer(isoFile('isom')).modality, 'video');
  assert.equal(sniffContainer(PDF).modality, 'document');
});

test('an unrecognised container is null rather than a guess', () => {
  assert.equal(sniffContainer(Buffer.from([0x00, 0x01, 0x02, 0x03])), null);
  assert.equal(sniffContainer(Buffer.alloc(0)), null);
  assert.equal(sniffContainer(null), null);
});

test('the digest is stable and changes with a single byte', () => {
  const first = digestOf(JPEG);
  const altered = Buffer.from(JPEG);
  altered[7] = 0x00;

  assert.match(first, /^[0-9a-f]{64}$/);
  assert.equal(first, digestOf(Buffer.from(JPEG)));
  assert.notEqual(first, digestOf(altered));
});

test('the name is recorded as a claim and never decides the container', () => {
  const asset = describeAsset({ bytes: PDF, fileName: 'invoice.jpg' });

  assert.equal(asset.container, 'application/pdf');
  assert.equal(asset.declaredContainer, 'image/jpeg');
  assert.equal(asset.declaredExtension, '.jpg');
  assert.equal(asset.containerMatchesExtension, false);
});

test('agreement between name and container is reported as true', () => {
  const asset = describeAsset({ bytes: PNG, fileName: 'photo.PNG' });

  assert.equal(asset.container, 'image/png');
  assert.equal(asset.containerMatchesExtension, true);
});

// An untestable comparison and a failed comparison are different facts, and
// Layer 4 routes them to different evidence classes.
test('an uncomparable declaration is null, not a mismatch', () => {
  assert.equal(compareContainers('image/png', null), null);
  assert.equal(compareContainers(null, 'image/png'), null);

  const noExtension = describeAsset({ bytes: PNG, fileName: 'photo' });
  assert.equal(noExtension.containerMatchesExtension, null);

  const unknownBytes = describeAsset({
    bytes: Buffer.from([0x00, 0x01]),
    fileName: 'photo.png',
  });
  assert.equal(unknownBytes.container, null);
  assert.equal(unknownBytes.containerMatchesExtension, null);
});

test('describeAsset reports byte length and refuses non-byte input', () => {
  assert.equal(describeAsset({ bytes: JPEG }).byteLength, JPEG.length);
  assert.equal(describeAsset({ bytes: null }), null);
  assert.equal(describeAsset({}), null);
});

test('normalizeAsset rejects anything without a well-formed digest', () => {
  assert.equal(normalizeAsset(null), null);
  assert.equal(normalizeAsset({ digest: 'nope' }), null);
  assert.equal(normalizeAsset({ digest: 'a'.repeat(63) }), null);
  assert.equal(normalizeAsset({ digest: 'A'.repeat(64) }), null);
  assert.ok(normalizeAsset({ digest: 'a'.repeat(64) }));
});

test('normalizeAsset drops unknown containers and recomputes the comparison', () => {
  const normalized = normalizeAsset({
    digest: 'a'.repeat(64),
    container: 'image/not-real',
    declaredContainer: 'image/png',
    modality: 'wishful',
    containerMatchesExtension: true,
  });

  assert.equal(normalized.container, null);
  assert.equal(normalized.modality, 'unknown');
  // The claimed comparison is discarded and derived from the surviving fields.
  assert.equal(normalized.containerMatchesExtension, null);
});

test('normalizeAsset keeps a well-formed reference digest and drops a bad one', () => {
  assert.equal(
    normalizeAsset({ digest: 'a'.repeat(64), expectedDigest: 'b'.repeat(64) })
      .expectedDigest,
    'b'.repeat(64)
  );
  assert.equal(
    normalizeAsset({ digest: 'a'.repeat(64), expectedDigest: 'short' })
      .expectedDigest,
    null
  );
});
