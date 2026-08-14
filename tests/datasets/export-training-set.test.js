const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');

const {
  encodeGreyscalePng,
  readPngHeader,
  crc32,
} = require('../../datasets/lighting-people/png');
const {
  maskFor,
  meanInsideMask,
  darkFractionInside,
  csvEscape,
  parseArgs,
  trainingRights,
} = require('../../datasets/lighting-people/export-training-set');

test('PNG encoder emits a well-formed 8-bit greyscale file', () => {
  const width = 9;
  const height = 4;
  const pixels = Uint8Array.from({ length: width * height }, (_, i) => i * 7);

  const png = encodeGreyscalePng({ width, height, pixels });
  const header = readPngHeader(png);

  assert.equal(header.width, width);
  assert.equal(header.height, height);
  assert.equal(header.bitDepth, 8);
  assert.equal(header.colourType, 0, 'colour type 0 is greyscale');
  assert.equal(png.toString('latin1', png.length - 8, png.length - 4), 'IEND');
});

test('PNG pixel data survives a decompress round-trip', () => {
  const width = 5;
  const height = 3;
  const pixels = Uint8Array.from({ length: width * height }, (_, i) => (i * 17) % 256);
  const png = encodeGreyscalePng({ width, height, pixels });

  // Walk the chunks to find IDAT rather than assuming a fixed offset.
  let offset = 8;
  let idat = null;
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString('latin1', offset + 4, offset + 8);
    if (type === 'IDAT') {
      idat = png.subarray(offset + 8, offset + 8 + length);
      break;
    }
    offset += 12 + length;
  }
  assert.ok(idat, 'IDAT chunk present');

  const raw = zlib.inflateSync(idat);
  assert.equal(raw.length, height * (width + 1));
  for (let y = 0; y < height; y += 1) {
    assert.equal(raw[y * (width + 1)], 0, 'each scanline uses filter type 0');
    for (let x = 0; x < width; x += 1) {
      assert.equal(raw[y * (width + 1) + 1 + x], pixels[y * width + x]);
    }
  }
});

test('PNG encoder rejects a raster that does not match its dimensions', () => {
  assert.throws(
    () => encodeGreyscalePng({ width: 4, height: 4, pixels: new Uint8Array(9) }),
    /does not match/
  );
  assert.throws(
    () => encodeGreyscalePng({ width: 0, height: 4, pixels: new Uint8Array(0) }),
    /Bad width/
  );
});

test('PNG header reader detects corruption', () => {
  const png = encodeGreyscalePng({ width: 2, height: 2, pixels: new Uint8Array(4) });
  assert.throws(() => readPngHeader(Buffer.alloc(32)), /bad signature/);

  const tampered = Buffer.from(png);
  tampered[20] += 1; // change declared height, leave CRC stale
  assert.throws(() => readPngHeader(tampered), /CRC mismatch/);
});

test('crc32 matches the known PNG IEND checksum', () => {
  // IEND has empty data, so its CRC is over the type bytes alone; the value is
  // fixed by the PNG specification.
  assert.equal(crc32(Buffer.from('IEND', 'latin1')), 0xae426082);
});

// validate_manifest.py rejects a mask that is entirely subject or entirely
// context, so both must appear.
test('mask marks the region white and leaves context black', () => {
  const width = 20;
  const height = 10;
  const region = { x: 0.25, y: 0.2, width: 0.5, height: 0.5 };
  const mask = maskFor(region, width, height);

  const subject = mask.filter((v) => v >= 128).length;
  const context = mask.filter((v) => v < 128).length;

  assert.ok(subject > 0, 'mask must contain subject pixels');
  assert.ok(context > 0, 'mask must contain surrounding context');
  assert.equal(subject, Math.round(0.5 * width) * Math.round(0.5 * height));

  // Corners lie outside the region and must stay black.
  assert.equal(mask[0], 0);
  assert.equal(mask[width - 1], 0);
  assert.equal(mask[(height - 1) * width], 0);
});

test('subject brightness is measured only inside the mask', () => {
  const width = 4;
  const height = 2;
  const image = { width, height, pixels: Uint8Array.from([200, 200, 0, 0, 200, 200, 0, 0]) };
  const mask = Uint8Array.from([255, 255, 0, 0, 255, 255, 0, 0]);

  assert.equal(meanInsideMask(image, mask), 200);
  assert.equal(meanInsideMask(image, new Uint8Array(width * height)), 0);
});

