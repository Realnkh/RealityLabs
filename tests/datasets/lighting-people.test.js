const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  ADAPTERS,
  adapterById,
  detectAdapter,
} = require('../../datasets/lighting-people/adapters');
const {
  buildLightingGroups,
  buildManifest,
  listImageFiles,
} = require('../../datasets/lighting-people/manifest');
const {
  parseArgs: parseBuildManifestArgs,
} = require('../../datasets/lighting-people/build-manifest');
const {
  normalizePermittedUse,
  resolveRights,
} = require('../../datasets/lighting-people/rights');

function writeTree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lighting-people-'));
  for (const [relativePath, contents] of Object.entries(files)) {
    const absolute = path.join(root, relativePath);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, contents);
  }
  return root;
}

test('Yale B adapter parses illumination direction from filenames', () => {
  const adapter = adapterById('extended-yale-b');

  assert.deepEqual(adapter.parse('yaleB01/yaleB01_P00A+035E+40.pgm'), {
    subjectId: 'yaleB01',
    pose: 'P00',
    conditionId: 'A+035E+40',
    lighting: {
      kind: 'single_directional_source',
      azimuthDeg: 35,
      elevationDeg: 40,
    },
  });

  assert.equal(
    adapter.parse('yaleB02/yaleB02_P00_Ambient.pgm').lighting.kind,
    'ambient'
  );
  assert.equal(adapter.parse('notes/readme.txt'), null);
});

// Paths below are verbatim from the extracted ExtendedYaleB.tar.bz2 archive
// (infohash 06e479f3...), which parsed all 16380 images with zero skips.
test('Yale B adapter handles real archive paths and both angle signs', () => {
  const adapter = adapterById('extended-yale-b');
  const at = (p) => adapter.parse(`ExtendedYaleB/${p}`);

  const negAz = at('yaleB37/yaleB37_P06A-110E+40.pgm');
  assert.equal(negAz.subjectId, 'yaleB37');
  assert.equal(negAz.pose, 'P06');
  assert.equal(negAz.lighting.azimuthDeg, -110);
  assert.equal(negAz.lighting.elevationDeg, 40);

  const negBoth = at('yaleB37/yaleB37_P00A-070E-35.pgm');
  assert.equal(negBoth.lighting.azimuthDeg, -70);
  assert.equal(negBoth.lighting.elevationDeg, -35);

  // Zero must stay 0, not -0 or NaN, for either component.
  const zero = at('yaleB37/yaleB37_P07A-025E+00.pgm');
  assert.equal(zero.lighting.elevationDeg, 0);
  assert.ok(!Object.is(zero.lighting.elevationDeg, -0));

  // The rig's extremes, per the parsed corpus.
  assert.equal(at('yaleB11/yaleB11_P00A+130E+20.pgm').lighting.azimuthDeg, 130);
  assert.equal(at('yaleB11/yaleB11_P00A+000E+90.pgm').lighting.elevationDeg, 90);

  // Per-pose .info sidecars must not enter the image corpus.
  assert.equal(at('yaleB37/yaleB37_P05.info'), null);
});

// yaleB16 is the one subject whose poses run P01..P09 with no P00, so any
// "frontal = P00" filter silently drops it. Guard the assumption explicitly.
test('Yale B pose labels are not guaranteed to include P00', () => {
  const adapter = adapterById('extended-yale-b');

  const p09 = adapter.parse('ExtendedYaleB/yaleB16/yaleB16_P09A+000E+00.pgm');
  assert.equal(p09.subjectId, 'yaleB16');
  assert.equal(p09.pose, 'P09');
  assert.equal(p09.lighting.azimuthDeg, 0);
  assert.equal(p09.lighting.elevationDeg, 0);
});

test('Multi-Illumination adapter parses scene and light index', () => {
  const parsed = adapterById('mit-multi-illumination').parse(
    'kingston_dining10/dir_17_mip5.jpg'
  );

  assert.equal(parsed.subjectId, 'kingston_dining10');
  assert.equal(parsed.conditionId, 'dir_17');
  assert.equal(parsed.lighting.sourceIndex, 17);
  assert.equal(parsed.variant.mip, 5);
});

