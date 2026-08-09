// File-inspect adapter.
//
// Turns raw bytes into the asset descriptor a validation session binds against.
// It is a pure function of the bytes and the claimed file name: no filesystem,
// no Electron, no retention. The caller reads the file, passes the bytes here,
// and drops them.
//
// This adapter exists because the screen-capture path is structurally capped at
// A0 — rendered pixels carry no source bytes, so provenance and integrity can
// never be more than `insufficient` there. Exact bytes are what lift an
// observation to A1 and make a cryptographic binding possible.
//
// Two rules shape everything below:
//
//   1. The file name is a *claim about* the file, never a fact about it. The
//      container is sniffed from the bytes; the extension is recorded
//      separately so the two can be compared and disagree.
//   2. Nothing here is a visual feature. Container, extension, and byte length
//      are structural facts for Layers 3 and 4. Layer 6C must not see them —
//      see invariant 6 in CLAUDE.md.

const { createHash } = require('node:crypto');

const DIGEST_ALGORITHM = 'sha-256';

// Extension → the container the name *claims*. Untrusted by construction.
const DECLARED_CONTAINERS = Object.freeze({
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.heic': 'image/heic',
  '.heif': 'image/heic',
  '.avif': 'image/avif',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.pdf': 'application/pdf',
});

function bytesAt(bytes, signature, offset = 0) {
  if (!bytes || bytes.length < offset + signature.length) return false;
  for (let index = 0; index < signature.length; index++) {
    if (bytes[offset + index] !== signature[index]) return false;
  }
  return true;
}

function asciiAt(bytes, offset, length) {
  if (!bytes || bytes.length < offset + length) return '';
  let text = '';
  for (let index = 0; index < length; index++) {
    text += String.fromCharCode(bytes[offset + index]);
  }
  return text;
}

// ISO base media files all begin with a `ftyp` box at offset 4; only the brand
// distinguishes HEIF from AVIF from MP4, so brand order matters below.
function isoBrand(bytes, brands) {
  if (!bytesAt(bytes, [0x66, 0x74, 0x79, 0x70], 4)) return false;
  return brands.includes(asciiAt(bytes, 8, 4));
}

const SIGNATURES = Object.freeze([
  {
    mediaType: 'image/jpeg',
    label: 'JPEG',
    modality: 'still_image',
    match: (bytes) => bytesAt(bytes, [0xff, 0xd8, 0xff]),
  },
  {
    mediaType: 'image/png',
    label: 'PNG',
    modality: 'still_image',
    match: (bytes) =>
      bytesAt(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  },
  {
    mediaType: 'image/gif',
    label: 'GIF',
    modality: 'still_image',
    match: (bytes) => bytesAt(bytes, [0x47, 0x49, 0x46, 0x38]),
  },
  {
    mediaType: 'image/webp',
    label: 'WebP',
    modality: 'still_image',
    match: (bytes) =>
      bytesAt(bytes, [0x52, 0x49, 0x46, 0x46]) && asciiAt(bytes, 8, 4) === 'WEBP',
  },
  {
    mediaType: 'image/bmp',
    label: 'BMP',
    modality: 'still_image',
    match: (bytes) => bytesAt(bytes, [0x42, 0x4d]),
  },
  {
    mediaType: 'image/tiff',
    label: 'TIFF',
    modality: 'still_image',
    match: (bytes) =>
      bytesAt(bytes, [0x49, 0x49, 0x2a, 0x00]) ||
      bytesAt(bytes, [0x4d, 0x4d, 0x00, 0x2a]),
  },
  {
    mediaType: 'image/avif',
    label: 'AVIF',
    modality: 'still_image',
    match: (bytes) => isoBrand(bytes, ['avif', 'avis']),
  },
  {
    mediaType: 'image/heic',
    label: 'HEIF',
    modality: 'still_image',
    match: (bytes) =>
      isoBrand(bytes, ['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1']),
  },
  {
    mediaType: 'video/quicktime',
    label: 'QuickTime',
    modality: 'video',
    match: (bytes) => isoBrand(bytes, ['qt  ']),
  },
  {
    mediaType: 'video/mp4',
    label: 'MP4',
    modality: 'video',
    match: (bytes) =>
      isoBrand(bytes, ['isom', 'iso2', 'mp41', 'mp42', 'avc1', 'M4V ']),
  },
  {
    mediaType: 'application/pdf',
    label: 'PDF',
    modality: 'document',
    match: (bytes) => bytesAt(bytes, [0x25, 0x50, 0x44, 0x46]),
  },
]);

const SUPPORTED_CONTAINERS = Object.freeze(
  SIGNATURES.map((signature) => signature.mediaType)
);

function extensionOf(fileName) {
  const name = String(fileName || '').toLowerCase();
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot);
}

