// Derives the mediapipe-468 region index map from the canonical face model.
//
// Run it directly. It prints a report and only writes ../mediapipe-468.js when
// every check passes:
//
//   node src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/runtime/topologies/canonical/derive.js
//
// This is offline tooling. Nothing loads it at runtime, and it is committed so
// the region assignment is reproducible rather than asserted. See PROVENANCE.md
// for the coordinate frame and why the published contours are not enough.

const fs = require('node:fs');
const path = require('node:path');

const CONTOURS = require('./mediapipe-contours');
const { FACIAL_REGIONS, RIGIDITY_CLASS, CONTOUR_RUNS } = require('../../../regions');
const { validateTopology } = require('../index');

const OBJ = path.join(__dirname, 'canonical_face_model.obj');
const OUTPUT = path.join(__dirname, '..', 'mediapipe-468.js');

// Frame, per PROVENANCE.md: +x is the subject's left, +y up, +z forward.
const MIDLINE = 0.35;

function vertices() {
  return fs
    .readFileSync(OBJ, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.startsWith('v '))
    .map((line) => {
      const [, x, y, z] = line.split(/\s+/);
      return { x: Number(x), y: Number(y), z: Number(z) };
    });
}

// Splits an edge list into ordered arcs, consuming edges rather than vertices
// so a contour built from several arcs comes back whole. A closed loop returns
// with its first vertex repeated at the end.
function arcs(edges) {
  const adjacency = new Map();
  for (const [start, end] of edges) {
    if (!adjacency.has(start)) adjacency.set(start, []);
    if (!adjacency.has(end)) adjacency.set(end, []);
    adjacency.get(start).push({ to: end, id: `${start}-${end}` });
  }

  const used = new Set();
  const found = [];

  for (const seed of adjacency.keys()) {
    let edge = adjacency.get(seed).find((candidate) => !used.has(candidate.id));
    while (edge) {
      const chain = [seed];
      let step = edge;
      while (step) {
        used.add(step.id);
        chain.push(step.to);
        step = (adjacency.get(step.to) || []).find((candidate) => !used.has(candidate.id));
      }
      found.push(chain);
      edge = adjacency.get(seed).find((candidate) => !used.has(candidate.id));
    }
  }

  return found;
}

function unique(list) {
  return [...new Set(list)];
}

function centroid(V, indices) {
  const points = indices.map((index) => V[index]);
  return {
    x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
    y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
    z: points.reduce((sum, p) => sum + p.z, 0) / points.length,
  };
}