// A masked pixel never lit in any frame is background or cast shadow that the
// variance threshold swallowed, not subject.
test('never-lit fraction distinguishes a real silhouette from a swallowed wall', () => {
  const width = 4;
  const height = 2;
  const mask = Uint8Array.from([255, 255, 255, 255, 0, 0, 0, 0]);

  // Subject: each masked pixel is bright in at least one frame.
  const lit = [
    { pixels: Uint8Array.from([200, 10, 200, 10, 0, 0, 0, 0]) },
    { pixels: Uint8Array.from([10, 200, 10, 200, 0, 0, 0, 0]) },
  ];
  assert.equal(darkFractionInside(lit, mask), 0);

  // Wall in shadow: masked pixels never reach the threshold.
  const dark = [
    { pixels: Uint8Array.from([20, 20, 20, 20, 0, 0, 0, 0]) },
    { pixels: Uint8Array.from([30, 30, 30, 30, 0, 0, 0, 0]) },
  ];
  assert.equal(darkFractionInside(dark, mask), 1);

  // Half swallowed.
  const mixed = [{ pixels: Uint8Array.from([200, 200, 5, 5, 0, 0, 0, 0]) }];
  assert.equal(darkFractionInside(mixed, mask), 0.5);
});

test('never-lit fraction handles an empty mask and no frames', () => {
  const mask = new Uint8Array(8);
  assert.equal(darkFractionInside([{ pixels: new Uint8Array(8) }], mask), 1);
  assert.equal(darkFractionInside([], mask), 0);
});

test('CSV escaping protects commas, quotes, and newlines', () => {
  assert.equal(csvEscape('plain'), 'plain');
  assert.equal(csvEscape('a,b'), '"a,b"');
  assert.equal(csvEscape('say "hi"'), '"say ""hi"""');
  assert.equal(csvEscape('line\nbreak'), '"line\nbreak"');
  assert.equal(csvEscape(null), '');
});

test('export CLI parses its flags', () => {
  const flags = parseArgs([
    '--manifest', 'm.json',
    '--out', 'o',
    '--per-group', '3',
    '--max-azimuth', '30',
  ]);

  assert.equal(flags.manifest, 'm.json');
  assert.equal(flags.out, 'o');
  assert.equal(flags['per-group'], '3');
  assert.equal(flags['max-azimuth'], '30');
  assert.equal(parseArgs(['--help']).help, true);
});

test('training rights remain unconfirmed until explicitly attested upstream', () => {
  assert.deepEqual(trainingRights({ license: 'research-use' }), {
    license: 'research-use',
    terms_snapshot: '',
    permitted_use: 'unreviewed',
    training_permission: 'unconfirmed',
  });
  assert.deepEqual(
    trainingRights({
      license: 'research-use',
      termsSnapshot: 'terms/research-use-v1.txt',
      permittedUse: 'training_and_evaluation',
      trainingPermission: 'confirmed',
    }),
    {
      license: 'research-use',
      terms_snapshot: 'terms/research-use-v1.txt',
      permitted_use: 'training_and_evaluation',
      training_permission: 'confirmed',
    }
  );
});

// The manifest is a file: it can be hand-edited or come from an older build, so
// a `confirmed` arriving here is a claim to re-check, not a result to copy.
test('an upstream confirmation cannot outrank what the licence permits', () => {
  for (const permittedUse of ['evaluation_only', 'prohibited', 'unreviewed']) {
    const rights = trainingRights({
      license: 'research-use',
      termsSnapshot: 'terms/research-use-v1.txt',
      permittedUse,
      trainingPermission: 'confirmed',
    });
    assert.equal(
      rights.training_permission,
      'unconfirmed',
      `${permittedUse} must not export as confirmed`
    );
    assert.equal(rights.permitted_use, permittedUse);
  }
});

// A manifest written before permitted_use existed has no such field. It must
// read as unreviewed rather than inheriting the old one-axis confirmation.
test('a manifest predating the second axis exports as unreviewed', () => {
  const rights = trainingRights({
    license: 'research-use',
    termsSnapshot: 'terms/research-use-v1.txt',
    trainingPermission: 'confirmed',
  });

  assert.equal(rights.permitted_use, 'unreviewed');
  assert.equal(rights.training_permission, 'unconfirmed');
});

test('an unrecognised permitted_use narrows rather than widens', () => {
  const rights = trainingRights({
    license: 'research-use',
    termsSnapshot: 'terms/research-use-v1.txt',
    permittedUse: 'training-and-evaluation', // hyphens, not underscores
    trainingPermission: 'confirmed',
  });

  assert.equal(rights.permitted_use, 'unreviewed');
  assert.equal(rights.training_permission, 'unconfirmed');
});
