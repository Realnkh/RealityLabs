(function exposePoiDiscovery(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PoiDiscovery = Object.freeze(api);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function createApi() {
  function percentile(values, ratio) {
    if (values.length === 0) return 0;
    const sorted = [...values].sort((left, right) => left - right);
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))];
  }

  function groupsFromFlags(flags, gapTolerance) {
    const groups = [];
    let start = -1;
    let lastActive = -1;

    for (let index = 0; index < flags.length; index++) {
      if (flags[index]) {
        if (start < 0) start = index;
        lastActive = index;
      } else if (start >= 0 && index - lastActive > gapTolerance) {
        groups.push({ start, end: lastActive + 1 });
        start = -1;
        lastActive = -1;
      }
    }

    if (start >= 0) groups.push({ start, end: lastActive + 1 });
    return groups;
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

    const energy = new Float32Array(width * height);
    const columnEnergy = new Float32Array(width);

    for (let y = 1; y < height; y++) {
      for (let x = 1; x < width; x++) {
        const index = y * width + x;
        const value =
          Math.abs(luminance[index] - luminance[index - 1]) +
          Math.abs(luminance[index] - luminance[index - width]);
        energy[index] = value;
        columnEnergy[x] += value;
      }
    }

    const normalizedColumns = Array.from(columnEnergy, (value) => value / height);
    const columnThreshold = Math.max(5, percentile(normalizedColumns, 0.55) * 0.72);
    const columnFlags = normalizedColumns.map((value) => value >= columnThreshold);
    const columnGroups = groupsFromFlags(
      columnFlags,
      Math.max(1, Math.round(width * 0.025))
    ).filter((group) => group.end - group.start >= width * 0.18);

    let contentColumn = columnGroups
      .map((group) => ({
        ...group,
        score:
          (group.end - group.start) *
          normalizedColumns
            .slice(group.start, group.end)
            .reduce((sum, value) => sum + value, 0),
      }))
      .sort((left, right) => right.score - left.score)[0];

    if (!contentColumn) {
      contentColumn = {
        start: Math.round(width * 0.08),
        end: Math.round(width * 0.92),
      };
    }

    const horizontalPadding = Math.max(1, Math.round(width * 0.015));
    const xStart = Math.max(0, contentColumn.start - horizontalPadding);
    const xEnd = Math.min(width, contentColumn.end + horizontalPadding);
    const rowEnergy = new Array(height).fill(0);

    for (let y = 0; y < height; y++) {
      let sum = 0;
      for (let x = xStart; x < xEnd; x++) {
        sum += energy[y * width + x];
      }
      rowEnergy[y] = sum / Math.max(1, xEnd - xStart);
    }

    const rowThreshold = Math.max(4, percentile(rowEnergy, 0.5) * 0.62);
    const rowFlags = rowEnergy.map((value) => value >= rowThreshold);
    const rowGroups = groupsFromFlags(
      rowFlags,
      Math.max(2, Math.round(height * 0.035))
    );
    const minimumHeight = Math.max(8, Math.round(height * 0.11));
    const verticalPadding = Math.max(2, Math.round(height * 0.025));

    const candidates = rowGroups
      .map((group) => ({
        start: Math.max(0, group.start - verticalPadding),
        end: Math.min(height, group.end + verticalPadding),
      }))
      .filter((group) => group.end - group.start >= minimumHeight)
      .map((group, index) => {
        const bounds = {
          x: Number((xStart / width).toFixed(4)),
          y: Number((group.start / height).toFixed(4)),
          width: Number(((xEnd - xStart) / width).toFixed(4)),
          height: Number(((group.end - group.start) / height).toFixed(4)),
        };
        const bandEnergy =
          rowEnergy
            .slice(group.start, group.end)
            .reduce((sum, value) => sum + value, 0) /
          Math.max(1, group.end - group.start);

        return {
          clientDetectionId: `candidate-${index + 1}`,
          kind: 'candidate_content_region',
          label: 'Possible post',
          confidence: Number(
            Math.min(0.92, 0.45 + bandEnergy / 180).toFixed(3)
          ),
          bounds,
          visibleFraction: 1,
          discoveryMethod: 'local_visual_layout_heuristic',
        };
      })
      .sort((left, right) => left.bounds.y - right.bounds.y)
      .slice(0, maxPoints);

    return candidates;
  }

  return { discoverPointsOfInterest };
});
