// Minimal binary PGM (P5) reader/writer.
//
// Yale B ships 640x480 8-bit greyscale P5 files whose header carries a capture
// comment, e.g.
//
//   P5
//   #@DOME@ xc73 yaleB11_P00 001 01 A+000E+00
//   640 480
//   255
//   <width*height bytes>
//
// Comments may appear between any header tokens, so the parser skips them
// wherever they occur rather than assuming a fixed layout.

const MAX_HEADER_BYTES = 1024;

function isWhitespace(byte) {
  return byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d;
}

function readHeader(buffer) {
  const comments = [];
  let offset = 0;

  function nextToken() {
    while (offset < buffer.length) {
      if (isWhitespace(buffer[offset])) {
        offset += 1;
        continue;
      }
      if (buffer[offset] === 0x23) {
        const start = offset;
        while (offset < buffer.length && buffer[offset] !== 0x0a) offset += 1;
        comments.push(buffer.toString('latin1', start + 1, offset).trim());
        continue;
      }
      break;
    }
    const start = offset;
    while (offset < buffer.length && !isWhitespace(buffer[offset])) offset += 1;
    if (start === offset) return null;
    return buffer.toString('latin1', start, offset);
  }

  const magic = nextToken();
  if (magic !== 'P5') {
    throw new Error(`Not a binary PGM: expected magic P5, got ${magic ?? 'EOF'}`);
  }

  const width = Number(nextToken());
  const height = Number(nextToken());
  const maxValue = Number(nextToken());

  if (!Number.isInteger(width) || width <= 0) throw new Error(`Bad PGM width: ${width}`);
  if (!Number.isInteger(height) || height <= 0) throw new Error(`Bad PGM height: ${height}`);
  if (!Number.isInteger(maxValue) || maxValue <= 0) {
    throw new Error(`Bad PGM max value: ${maxValue}`);
  }
  if (maxValue > 255) {
    throw new Error(`16-bit PGM is not supported (max value ${maxValue})`);
  }
  if (offset > MAX_HEADER_BYTES) throw new Error('PGM header is implausibly long');

  // Exactly one whitespace byte separates the header from the raster.
  return { width, height, maxValue, comments, dataOffset: offset + 1 };
}

function readPgm(buffer) {
  const header = readHeader(buffer);
  const expected = header.width * header.height;
  const pixels = buffer.subarray(header.dataOffset, header.dataOffset + expected);

  if (pixels.length !== expected) {
    throw new Error(
      `Truncated PGM raster: expected ${expected} bytes, found ${pixels.length}`
    );
  }

  return {
    width: header.width,
    height: header.height,
    maxValue: header.maxValue,
    comments: header.comments,
    pixels: Uint8Array.from(pixels),
  };
}

function writePgm({ width, height, pixels, maxValue = 255, comments = [] }) {
  if (pixels.length !== width * height) {
    throw new Error(
      `Raster size ${pixels.length} does not match ${width}x${height}`
    );
  }

  const commentLines = comments.map((line) => `#${line}\n`).join('');
  const header = Buffer.from(
    `P5\n${commentLines}${width} ${height}\n${maxValue}\n`,
    'latin1'
  );
  return Buffer.concat([header, Buffer.from(pixels)]);
}

module.exports = { readPgm, writePgm };
