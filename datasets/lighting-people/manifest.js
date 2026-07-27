const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MANIFEST_VERSION = 1;

const IMAGE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.pgm',
  '.ppm',
  '.bmp',
  '.tif',
  '.tiff',
  '.webp',
]);

function listImageFiles(rootDir) {
  const found = [];

  function walk(currentDir) {
    for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
      const absolute = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(absolute);
      } else if (IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        found.push(path.relative(rootDir, absolute).split(path.sep).join('/'));
      }
    }
  }

  walk(rootDir);
  return found.sort();
}

function hashFile(absolutePath) {
  return crypto
    .createHash('sha256')
    .update(fs.readFileSync(absolutePath))
    .digest('hex');
}

function azimuthSeparation(conditions) {
  const azimuths = conditions
    .map((condition) => condition.lighting.azimuthDeg)
    .filter((value) => typeof value === 'number');
  if (azimuths.length < 2) return null;

  let widest = 0;
  for (let i = 0; i < azimuths.length; i += 1) {
    for (let j = i + 1; j < azimuths.length; j += 1) {
      widest = Math.max(widest, Math.abs(azimuths[i] - azimuths[j]));
    }
  }
  return widest;
}

function buildLightingGroups(images) {
  const bySubject = new Map();
  for (const image of images) {
    if (!bySubject.has(image.subjectId)) bySubject.set(image.subjectId, []);
    bySubject.get(image.subjectId).push(image);
  }

  const groups = [];
  for (const [subjectId, subjectImages] of bySubject) {
    const byCondition = new Map();
    for (const image of subjectImages) {
      if (!byCondition.has(image.conditionId)) {
        byCondition.set(image.conditionId, image);
      }
    }
    if (byCondition.size < 2) continue;

    const conditions = [...byCondition.values()].map((image) => ({
      conditionId: image.conditionId,
      relativePath: image.relativePath,
      lighting: image.lighting,
    }));

    groups.push({
      subjectId,
      conditionCount: conditions.length,
      maxAzimuthSeparationDeg: azimuthSeparation(conditions),
      conditions,
    });
  }

  return groups.sort((a, b) => a.subjectId.localeCompare(b.subjectId));
}

function assembleManifest({ source, adapter, images }) {
  const groups = buildLightingGroups(images);
  return {
    manifestVersion: MANIFEST_VERSION,
    purpose:
      'Ground-truth people-under-varied-lighting corpus for Layer 6A lighting-consistency model development.',
    source,
    adapter: {
      id: adapter.id,
      label: adapter.label,
      subjectKind: adapter.subjectKind,
    },
    counts: {
      images: images.length,
      subjects: new Set(images.map((image) => image.subjectId)).size,
      conditions: new Set(images.map((image) => image.conditionId)).size,
      multiConditionSubjects: groups.length,
    },
    images,
    lightingGroups: groups,
  };
}

function buildManifest({ rootDir, adapter, source, hash = true }) {
  const relativePaths = listImageFiles(rootDir);
  const images = [];
  const skipped = [];

  for (const relativePath of relativePaths) {
    const parsed = adapter.parse(relativePath);
    if (!parsed) {
      skipped.push(relativePath);
      continue;
    }
    images.push({
      relativePath,
      subjectId: parsed.subjectId,
      conditionId: parsed.conditionId,
      pose: parsed.pose ?? null,
      lighting: parsed.lighting,
      variant: parsed.variant ?? null,
      sha256: hash ? hashFile(path.join(rootDir, relativePath)) : null,
    });
  }

  return {
    manifest: assembleManifest({ source, adapter, images }),
    skipped,
  };
}

module.exports = {
  MANIFEST_VERSION,
  IMAGE_EXTENSIONS,
  listImageFiles,
  buildLightingGroups,
  assembleManifest,
  buildManifest,
};