function derive() {
  const V = vertices();
  if (V.length !== 468) {
    throw new Error(`expected 468 vertices in the canonical model, found ${V.length}`);
  }

  const regions = {};
  const runs = {};
  const taken = new Set();

  // Assign in priority order. Published contours are authoritative and go
  // first; geometry only fills what they leave unnamed.
  const claim = (id, indices) => {
    const got = unique(indices).filter((index) => !taken.has(index));
    for (const index of got) taken.add(index);
    regions[id] = got.sort((a, b) => a - b);
    return got;
  };

  const free = (predicate) =>
    V.map((point, index) => ({ index, ...point }))
      .filter((point) => !taken.has(point.index) && predicate(point))
      .map((point) => point.index);

  // ---- Published contours -------------------------------------------------

  const eyeArcs = {
    left: arcs(CONTOURS.LEFT_EYE),
    right: arcs(CONTOURS.RIGHT_EYE),
  };
  const browArcs = {
    left: arcs(CONTOURS.LEFT_EYEBROW),
    right: arcs(CONTOURS.RIGHT_EYEBROW),
  };
  const lipArcs = arcs(CONTOURS.LIPS);
  const ovalArc = arcs(CONTOURS.FACE_OVAL)[0];

  claim('eyelid_aperture', [...eyeArcs.left.flat(), ...eyeArcs.right.flat()]);
  claim('brow_ridge', [...browArcs.left.flat(), ...browArcs.right.flat()]);

  // The mouth corners are the extreme-|x| vertices of the lip contour: the
  // modiolus, where four muscles converge. They are their own region, so they
  // are taken before the lips claim the rest.
  const lipAll = unique(lipArcs.flat());
  const cornerX = Math.max(...lipAll.map((index) => Math.abs(V[index].x)));
  claim(
    'oral_commissure',
    lipAll.filter((index) => Math.abs(V[index].x) > cornerX - 0.8)
  );
  claim('lip_vermilion', lipAll);

  // The oval wraps the whole head outline, so it has to be split. The chin is
  // the low midline stretch; the jaw is what remains below eye level; anything
  // higher is hairline rather than mandible.
  const ovalUnique = unique(ovalArc);
  claim(
    'chin_mentum',
    ovalUnique.filter((index) => V[index].y < -6.5 && Math.abs(V[index].x) < 3.2)
  );
  claim('mandible_jawline', ovalUnique.filter((index) => V[index].y < 0.5));

  // ---- Geometric derivation for the six unnamed regions -------------------

  // Nasal dorsum: on the midline, between the nose tip and the nasion, and
  // protruding. This is the primary alignment anchor.
  claim(
    'nasion_bridge',
    free((p) => Math.abs(p.x) < 1.3 && p.y >= 1.4 && p.y <= 4.6 && p.z > 4.4)
  );

  // Lower nose. Tightened from a first pass that claimed 86 vertices -- the
  // whole lower third of the nose including tip and columella. Restricted to
  // the wings and base by requiring strong protrusion and a narrower band.
  claim(
    'nasal_ala',
    free((p) => Math.abs(p.x) < 2.6 && p.y >= -2.4 && p.y < 0.9 && p.z > 6.0)
  );

  // Bony orbital margin: a ring outside the palpebral contour, which the eye
  // constant does not supply. Tightened from a first pass at 58 vertices.
  const orbital = [];
  for (const side of ['left', 'right']) {
    const eye = unique(eyeArcs[side].flat());
    const centre = centroid(V, eye);
    const radius = Math.max(
      ...eye.map((index) => Math.hypot(V[index].x - centre.x, V[index].y - centre.y))
    );
    orbital.push(
      ...free((p) => {
        if (Math.sign(p.x) !== Math.sign(centre.x)) return false;
        const distance = Math.hypot(p.x - centre.x, p.y - centre.y);
        return distance > radius * 1.05 && distance < radius * 1.5 && Math.abs(p.y - centre.y) < 1.7;
      })
    );
  }
  claim('orbital_rim', orbital);

  // The fold runs from the nose wing down to the mouth corner.
  claim(
    'nasolabial_fold',
    free(
      (p) =>
        Math.abs(p.x) >= 1.6 && Math.abs(p.x) <= 4.4 && p.y >= -4.8 && p.y < -1.4 && p.z > 4.0
    )
  );

  // The malar prominence, lateral to the fold.
  claim(
    'cheek_malar',
    free(
      (p) => Math.abs(p.x) >= 2.8 && Math.abs(p.x) <= 6.6 && p.y >= -3.4 && p.y < 1.8 && p.z > 2.2
    )
  );

  // Forehead. MediaPipe's mesh is sparse here, so this takes what is left above
  // the brows rather than trying to be selective.
  claim('forehead_frontalis', free((p) => p.y > 4.4));

  // ---- Contour runs -------------------------------------------------------

  // Where a contour is two parallel arcs rather than a ring, the principal arc
  // is used. The other arc still belongs to the region and still feeds the
  // region scalar; it just does not contribute adjacent-spacing distances.
  const ordered = (list) => list.filter((index) => index !== undefined);

  const eyeRing = (side) => {
    const [first, second] = eyeArcs[side];
    // Two lid arcs sharing their endpoints: reverse the second to close the
    // ring so consecutive entries stay adjacent all the way round.
    return unique([...first, ...[...second].reverse()]);
  };

  const upperBrow = (side) => {
    const [first, second] = browArcs[side];
    const meanY = (arc) => arc.reduce((sum, index) => sum + V[index].y, 0) / arc.length;
    return unique(meanY(first) >= meanY(second) ? first : second);
  };

  // Four lip arcs: two make the outer ring, two the inner. Outer arcs sit
  // farther from the mouth centroid.
  const mouthCentre = centroid(V, lipAll);
  const arcDistance = (arc) =>
    arc.reduce(
      (sum, index) => sum + Math.hypot(V[index].x - mouthCentre.x, V[index].y - mouthCentre.y),
      0
    ) / arc.length;
  const sortedLipArcs = [...lipArcs].sort((a, b) => arcDistance(b) - arcDistance(a));

  runs.jaw_contour = ordered(
    ovalArc.filter((index, position) => ovalArc.indexOf(index) === position && V[index].y < 0.5)
  );
  runs.brow_left = upperBrow('left');
  runs.brow_right = upperBrow('right');
  runs.eye_ring_left = eyeRing('left');
  runs.eye_ring_right = eyeRing('right');
  runs.lip_outer = unique([...sortedLipArcs[0], ...[...sortedLipArcs[1]].reverse()]);
  runs.lip_inner = unique([...sortedLipArcs[2], ...[...sortedLipArcs[3]].reverse()]);
  // The nose runs have no published contour, so they are traced out of their
  // regions rather than sorted out of them.
  //
  // Sorting a region along one axis does NOT give a contour: a set of points
  // spread in two dimensions, ordered by x, zigzags in y, and consecutive
  // entries are not adjacent. Feeding that to the spacing metric would
  // reintroduce exactly the defect contour runs exist to remove. So each run
  // picks one representative point per band and walks the bands in order,
  // which traces a real line across the structure.
  const traceBy = (indices, bandOf, pick) => {
    const bands = new Map();
    for (const index of indices) {
      const band = bandOf(V[index]);
      const held = bands.get(band);
      if (held === undefined || pick(V[index], V[held])) bands.set(band, index);
    }
    return [...bands.entries()].sort((a, b) => a[0] - b[0]).map(([, index]) => index);
  };

  // The dorsum: the most protruding point at each height, walked top to bottom.
  runs.nose_bridge = traceBy(
    regions.nasion_bridge,
    (point) => -Math.round(point.y * 2),
    (candidate, held) => candidate.z > held.z
  ).reverse();

  // The alar rim: the lowest point at each lateral position, walked across.
  runs.nose_base = traceBy(
    regions.nasal_ala,
    (point) => Math.round(point.x * 2),
    (candidate, held) => candidate.y < held.y
  );

  return { V, regions, runs };
}

