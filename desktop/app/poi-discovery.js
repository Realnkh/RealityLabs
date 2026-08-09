(function exposePoiDiscovery(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PoiDiscovery = Object.freeze(api);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function createApi() {
  // Regions are found by segmenting the frame in two dimensions rather than by
  // projecting onto one axis. A projection can only ever produce horizontal
  // stripes of a single column band, so anything laid out side by side — two
  // images in a row, a sidebar, a comparison pair — collapses into one region.

  // The grid is fixed in cells rather than pixels so behaviour does not change
  // with the analysis raster size.
  const CELL_COLUMNS = 80;
  const BACKGROUND_BIN_WIDTH = 8;
  const BACKGROUND_BINS = 32;

  // How far a cell's mean luminance must sit from the page background before it
  // counts as content. Catches smooth areas — sky, flat colour — that carry no
  // edge energy but are plainly part of an image.
  const BACKGROUND_TOLERANCE = 14;

  // Only slivers are allowed to absorb their neighbours. Two large blocks
  // separated by a gap stay separate no matter how narrow the gap, which is what
  // keeps side-by-side images apart while still coalescing lines of text.
  const MERGE_GAP_CELLS = 2;
  const THIN_CELLS = 3;
  const MERGE_PASSES = 8;

  // Below this share, no luminance band dominates enough to be a page
  // background — the screen is filled with content rather than laid out on one.
  const MIN_BACKGROUND_SHARE = 0.15;

  // Above this share of the frame the layout is not a set of regions any more,
  // it is one piece of content filling the screen.
  const FULL_FRAME_SHARE = 0.85;

  function percentile(values, ratio) {
    if (values.length === 0) return 0;
    const sorted = [...values].sort((left, right) => left - right);
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))];
  }

  // The most common luminance band is the page background: white on a document,
  // near-black in a dark theme. The share it holds says whether there is a page
  // background at all.
  function backgroundLuminance(luminance) {
    const histogram = new Uint32Array(BACKGROUND_BINS);
    for (let index = 0; index < luminance.length; index++) {
      histogram[luminance[index] >> 3]++;
    }

    let modal = 0;
    for (let bin = 1; bin < BACKGROUND_BINS; bin++) {
      if (histogram[bin] > histogram[modal]) modal = bin;
    }

    return {
      level: modal * BACKGROUND_BIN_WIDTH + BACKGROUND_BIN_WIDTH / 2,
      share: histogram[modal] / luminance.length,
    };
  }

  // Gradients are accumulated only between pixels inside the same cell. A shared
  // field would let the hard edge of a block leak one pixel into the empty cell
  // beside it, and a single bridged cell is enough to fuse two separate blocks.
  function buildCells({ luminance, width, height, cell, columns, rows }) {
    const meanLuma = new Float32Array(columns * rows);
    const meanEnergy = new Float32Array(columns * rows);
    const lumaCounts = new Uint32Array(columns * rows);
    const energyCounts = new Uint32Array(columns * rows);

    for (let y = 0; y < height; y++) {
      const cellRow = Math.min(rows - 1, Math.floor(y / cell));
      for (let x = 0; x < width; x++) {
        const cellIndex =
          cellRow * columns + Math.min(columns - 1, Math.floor(x / cell));
        const index = y * width + x;

        meanLuma[cellIndex] += luminance[index];
        lumaCounts[cellIndex]++;

        if (x % cell !== 0) {
          meanEnergy[cellIndex] += Math.abs(
            luminance[index] - luminance[index - 1]
          );
          energyCounts[cellIndex]++;
        }
        if (y % cell !== 0) {
          meanEnergy[cellIndex] += Math.abs(
            luminance[index] - luminance[index - width]
          );
          energyCounts[cellIndex]++;
        }
      }
    }

    for (let index = 0; index < meanLuma.length; index++) {
      meanLuma[index] /= Math.max(1, lumaCounts[index]);
      meanEnergy[index] /= Math.max(1, energyCounts[index]);
    }

    return { meanLuma, meanEnergy };
  }

  // Four-connectivity flood fill over the foreground mask, iterative so a large
  // region cannot blow the stack.
  function connectedComponents(mask, columns, rows) {
    const labels = new Int32Array(columns * rows).fill(-1);
    const components = [];
    const stack = [];

    for (let start = 0; start < mask.length; start++) {
      if (!mask[start] || labels[start] !== -1) continue;

      const label = components.length;
      const component = {
        x0: columns,
        y0: rows,
        x1: -1,
        y1: -1,
        cells: [],
      };
      labels[start] = label;
      stack.push(start);

      while (stack.length > 0) {
        const index = stack.pop();
        const x = index % columns;
        const y = (index - x) / columns;

        component.cells.push(index);
        if (x < component.x0) component.x0 = x;
        if (x > component.x1) component.x1 = x;
        if (y < component.y0) component.y0 = y;
        if (y > component.y1) component.y1 = y;

        const neighbours = [
          x > 0 ? index - 1 : -1,
          x < columns - 1 ? index + 1 : -1,
          y > 0 ? index - columns : -1,
          y < rows - 1 ? index + columns : -1,
        ];
        for (const neighbour of neighbours) {
          if (neighbour >= 0 && mask[neighbour] && labels[neighbour] === -1) {
            labels[neighbour] = label;
            stack.push(neighbour);
          }
        }
      }

      components.push(component);
    }

    return components;
  }

  function boxSpan(box) {
    return {
      width: box.x1 - box.x0 + 1,
      height: box.y1 - box.y0 + 1,
    };
  }

  function isThin(box) {
    const span = boxSpan(box);
    return Math.min(span.width, span.height) <= THIN_CELLS;
  }

  function separation(left, right) {
    const horizontal = Math.max(
      0,
      Math.max(left.x0 - right.x1 - 1, right.x0 - left.x1 - 1)
    );
    const vertical = Math.max(
      0,
      Math.max(left.y0 - right.y1 - 1, right.y0 - left.y1 - 1)
    );
    return Math.max(horizontal, vertical);
  }

  function mergeBoxes(left, right) {
    return {
      x0: Math.min(left.x0, right.x0),
      y0: Math.min(left.y0, right.y0),
      x1: Math.max(left.x1, right.x1),
      y1: Math.max(left.y1, right.y1),
      cellCount: left.cellCount + right.cellCount,
      energySum: left.energySum + right.energySum,
      // Sliverness describes what a region was made of, not how big it has
      // grown. Stacked lines of text stay mergeable all the way up into one
      // paragraph block, while nothing a block touches can drag a real image in.
      sliver: Boolean(left.sliver && right.sliver),
    };
  }

  function coalesce(regions) {
    let current = regions;

    for (let pass = 0; pass < MERGE_PASSES; pass++) {
      let merged = false;
      const next = [];

      for (const region of current) {
        const partnerIndex = next.findIndex(
          (candidate) =>
            separation(candidate, region) <= MERGE_GAP_CELLS &&
            candidate.sliver &&
            region.sliver
        );

        if (partnerIndex === -1) {
          next.push(region);
          continue;
        }
        next[partnerIndex] = mergeBoxes(next[partnerIndex], region);
        merged = true;
      }

      current = next;
      if (!merged) break;
    }

    return current;
  }

  function toPoint(region, { columns, rows, index }) {
    const span = boxSpan(region);
    const fill = region.cellCount / Math.max(1, span.width * span.height);
    const meanEnergy = region.energySum / Math.max(1, region.cellCount);
    const clamp = (value) => Math.max(0, Math.min(1, value));

    const x = clamp(region.x0 / columns);
    const y = clamp(region.y0 / rows);

    return {
      clientDetectionId: `candidate-${index + 1}`,
      kind: 'candidate_content_region',
      label: 'Possible content region',
      confidence: Number(
        Math.min(
          0.92,
          0.4 + 0.3 * fill + Math.min(0.22, meanEnergy / 120)
        ).toFixed(3)
      ),
      bounds: {
        x: Number(x.toFixed(4)),
        y: Number(y.toFixed(4)),
        width: Number(clamp(span.width / columns - 1e-4).toFixed(4)),
        height: Number(clamp(span.height / rows - 1e-4).toFixed(4)),
      },
      visibleFraction: 1,
      discoveryMethod: 'local_visual_layout_heuristic',
    };
  }

  function discoverPointsOfInterest({
    luminance,
    width,
    height,
    maxPoints = 8,
  }) {
    if (
      !luminance ||
      luminance.length !== width * height ||
      width < 24 ||
      height < 24
    ) {
      return [];
    }

    const cell = Math.max(1, Math.round(width / CELL_COLUMNS));
    const columns = Math.ceil(width / cell);
    const rows = Math.ceil(height / cell);
    if (columns < 4 || rows < 4) return [];

    const background = backgroundLuminance(luminance);
    const { meanLuma, meanEnergy } = buildCells({
      luminance,
      width,
      height,
      cell,
      columns,
      rows,
    });

    // A cell is content if it departs from the background colour or carries
    // texture. Either alone is enough: flat sky has no texture, and a textured
    // patch the colour of the page still is not background.
    //
    // When nothing dominates enough to be a background — a photo or video
    // filling the screen — there is nothing to segment against, so the frame is
    // treated as one piece of content rather than diced along its own tones.
    const hasPageBackground = background.share >= MIN_BACKGROUND_SHARE;
    const energyThreshold = Math.max(
      6,
      percentile(Array.from(meanEnergy), 0.75) * 0.5
    );
    const mask = new Uint8Array(columns * rows);
    let foregroundCells = 0;

    for (let index = 0; index < mask.length; index++) {
      const isContent =
        !hasPageBackground ||
        Math.abs(meanLuma[index] - background.level) > BACKGROUND_TOLERANCE ||
        meanEnergy[index] > energyThreshold;
      mask[index] = isContent ? 1 : 0;
      if (isContent) foregroundCells++;
    }

    if (foregroundCells === 0) return [];

    const minimumCells = Math.max(6, Math.round(mask.length * 0.004));
    let regions = connectedComponents(mask, columns, rows)
      .map((component) => ({
        x0: component.x0,
        y0: component.y0,
        x1: component.x1,
        y1: component.y1,
        cellCount: component.cells.length,
        energySum: component.cells.reduce(
          (sum, index) => sum + meanEnergy[index],
          0
        ),
        sliver: isThin(component),
      }))
      .filter((region) => {
        const span = boxSpan(region);
        return (
          region.cellCount >= minimumCells && span.width >= 2 && span.height >= 2
        );
      });

    if (regions.length === 0) return [];

    // One piece of content filling the frame is one region, not a mosaic of
    // whatever happened to survive thresholding.
    if (foregroundCells / mask.length > FULL_FRAME_SHARE) {
      regions = [
        regions.reduce((merged, region) => mergeBoxes(merged, region)),
      ];
    } else {
      regions = coalesce(regions);
    }

    return regions
      .sort((left, right) => {
        const leftSpan = boxSpan(left);
        const rightSpan = boxSpan(right);
        return (
          rightSpan.width * rightSpan.height - leftSpan.width * leftSpan.height
        );
      })
      .slice(0, maxPoints)
      .sort((left, right) => left.y0 - right.y0 || left.x0 - right.x0)
      .map((region, index) => toPoint(region, { columns, rows, index }));
  }

  return { discoverPointsOfInterest };
});