// Paths below are verbatim from the SDK's tests/data fixtures, so this case is
// pinned to real filenames rather than ones written from documentation.
test('Multi-Illumination adapter handles real SDK fixture paths', () => {
  const adapter = adapterById('mit-multi-illumination');

  const mip6 = adapter.parse('everett_kitchen2/dir_0_mip6.jpg');
  assert.equal(mip6.subjectId, 'everett_kitchen2');
  assert.equal(mip6.lighting.sourceIndex, 0);
  assert.equal(mip6.variant.mip, 6);

  const mip7 = adapter.parse('everett_kitchen2_golden/dir_24_mip7.jpg');
  assert.equal(mip7.subjectId, 'everett_kitchen2_golden');
  assert.equal(mip7.lighting.sourceIndex, 24);
  assert.equal(mip7.variant.mip, 7);

  // Chrome light probes live one directory deeper and are not scene images.
  assert.equal(
    adapter.parse('everett_kitchen2/probes/dir_0_chrome32.jpg'),
    null
  );
  assert.equal(adapter.parse('everett_kitchen2/thumb.jpg'), null);
  assert.equal(adapter.parse('everett_kitchen2/materials_mip4.png'), null);
});

test('Multi-Illumination is not recorded as containing human subjects', () => {
  assert.equal(
    adapterById('mit-multi-illumination').subjectKind,
    'indoor_scene_no_human_subject'
  );
});

test('generic adapter maps named lighting directions to angles', () => {
  const adapter = adapterById('subject-condition-folders');

  assert.deepEqual(adapter.parse('subject-04/left/frame.png').lighting, {
    kind: 'named_direction',
    azimuthDeg: -90,
    elevationDeg: 0,
  });
  assert.equal(
    adapter.parse('subject-04/warehouse-mixed/frame.png').lighting.kind,
    'unspecified'
  );
});

test('adapter detection prefers the layout with the most matches', () => {
  const detected = detectAdapter([
    'yaleB01/yaleB01_P00A+000E+00.pgm',
    'yaleB01/yaleB01_P00A+070E+45.pgm',
    'yaleB01/yaleB01_P00_Ambient.pgm',
  ]);

  assert.equal(detected.id, 'extended-yale-b');
  assert.equal(detectAdapter(['loose-file.png']), null);
});

test('every adapter exposes the shared interface', () => {
  for (const adapter of ADAPTERS) {
    assert.equal(typeof adapter.id, 'string');
    assert.equal(typeof adapter.label, 'string');
    assert.equal(typeof adapter.subjectKind, 'string');
    assert.equal(typeof adapter.parse, 'function');
  }
});

test('lighting groups keep only subjects with two or more conditions', () => {
  const groups = buildLightingGroups([
    {
      subjectId: 'subject-a',
      conditionId: 'left',
      relativePath: 'a/left/1.png',
      lighting: { azimuthDeg: -90 },
    },
    {
      subjectId: 'subject-a',
      conditionId: 'right',
      relativePath: 'a/right/1.png',
      lighting: { azimuthDeg: 90 },
    },
    {
      subjectId: 'subject-b',
      conditionId: 'front',
      relativePath: 'b/front/1.png',
      lighting: { azimuthDeg: 0 },
    },
  ]);

  assert.equal(groups.length, 1);
  assert.equal(groups[0].subjectId, 'subject-a');
  assert.equal(groups[0].maxAzimuthSeparationDeg, 180);
});

test('azimuth separation is null when directions are unknown', () => {
  const groups = buildLightingGroups([
    {
      subjectId: 'scene-1',
      conditionId: 'dir_0',
      relativePath: 'scene-1/dir_0_mip5.jpg',
      lighting: { azimuthDeg: null },
    },
    {
      subjectId: 'scene-1',
      conditionId: 'dir_9',
      relativePath: 'scene-1/dir_9_mip5.jpg',
      lighting: { azimuthDeg: null },
    },
  ]);

  assert.equal(groups[0].maxAzimuthSeparationDeg, null);
});

test('listImageFiles finds nested images and ignores non-images', () => {
  const root = writeTree({
    'subject-01/left/frame.png': 'a',
    'subject-01/right/frame.png': 'b',
    'subject-01/notes.txt': 'ignore me',
  });

  assert.deepEqual(listImageFiles(root), [
    'subject-01/left/frame.png',
    'subject-01/right/frame.png',
  ]);
});

