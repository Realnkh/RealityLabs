const test = require('node:test');
const assert = require('node:assert/strict');

const {
  discoverPointsOfInterest,
} = require('../../desktop/app/poi-discovery');

const WIDTH = 160;
const HEIGHT = 100;
const PAGE = 245;

function blankPage(background = PAGE) {
  return {
    luminance: new Uint8Array(WIDTH * HEIGHT).fill(background),
    width: WIDTH,
    height: HEIGHT,
  };
}

// A textured block standing in for a photograph: a broad spread of tones, none
// of them dominant, all clear of the page colour. A two-tone checker would be
// unrealistic — its majority tone reads as a background, which is exactly the
// judgement the algorithm is supposed to make.
function paint(frame, { x, y, width, height }, fill = 'photo') {
  for (let row = y; row < y + height; row++) {
    for (let column = x; column < x + width; column++) {
      const index = row * frame.width + column;
      frame.luminance[index] =
        fill === 'photo' ? 50 + ((column * 5 + row * 11) % 150) : 30;
    }
  }
  return frame;
}

function centres(points) {
  return points.map((point) => ({
    x: point.bounds.x + point.bounds.width / 2,
    y: point.bounds.y + point.bounds.height / 2,
  }));
}

function assertWellFormed(points) {
  for (const point of points) {
    assert.equal(point.kind, 'candidate_content_region');
    assert.ok(point.bounds.x >= 0, 'x is negative');
    assert.ok(point.bounds.y >= 0, 'y is negative');
    assert.ok(point.bounds.width > 0, 'width is not positive');
    assert.ok(point.bounds.height > 0, 'height is not positive');
    assert.ok(point.bounds.x + point.bounds.width <= 1, 'x overflows the frame');
    assert.ok(point.bounds.y + point.bounds.height <= 1, 'y overflows the frame');
    assert.ok(point.confidence > 0 && point.confidence <= 0.92);
  }
}

test('discovers separate candidate regions in a vertical feed', () => {
  const frame = blankPage(25);
  paint(frame, { x: 28, y: 5, width: 104, height: 33 });
  paint(frame, { x: 28, y: 55, width: 104, height: 37 });

  const points = discoverPointsOfInterest(frame);

  assert.equal(points.length, 2);
  assert.ok(points[0].bounds.y < points[1].bounds.y);
  assert.ok(points.every((point) => point.bounds.width > 0.5));
  assertWellFormed(points);
});

test('keeps two images that sit side by side as separate regions', () => {
  const frame = blankPage();
  paint(frame, { x: 10, y: 20, width: 64, height: 60 });
  paint(frame, { x: 80, y: 20, width: 64, height: 60 });

  const points = discoverPointsOfInterest(frame);

  assert.equal(points.length, 2, 'side-by-side images collapsed into one region');
  const [left, right] = centres(points);
  assert.ok(left.x < 0.5 && right.x > 0.5, 'regions are not horizontally distinct');
  assert.ok(Math.abs(left.y - right.y) < 0.1, 'regions should share a row');
  assert.ok(
    points.every((point) => point.bounds.width < 0.55),
    'a region spans more than half the frame, so the pair was merged'
  );
  assertWellFormed(points);
});

test('a one-cell gap does not merge two full-size blocks', () => {
  const frame = blankPage();
  // Two centimetre-close blocks: the gap is narrower than the merge tolerance,
  // so only the size rule can keep them apart.
  paint(frame, { x: 10, y: 20, width: 66, height: 60 });
  paint(frame, { x: 78, y: 20, width: 66, height: 60 });

  const points = discoverPointsOfInterest(frame);

  assert.equal(points.length, 2);
  assertWellFormed(points);
});

test('segments a two-by-two grid into four regions', () => {
  const frame = blankPage();
  for (const x of [12, 86]) {
    for (const y of [8, 56]) {
      paint(frame, { x, y, width: 60, height: 36 });
    }
  }

  const points = discoverPointsOfInterest(frame);

  assert.equal(points.length, 4);
  const seen = new Set(
    centres(points).map(({ x, y }) => `${x < 0.5 ? 'l' : 'r'}${y < 0.5 ? 't' : 'b'}`)
  );
  assert.deepEqual([...seen].sort(), ['lb', 'lt', 'rb', 'rt']);
  assertWellFormed(points);
});

test('coalesces stacked lines of text into a single block', () => {
  const frame = blankPage();
  for (const y of [12, 18, 24, 30, 36, 42]) {
    paint(frame, { x: 14, y, width: 120, height: 3 }, 'flat');
  }

  const points = discoverPointsOfInterest(frame);

  assert.equal(points.length, 1, 'text lines should read as one block');
  assert.ok(points[0].bounds.height > 0.25, 'the block should span all the lines');
  assertWellFormed(points);
});

test('a caption beside an image never grows the image region', () => {
  const frame = blankPage();
  paint(frame, { x: 10, y: 30, width: 60, height: 50 });
  // A sliver two cells away. It must not drag the image into a merged box.
  paint(frame, { x: 10, y: 84, width: 60, height: 3 }, 'flat');

  const points = discoverPointsOfInterest(frame);
  const image = points.find((point) => point.bounds.height > 0.3);

  assert.ok(image, 'the image region disappeared');
  assert.ok(
    image.bounds.y + image.bounds.height < 0.83,
    'the image region absorbed the caption'
  );
  assertWellFormed(points);
});

test('content filling the frame is one region, not a mosaic', () => {
  const frame = blankPage();
  paint(frame, { x: 0, y: 0, width: WIDTH, height: HEIGHT });

  const points = discoverPointsOfInterest(frame);

  assert.equal(points.length, 1);
  assert.ok(points[0].bounds.width > 0.9 && points[0].bounds.height > 0.9);
  assertWellFormed(points);
});

test('an empty page yields no regions rather than an invented one', () => {
  assert.deepEqual(discoverPointsOfInterest(blankPage()), []);
});

test('respects maxPoints and keeps the largest regions', () => {
  const frame = blankPage();
  paint(frame, { x: 8, y: 8, width: 60, height: 40 });
  for (const [index, x] of [80, 104, 128].entries()) {
    paint(frame, { x, y: 60 + index, width: 16, height: 16 });
  }

  const points = discoverPointsOfInterest({ ...frame, maxPoints: 2 });

  assert.equal(points.length, 2);
  assert.ok(
    points.some((point) => point.bounds.width > 0.3),
    'the largest region was dropped'
  );
  assertWellFormed(points);
});

test('regions are reported in reading order', () => {
  const frame = blankPage();
  paint(frame, { x: 12, y: 56, width: 60, height: 36 });
  paint(frame, { x: 86, y: 8, width: 60, height: 36 });
  paint(frame, { x: 12, y: 8, width: 60, height: 36 });

  const points = discoverPointsOfInterest(frame);

  assert.equal(points.length, 3);
  for (let index = 1; index < points.length; index++) {
    const previous = points[index - 1].bounds;
    const current = points[index].bounds;
    assert.ok(
      previous.y < current.y || (previous.y === current.y && previous.x <= current.x),
      'regions are not sorted top-to-bottom then left-to-right'
    );
  }
});

test('works on a dark theme where the background is the darkest band', () => {
  const frame = blankPage(18);
  paint(frame, { x: 10, y: 20, width: 60, height: 55 });
  paint(frame, { x: 88, y: 20, width: 60, height: 55 });

  const points = discoverPointsOfInterest(frame);

  assert.equal(points.length, 2);
  assertWellFormed(points);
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
