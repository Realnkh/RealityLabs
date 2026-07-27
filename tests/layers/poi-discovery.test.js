const test = require('node:test');
const assert = require('node:assert/strict');

const {
  discoverPointsOfInterest,
} = require('../../desktop/app/poi-discovery');

function syntheticFeed() {
  const width = 160;
  const height = 100;
  const luminance = new Uint8Array(width * height).fill(25);

  for (const [top, bottom] of [
    [5, 38],
    [55, 92],
  ]) {
    for (let y = top; y < bottom; y++) {
      for (let x = 28; x < 132; x++) {
        luminance[y * width + x] = (x + y) % 7 < 3 ? 190 : 75;
      }
    }
  }

  return { luminance, width, height };
}

test('discovers separate candidate regions in a vertical feed', () => {
  const points = discoverPointsOfInterest(syntheticFeed());

  assert.equal(points.length, 2);
  assert.ok(points[0].bounds.y < points[1].bounds.y);
  assert.ok(points.every((point) => point.bounds.width > 0.5));
  assert.ok(
    points.every(
      (point) =>
        point.bounds.x >= 0 &&
        point.bounds.y >= 0 &&
        point.bounds.x + point.bounds.width <= 1 &&
        point.bounds.y + point.bounds.height <= 1
    )
  );
});

test('rejects invalid image summaries', () => {
  assert.deepEqual(
    discoverPointsOfInterest({
      luminance: new Uint8Array(4),
      width: 2,
      height: 2,
    }),
    []
  );
});