// The bytes decide. A name never gets a vote here.
function sniffContainer(bytes) {
  const signature = SIGNATURES.find((candidate) => candidate.match(bytes));
  if (!signature) return null;
  return {
    mediaType: signature.mediaType,
    label: signature.label,
    modality: signature.modality,
  };
}

function declaredContainerFor(fileName) {
  return DECLARED_CONTAINERS[extensionOf(fileName)] || null;
}

function digestOf(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

// `null` means "could not be compared", which is not the same fact as a
// mismatch. Only an explicit `false` is a finding; Layer 4 keeps the two apart
// rather than letting an unrecognised container read as a contradiction.
function compareContainers(sniffed, declared) {
  if (!sniffed || !declared) return null;
  return sniffed === declared;
}

function describeAsset({ bytes, fileName = '', sampledAt = Date.now() } = {}) {
  if (!bytes || typeof bytes.length !== 'number') return null;

  const container = sniffContainer(bytes);
  const declaredContainer = declaredContainerFor(fileName);

  return {
    digest: digestOf(bytes),
    digestAlgorithm: DIGEST_ALGORITHM,
    byteLength: bytes.length,
    container: container?.mediaType || null,
    containerLabel: container?.label || null,
    // Modality drives which providers can say anything at all. An unrecognised
    // container is `unknown`, not a guess drawn from the extension.
    modality: container?.modality || 'unknown',
    declaredExtension: extensionOf(fileName) || null,
    declaredContainer,
    containerMatchesExtension: compareContainers(
      container?.mediaType || null,
      declaredContainer
    ),
    sampledAt: Number.isFinite(sampledAt) ? sampledAt : Date.now(),
  };
}

// Re-validation at the process boundary, mirroring how model results are
// re-normalized before they reach a layer. An asset arriving from anywhere
// other than `describeAsset` is treated as untrusted input.
function normalizeAsset(value) {
  if (!value || typeof value !== 'object') return null;
  if (typeof value.digest !== 'string' || !/^[0-9a-f]{64}$/.test(value.digest)) {
    return null;
  }

  const container =
    typeof value.container === 'string' &&
    SUPPORTED_CONTAINERS.includes(value.container)
      ? value.container
      : null;
  const declaredContainer =
    typeof value.declaredContainer === 'string' &&
    SUPPORTED_CONTAINERS.includes(value.declaredContainer)
      ? value.declaredContainer
      : null;
  const byteLength = Number(value.byteLength);
  const expectedDigest =
    typeof value.expectedDigest === 'string' &&
    /^[0-9a-f]{64}$/.test(value.expectedDigest)
      ? value.expectedDigest
      : null;

  return {
    digest: value.digest,
    digestAlgorithm: DIGEST_ALGORITHM,
    byteLength: Number.isFinite(byteLength) && byteLength >= 0 ? byteLength : 0,
    container,
    containerLabel:
      typeof value.containerLabel === 'string'
        ? value.containerLabel.slice(0, 40)
        : null,
    modality: ['still_image', 'video', 'document', 'unknown'].includes(
      value.modality
    )
      ? value.modality
      : 'unknown',
    declaredExtension:
      typeof value.declaredExtension === 'string'
        ? value.declaredExtension.slice(0, 16)
        : null,
    declaredContainer,
    containerMatchesExtension: compareContainers(container, declaredContainer),
    expectedDigest,
    sampledAt: Number(value.sampledAt) || Date.now(),
  };
}

module.exports = {
  DIGEST_ALGORITHM,
  SUPPORTED_CONTAINERS,
  compareContainers,
  describeAsset,
  digestOf,
  normalizeAsset,
  sniffContainer,
};