function report({ V, regions, runs }) {
  const rigid = new Set(
    FACIAL_REGIONS.filter((r) => r.rigidity === RIGIDITY_CLASS.RIGID).map((r) => r.id)
  );
  const articulated = new Set(
    FACIAL_REGIONS.filter((r) => r.rigidity === RIGIDITY_CLASS.ARTICULATED).map((r) => r.id)
  );

  const problems = [];
  console.log('region                  n    share   L/R          class');

  for (const region of FACIAL_REGIONS) {
    const indices = regions[region.id] || [];
    const left = indices.filter((index) => V[index].x > MIDLINE).length;
    const right = indices.filter((index) => V[index].x < -MIDLINE).length;
    const share = indices.length / V.length;

    const symmetry = region.bilateral ? `${left}/${right}` : '-';
    const skewed = region.bilateral && left !== right;
    if (skewed) problems.push(`${region.id} is skewed: ${left} left, ${right} right`);
    if (share >= 0.12) problems.push(`${region.id} claims ${indices.length} of ${V.length}`);
    if (indices.length < 3) problems.push(`${region.id} has only ${indices.length} landmarks`);

    const cls = rigid.has(region.id)
      ? 'RIGID'
      : articulated.has(region.id)
        ? 'ARTICULATED'
        : 'deformable';

    console.log(
      region.id.padEnd(20),
      String(indices.length).padStart(4),
      (share * 100).toFixed(1).padStart(7) + '%',
      symmetry.padStart(8),
      '  ' + cls + (skewed ? '  << SKEW' : '') + (share >= 0.12 ? '  << TOO BIG' : '')
    );
  }

  console.log('');
  for (const run of CONTOUR_RUNS) {
    const indices = runs[run] || [];
    if (indices.length < 2) problems.push(`run ${run} has ${indices.length} indices`);
    console.log('run', run.padEnd(18), String(indices.length).padStart(3));
  }

  const assigned = Object.values(regions).flat().length;
  console.log('');
  console.log(`assigned ${assigned} of ${V.length}; ${V.length - assigned} unclaimed (interior, scalp)`);

  return problems;
}

function emit({ regions, runs }) {
  const list = (indices) => {
    const lines = [];
    for (let i = 0; i < indices.length; i += 12) {
      lines.push('      ' + indices.slice(i, i + 12).join(', '));
    }
    return lines.join(',\n');
  };

  let out = '';
  out += '// GENERATED by canonical/derive.js -- do not edit by hand.\n';
  out += '//\n';
  out += '// Region membership for the MediaPipe 468-point face mesh. Published contours\n';
  out += '// name only 136 of the 468 vertices and cover neither rigid alignment anchor,\n';
  out += '// so six regions are derived geometrically from the canonical model. Rerun\n';
  out += '// derive.js to reproduce this file; see canonical/PROVENANCE.md.\n\n';
  out += 'module.exports = Object.freeze({\n';
  out += "  topologyId: 'mediapipe-468',\n";
  out += '  landmarkCount: 468,\n';
  out += '  regions: Object.freeze({\n';
  for (const region of FACIAL_REGIONS) {
    out += `    ${region.id}: [\n${list(regions[region.id])},\n    ],\n`;
  }
  out += '  }),\n';
  out += '  runs: Object.freeze({\n';
  for (const run of CONTOUR_RUNS) {
    out += `    ${run}: [\n${list(runs[run])},\n    ],\n`;
  }
  out += '  }),\n';
  out += '});\n';

  fs.writeFileSync(OUTPUT, out);
}

function main() {
  const derived = derive();
  const problems = report(derived);

  const structural = validateTopology({
    topologyId: 'mediapipe-468',
    landmarkCount: 468,
    regions: derived.regions,
    runs: derived.runs,
  });

  const all = [...problems, ...structural];
  if (all.length > 0) {
    console.log('\nNOT WRITTEN. Fix these first:');
    for (const problem of all) console.log('  -', problem);
    process.exitCode = 1;
    return;
  }

  emit(derived);
  console.log(`\nwrote ${path.relative(process.cwd(), OUTPUT)}`);
}

main();
