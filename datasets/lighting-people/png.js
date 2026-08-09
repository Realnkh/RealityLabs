// Minimal 8-bit greyscale PNG writer.
//
// The Layer 6A trainer reads images and masks with Pillow and its manifest
// validator compares their dimensions, so the export has to be a format Pillow
// opens without special handling. PNG is what the pipeline's own example
// manifest uses. The repository has no runtime dependencies, so this writes the
// four chunks by hand over node's zlib rather than pulling in an encoder.

const zlib = require('node:zlib');

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = -1;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ -1) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeAndData = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData), 0);
  return Buffer.concat([length, typeAndData, crc]);
}

function encodeGreyscalePng({ width, height, pixels }) {
  if (!Number.isInteger(width) || width <= 0) throw new Error(`Bad width: ${width}`);
  if (!Number.isInteger(height) || height <= 0) throw new Error(`Bad height: ${height}`);
  if (pixels.length !== width * height) {
    throw new Error(
      `Raster size ${pixels.length} does not match ${width}x${height}`
    );
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // colour type 0: greyscale
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filtering
  ihdr[12] = 0; // no interlace

  // One filter byte (0 = None) per scanline, ahead of that row's samples.
  const raw = Buffer.alloc(height * (width + 1));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (width + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      raw[rowStart + 1 + x] = pixels[y * width + x];
    }
  }

  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Reads back only what the tests need to prove a file is well formed.
function readPngHeader(buffer) {
  if (!buffer.subarray(0, 8).equals(SIGNATURE)) {
    throw new Error('Not a PNG: bad signature');
  }
  const length = buffer.readUInt32BE(8);
  const type = buffer.toString('latin1', 12, 16);
  if (type !== 'IHDR') throw new Error(`Expected IHDR, found ${type}`);

  const declared = buffer.readUInt32BE(16 + length);
  const actual = crc32(buffer.subarray(12, 16 + length));
  if (declared !== actual) throw new Error('IHDR CRC mismatch');

  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
    bitDepth: buffer[24],
    colourType: buffer[25],
  };
}

module.exports = { encodeGreyscalePng, readPngHeader, crc32 };