test('buildManifest records provenance, hashes, and skipped files', () => {
  const root = writeTree({
    'subject-01/left/frame.png': 'left-pixels',
    'subject-01/right/frame.png': 'right-pixels',
    'stray.png': 'unparseable',
  });

  const { manifest, skipped } = buildManifest({
    rootDir: root,
    adapter: adapterById('subject-condition-folders'),
    source: {
      datasetId: 'test-corpus',
      license: 'research-use-agreement',
      sourceUrl: 'https://example.invalid/dataset',
      termsSnapshot: 'terms/test-v1.txt',
      trainingPermission: 'confirmed',
    },
  });

  assert.equal(manifest.manifestVersion, 1);
  assert.equal(manifest.source.license, 'research-use-agreement');
  assert.equal(manifest.source.termsSnapshot, 'terms/test-v1.txt');
  assert.equal(manifest.source.trainingPermission, 'confirmed');
  assert.equal(manifest.counts.images, 2);
  assert.equal(manifest.counts.subjects, 1);
  assert.equal(manifest.counts.multiConditionSubjects, 1);
  assert.match(manifest.images[0].sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(skipped, ['stray.png']);
});

test('buildManifest can skip hashing', () => {
  const root = writeTree({ 'subject-01/front/frame.png': 'pixels' });
  const { manifest } = buildManifest({
    rootDir: root,
    adapter: adapterById('subject-condition-folders'),
    hash: false,
    source: { datasetId: 'test-corpus', license: 'test' },
  });

  assert.equal(manifest.images[0].sha256, null);
});

test('manifest CLI records training permission only after explicit attestation', () => {
  const unattested = parseBuildManifestArgs([
    '--root',
    'images',
    '--license',
    'research-use',
    '--terms-snapshot',
    'terms/v1.txt',
  ]);
  const attested = parseBuildManifestArgs([
    '--root',
    'images',
    '--license',
    'research-use',
    '--terms-snapshot',
    'terms/v1.txt',
    '--confirm-training-permission',
  ]);

  assert.equal(unattested['confirm-training-permission'], undefined);
  assert.equal(attested['confirm-training-permission'], true);
});

test('manifest CLI carries the permitted-use flag through', () => {
  const flags = parseBuildManifestArgs([
    '--root',
    'images',
    '--license',
    'research-use',
    '--terms-snapshot',
    'terms/v1.txt',
    '--permitted-use',
    'evaluation_only',
  ]);

  assert.equal(flags['permitted-use'], 'evaluation_only');
  assert.equal(
    parseBuildManifestArgs(['--root', 'images'])['permitted-use'],
    undefined,
    'absent means unreviewed, resolved downstream'
  );
});

// The two axes fail for different reasons and only one is fixable by attesting,
// so a gate that reports them as one flag sends people to the wrong repair.
test('the rights gate keeps the licence and the attestation apart', () => {
  const complete = {
    license: 'research-use',
    termsSnapshot: 'terms/v1.txt',
    permittedUse: 'training_and_evaluation',
    attested: true,
  };

  assert.equal(resolveRights(complete).trainingPermission, 'confirmed');
  assert.equal(resolveRights({}).trainingPermission, 'unconfirmed');
  assert.equal(
    resolveRights({ ...complete, attested: false }).trainingPermission,
    'unconfirmed',
    'permissive terms do not attest themselves'
  );

  const restricted = resolveRights({
    ...complete,
    permittedUse: 'evaluation_only',
  });
  assert.equal(restricted.trainingPermission, 'unconfirmed');
  assert.equal(
    restricted.trainingUseNotPermitted,
    true,
    'a licence that says no is named as such'
  );
  assert.equal(
    restricted.attestationIncomplete,
    false,
    'and is not blamed on a missing attestation'
  );

  const incomplete = resolveRights({ ...complete, termsSnapshot: '' });
  assert.equal(incomplete.attestationIncomplete, true);
  assert.equal(
    incomplete.trainingUseNotPermitted,
    false,
    'a missing record is not a licence restriction'
  );
});

test('permitted use narrows on anything it does not recognise', () => {
  assert.equal(normalizePermittedUse(undefined), 'unreviewed');
  assert.equal(normalizePermittedUse(''), 'unreviewed');
  assert.equal(normalizePermittedUse('training'), 'unreviewed');
  assert.equal(normalizePermittedUse('  Evaluation_Only '), 'evaluation_only');
  assert.equal(
    normalizePermittedUse('prohibited'),
    'prohibited',
    'the most restrictive value survives a round trip'
  );
});
