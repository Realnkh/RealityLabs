(function exposeFacialRegions(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.FacialRegions = Object.freeze(api);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function createApi() {
  // The taxonomy is organised by how tissue moves, not by how it looks.
  //
  // RIGID sits on bone and barely moves with expression, so it is the alignment
  // reference and never a measurement target. ARTICULATED is bone on a hinge:
  // its pose varies but its shape must not, so it gets its own local alignment
  // and a shape change there is a far stronger anomaly than the same change in
  // soft tissue. DEFORMABLE is soft tissue over muscle and is what gets
  // measured.
  //
  // Deformable regions are separated by shared muscle drive rather than by
  // appearance, so that regions which must co-contract stay distinct and their
  // coupling stays observable. Zygomaticus major inserts at the oral commissure
  // and mounds the malar fat pad; frontalis raises the brow and furrows the
  // forehead in one contraction. Merging either pair into one blob would
  // destroy the relationship that carries the signal.
  //
  // This module holds no landmark indices and no thresholds. Indices belong to
  // a topology adapter, because committing to one tracker here would make this
  // layer depend on a specific browser model. Thresholds are forensic
  // judgement and stay with the rest of the claim logic.

  const RIGIDITY_CLASS = Object.freeze({
    RIGID: 'rigid',
    ARTICULATED: 'articulated',
    DEFORMABLE: 'deformable',
  });

  // Anatomically contiguous chains. Membership is what makes adjacent-landmark
  // spacing meaningful: consecutive entries within a run are neighbours, and
  // consecutive entries across two runs are not. Walking a landmark array in
  // raw index order accumulates the second kind as though it were the first.
  const CONTOUR_RUNS = Object.freeze([
    'jaw_contour',
    'brow_left',
    'brow_right',
    'eye_ring_left',
    'eye_ring_right',
    'nose_bridge',
    'nose_base',
    'lip_outer',
    'lip_inner',
  ]);

  // `muscleDrive` and `bilateral` are documentation only and are read by
  // nothing. They record the anatomical basis for the grouping so that a later
  // reader can tell whether a proposed change respects it. `bilateral` is not a
  // left/right asymmetry check -- that would be a different measurement, and it
  // is not in scope here.
  //
  // `contourRuns` is always an array: empty where the region is not a contour,
  // one entry for a midline contour, two for a bilateral one. An array rather
  // than a nullable string so bilateral regions need no special case at the
  // call site.
  const region = (id, rigidity, bilateral, muscleDrive, contourRuns) =>
    Object.freeze({
      id,
      rigidity,
      bilateral,
      muscleDrive,
      contourRuns: Object.freeze(contourRuns),
    });

  const { RIGID, ARTICULATED, DEFORMABLE } = RIGIDITY_CLASS;

  const FACIAL_REGIONS = Object.freeze([
    region('nasion_bridge', RIGID, false, 'none (nasal bone)', ['nose_bridge']),
    region('orbital_rim', RIGID, true, 'none (orbital margin)', []),

    // jaw_contour is a single run spanning both gonial angles through the chin,
    // so mandible_jawline is bilateral with one run rather than two.
    region('mandible_jawline', ARTICULATED, true, 'masseter, pterygoid', ['jaw_contour']),
    region('chin_mentum', ARTICULATED, false, 'mentalis', []),

    region('forehead_frontalis', DEFORMABLE, false, 'frontalis', []),
    region('brow_ridge', DEFORMABLE, true, 'frontalis, corrugator, procerus', [
      'brow_left',
      'brow_right',
    ]),
    region(
      'eyelid_aperture',
      DEFORMABLE,
      true,
      'orbicularis oculi palpebral, levator palpebrae',
      ['eye_ring_left', 'eye_ring_right']
    ),
    // The mobile lower nose, not only the wings: alar rim, base, columella and
    // tip cartilage all move together under nasalis and LLSAN, and a landmark
    // mesh does not separate them cleanly. Named for the alae because that is
    // the part that carries the motion, but a reader should expect the lower
    // nose rather than two nostril wings.
    region('nasal_ala', DEFORMABLE, true, 'nasalis, levator labii superioris alaeque nasi', [
      'nose_base',
    ]),
    region('cheek_malar', DEFORMABLE, true, 'zygomaticus major and minor', []),
    region('nasolabial_fold', DEFORMABLE, true, 'zygomaticus, levator labii', []),
    region('lip_vermilion', DEFORMABLE, true, 'orbicularis oris', ['lip_outer', 'lip_inner']),
    region(
      'oral_commissure',
      DEFORMABLE,
      true,
      'modiolus convergence: zygomaticus, risorius, depressor anguli oris, buccinator',
      []
    ),
  ]);

  return { RIGIDITY_CLASS, FACIAL_REGIONS, CONTOUR_RUNS };
});
