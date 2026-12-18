(function exposeFacialMappingPostprocess(root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.FacialMappingPostprocess = Object.freeze(api);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function createApi(root) {
  // This module is the privacy boundary for Layer 6B. A landmark tracker
  // produces per-frame coordinates, which are biometric: a mean face shape is
  // a template, and a landmark sequence identifies a person. Those must not
  // leave the renderer.
  //
  // Everything here therefore reduces landmark tracks to scalars and bounding
  // boxes. Intermediate shapes are computed and dropped; the returned object
  // contains counts, normalized bounds, and metrics in [0, 1] only. A test
  // walks the output and fails on anything coordinate-shaped, so the guarantee
  // is checked rather than asserted.
  //
  // Geometry is compared after Procrustes alignment (translation, scale, and
  // rotation removed). Without that, a subject turning their head or moving
  // toward the camera reads as a topology break, which is the obvious way this
  // check produces false positives on ordinary video.

  const MIN_LANDMARKS = 3;
  const MIN_FRAMES = 2;

  // Resolved by require under Node and off the global under a script tag,
  // matching how this module itself loads. The taxonomy is data only.
  const regionsApi =
    typeof require === 'function' ? require('../regions') : root.FacialRegions;

  // Provisional and uncalibrated, both of them.
  //
  // The rigid fit is scored on a tighter scale than the 0.08 default because
  // bone should be roughly twice as stable as the face average. The floor then
  // says the rigid landmarks must agree with themselves to within an RMS
  // residual of 0.04 normalised units.
  //
  // The failure directions are asymmetric: too permissive a floor measures
  // regions against a corrupted reference frame and risks false positives,
  // while too strict a floor merely abstains. Tighten this rather than loosen
  // it if it proves wrong.
  const RIGID_RESIDUAL_SCALE = 0.04;
  const MIN_ALIGNMENT_QUALITY = 0.5;

  function clamp01(value) {
    if (!Number.isFinite(value)) return null;
    return Math.min(1, Math.max(0, value));
  }

  function round(value, places = 4) {
    return Number.isFinite(value) ? Number(value.toFixed(places)) : null;
  }

  // Removes translation and scale. Returns null when the points are degenerate
  // (all coincident), which would otherwise divide by zero.
  function centerAndScale(points) {
    const count = points.length;
    let cx = 0;
    let cy = 0;
    for (const point of points) {
      cx += point.x;
      cy += point.y;
    }
    cx /= count;
    cy /= count;

    const centered = points.map((point) => ({ x: point.x - cx, y: point.y - cy }));
    let sumSquares = 0;
    for (const point of centered) sumSquares += point.x * point.x + point.y * point.y;
    const norm = Math.sqrt(sumSquares / count);
    if (!(norm > 1e-9)) return null;

    return centered.map((point) => ({ x: point.x / norm, y: point.y / norm }));
  }

  // Normalises every point using only the subset's centroid and scale.
  //
  // The whole-face fit includes lips, brows and cheeks -- tissue that is
  // supposed to move -- so an ordinary expression change drags the reference
  // frame itself, and every region then reads as displaced relative to a frame
  // that shifted underneath it. Anchoring on bone keeps the frame still while
  // expression varies.
  function centerAndScaleOn(points, indices) {
    const subset = indices.map((index) => points[index]).filter(Boolean);
    if (subset.length < MIN_LANDMARKS) return null;

    let cx = 0;
    let cy = 0;
    for (const point of subset) {
      cx += point.x;
      cy += point.y;
    }
    cx /= subset.length;
    cy /= subset.length;

    let sumSquares = 0;
    for (const point of subset) {
      sumSquares += (point.x - cx) ** 2 + (point.y - cy) ** 2;
    }
    const norm = Math.sqrt(sumSquares / subset.length);
    if (!(norm > 1e-9)) return null;

    return points.map((point) =>
      point ? { x: (point.x - cx) / norm, y: (point.y - cy) / norm } : null
    );
  }

  // Rotation angle fitted on a subset, applied to every point. Same reason as
  // above: the anchor decides the frame, and the tissue being measured must not
  // get a vote in where that frame sits.
  function rotateOntoUsing(from, to, indices) {
    const using = indices || from.map((_, index) => index);
    let crossSum = 0;
    let dotSum = 0;

    for (const index of using) {
      const a = from[index];
      const b = to[index];
      if (!a || !b) continue;
      crossSum += a.x * b.y - a.y * b.x;
      dotSum += a.x * b.x + a.y * b.y;
    }

    const theta = Math.atan2(crossSum, dotSum);
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    return from.map((point) =>
      point ? { x: point.x * cos - point.y * sin, y: point.x * sin + point.y * cos } : null
    );
  }

  // Optimal 2D rotation carrying `from` onto `to`.
  function rotateOnto(from, to) {
    let crossSum = 0;
    let dotSum = 0;
    for (let i = 0; i < from.length; i += 1) {
      crossSum += from[i].x * to[i].y - from[i].y * to[i].x;
      dotSum += from[i].x * to[i].x + from[i].y * to[i].y;
    }
    const theta = Math.atan2(crossSum, dotSum);
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    return from.map((point) => ({
      x: point.x * cos - point.y * sin,
      y: point.x * sin + point.y * cos,
    }));
  }

  function rmsDistance(a, b) {
    let sumSquares = 0;
    for (let i = 0; i < a.length; i += 1) {
      sumSquares += (a[i].x - b[i].x) ** 2 + (a[i].y - b[i].y) ** 2;
    }
    return Math.sqrt(sumSquares / a.length);
  }

  function alignedResidual(from, to) {
    return rmsDistance(rotateOnto(from, to), to);
  }

  function averageShape(shapes) {
    const count = shapes[0].length;
    const mean = Array.from({ length: count }, () => ({ x: 0, y: 0 }));
    for (const shape of shapes) {
      for (let i = 0; i < count; i += 1) {
        mean[i].x += shape[i].x;
        mean[i].y += shape[i].y;
      }
    }
    for (const point of mean) {
      point.x /= shapes.length;
      point.y /= shapes.length;
    }
    return mean;
  }

  // Generalized Procrustes. Averaging shapes that have not been rotated onto a
  // common frame destroys the mean: a face rotating through the sequence
  // averages toward its own centroid, and every frame then reads as
  // inconsistent with it. Each shape is rotated onto the reference first, and
  // the mean is refined a couple of times so the result does not depend on
  // which frame happened to be first.
  //
  // `indices`, when given, restricts which landmarks the fit is computed from
  // while still transforming all of them.
  function procrustesMean(shapes, iterations = 2, indices = null) {
    let reference = shapes[0];
    let aligned = shapes;

    for (let pass = 0; pass < iterations; pass += 1) {
      aligned = shapes.map((shape) => rotateOntoUsing(shape, reference, indices));
      const next = averageShape(aligned);
      const prepared = indices ? centerAndScaleOn(next, indices) : centerAndScale(next);
      reference = prepared ?? next;
    }

    return { mean: reference, aligned };
  }

  // Every landmark the taxonomy marks rigid. Returns null when the topology
  // supplies too few for a fit, which the caller turns into an abstention: a
  // missing anchor and an untrusted anchor deserve the same answer.
  function rigidIndicesFor(topology) {
    if (!topology || !topology.regions) return null;

    const indices = regionsApi.FACIAL_REGIONS.filter(
      (region) => region.rigidity === regionsApi.RIGIDITY_CLASS.RIGID
    ).flatMap((region) => topology.regions[region.id] || []);

    return indices.length >= MIN_LANDMARKS ? indices : null;
  }

  // RMS distance between two shapes over a chosen subset of landmarks.
  function subsetResidual(shape, reference, indices) {
    const a = [];
    const b = [];
    for (const index of indices) {
      if (!shape[index] || !reference[index]) continue;
      a.push(shape[index]);
      b.push(reference[index]);
    }
    return a.length === 0 ? null : rmsDistance(a, b);
  }

  function boundsOf(points) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const point of points) {
      if (point.x < minX) minX = point.x;
      if (point.y < minY) minY = point.y;
      if (point.x > maxX) maxX = point.x;
      if (point.y > maxY) maxY = point.y;
    }
    if (!Number.isFinite(minX) || !(maxX > minX) || !(maxY > minY)) return null;

    const x = clamp01(minX);
    const y = clamp01(minY);
    return {
      x: round(x),
      y: round(y),
      width: round(Math.min(1 - x, maxX - minX)),
      height: round(Math.min(1 - y, maxY - minY)),
    };
  }

  // Residual to consistency. A residual of 0 is perfect agreement; `scale` sets
  // how quickly disagreement is penalised.
  function consistencyFrom(residual, scale) {
    if (!Number.isFinite(residual)) return null;
    return clamp01(1 / (1 + residual / scale));
  }

  function usableFrames(frames) {
    return frames.filter(
      (frame) =>
        Array.isArray(frame?.landmarks) && frame.landmarks.length >= MIN_LANDMARKS
    );
  }

  // Provisional. The obvious per-region measure -- mean frame-to-frame
  // displacement -- is wrong, and wrong on the most ordinary content there is:
  // a person talking moves their lips a great deal between frames, so a
  // magnitude-based scalar would score every speaking subject as inconsistent.
  //
  // What separates natural motion from generated motion is smoothness, not
  // distance. Muscle acting on tissue has inertia and damping, so natural
  // trajectories have small second derivatives relative to their first.
  // Generation producing each frame independently has no such constraint.
  //
  // roughness = mean|second difference| / mean|first difference|, which is
  // scale-free with respect to how far the region actually moved. For a
  // sinusoid at omega radians per frame the ratio tends to omega; for a
  // sign-alternating signal it is 2; and if the shape were resampled
  // independently each frame, first differences would have variance 2*sigma^2
  // and second differences 6*sigma^2, putting it at sqrt(3) ~ 1.73.
  //
  // At a scale of 0.5: a 20-frame articulation cycle scores about 0.61 and the
  // frame-independent limit about 0.22. The separation is the claim; the
  // absolute values move with this constant, which is not calibrated.
  const SHAPE_ROUGHNESS_SCALE = 0.5;

  // A second difference needs three frames.
  const MIN_REGION_FRAMES = 3;

  function centroidRelative(points) {
    let cx = 0;
    let cy = 0;
    for (const point of points) {
      cx += point.x;
      cy += point.y;
    }
    cx /= points.length;
    cy /= points.length;
    return points.map((point) => ({ x: point.x - cx, y: point.y - cy }));
  }

  function rmsOver(count, term) {
    let sum = 0;
    for (let k = 0; k < count; k += 1) sum += term(k);
    return Math.sqrt(sum / count);
  }

  // Returns null -- meaning "omit this region" -- whenever the quantity cannot
  // be measured. Absent must never reach the caller as 0, which would read
  // downstream as a measurement that was taken and came back perfect.
  function regionRoughnessConsistency(shapes, indices, options) {
    if (shapes.length < MIN_REGION_FRAMES) return null;

    const sequence = [];
    for (const shape of shapes) {
      const points = indices.map((index) => shape[index]);
      // Every frame must carry every landmark, or the differences below would
      // compare different point sets.
      if (points.some((point) => !point)) return null;
      // Removing the centroid isolates shape change from gross region motion.
      // Without it a jaw that opens or a brow that raises would dominate, and
      // this would be an expression detector rather than a consistency check.
      sequence.push(centroidRelative(points));
    }

    if (options.locallyAligned) {
      // Articulated regions are bone: their pose may vary but their shape may
      // not. Rotating each frame onto the previous one removes the hinge and
      // leaves only shape change, which for bone is a far stronger anomaly
      // than the same change would be in soft tissue.
      for (let t = 1; t < sequence.length; t += 1) {
        sequence[t] = rotateOnto(sequence[t], sequence[t - 1]);
      }
    }

    const count = sequence[0].length;

    const first = [];
    for (let t = 1; t < sequence.length; t += 1) {
      first.push(
        rmsOver(count, (k) => {
          const dx = sequence[t][k].x - sequence[t - 1][k].x;
          const dy = sequence[t][k].y - sequence[t - 1][k].y;
          return dx * dx + dy * dy;
        })
      );
    }

    const second = [];
    for (let t = 2; t < sequence.length; t += 1) {
      second.push(
        rmsOver(count, (k) => {
          const ax = sequence[t][k].x - 2 * sequence[t - 1][k].x + sequence[t - 2][k].x;
          const ay = sequence[t][k].y - 2 * sequence[t - 1][k].y + sequence[t - 2][k].y;
          return ax * ax + ay * ay;
        })
      );
    }

    const meanFirst = mean(first);
    const meanSecond = mean(second);
    if (meanFirst === null || meanSecond === null) return null;

    // Static: the denominator is near zero and the ratio means nothing.
    if (meanFirst < options.minRegionMotion) return null;

    return consistencyFrom(meanSecond / meanFirst, SHAPE_ROUGHNESS_SCALE);
  }

  // Spacing variance, accumulated only between landmarks that are genuinely
  // adjacent.
  //
  // Walking the landmark array in raw index order is wrong: in every standard
  // topology, consecutive indices are neighbours only *within* a contour run. A
  // jump from the end of the jaw to the start of a brow is a large distance
  // that means nothing anatomically, and folding it into the variance dilutes
  // the signal this metric exists to carry. Measured on a synthetic ring, one
  // such cross-run gap dropped continuity from 1.00 to 0.38.
  function spacingCoefficient(shapes, runs) {
    let sum = 0;
    let squares = 0;
    let count = 0;

    for (const shape of shapes) {
      for (const indices of runs) {
        for (let i = 1; i < indices.length; i += 1) {
          const a = shape[indices[i - 1]];
          const b = shape[indices[i]];
          // A run may name an index this track does not carry.
          if (!a || !b) continue;
          const d = Math.hypot(b.x - a.x, b.y - a.y);
          sum += d;
          squares += d * d;
          count += 1;
        }
      }
    }

    if (count === 0) return 0;
    const spacingMean = sum / count;
    const variance = Math.max(0, squares / count - spacingMean * spacingMean);
    return spacingMean > 1e-9 ? Math.sqrt(variance) / spacingMean : 0;
  }

  // Without a topology there is no way to know which landmarks are adjacent, so
  // the whole array is treated as one run. That reproduces the previous
  // behaviour exactly, and the caller records a limitation saying so rather
  // than letting the weaker measurement pass as the stronger one.
  function runsFor(topology, landmarkCount) {
    const runs = topology && topology.runs ? Object.values(topology.runs) : null;
    if (!runs || runs.length === 0) {
      return [Array.from({ length: landmarkCount }, (_, i) => i)];
    }
    return runs;
  }

  // Reduces one track to a summary plus scalars. Landmarks, the mean shape, and
  // every aligned shape are local to this function and never returned.
  function summarizeTrack(track, options) {
    const frames = usableFrames(track?.frames ?? []);
    if (frames.length < MIN_FRAMES) return null;

    const landmarkCount = Math.min(...frames.map((f) => f.landmarks.length));
    const truncated = frames.map((frame) => frame.landmarks.slice(0, landmarkCount));

    // Landmarks the anchor is fitted on. Null means no topology was supplied,
    // in which case the whole-face fit is used exactly as before.
    const anchor = options.rigidIndices || null;

    const normalized = [];
    for (const shape of truncated) {
      const prepared = anchor ? centerAndScaleOn(shape, anchor) : centerAndScale(shape);
      if (prepared) normalized.push(prepared);
    }
    if (normalized.length < MIN_FRAMES) return null;

    // Named meanShape, not mean: the mean() helper is used below and a
    // destructured `mean` would shadow it.
    const { mean: meanShape, aligned } = procrustesMean(normalized, 2, anchor);
    const residuals = aligned.map((shape) => rmsDistance(shape, meanShape));

    // How far the anchor disagrees with itself, averaged over every frame
    // rather than sampled from one. If the landmarks we anchored on do not
    // agree with each other, the reference frame is not trustworthy and no
    // region measured against it means anything.
    const rigidResidual = anchor
      ? mean(aligned.map((shape) => subsetResidual(shape, meanShape, anchor)))
      : null;

    // Topology: how far each frame sits from the track's own mean shape.
    const meanResidual =
      residuals.reduce((sum, value) => sum + value, 0) / residuals.length;

    // Temporal: how much that disagreement jumps between consecutive frames.
    // A steady offset is a different signal from a sudden break.
    let stepSum = 0;
    for (let i = 1; i < normalized.length; i += 1) {
      stepSum += alignedResidual(normalized[i - 1], normalized[i]);
    }
    const meanStep = normalized.length > 1 ? stepSum / (normalized.length - 1) : 0;

    // Contour continuity: variability of adjacent-landmark spacing, which
    // breaks when a splice boundary cuts through the face outline. Measured
    // within contour runs, so only genuinely adjacent landmarks contribute.
    const spacingCv = spacingCoefficient(
      normalized,
      runsFor(options.topology, landmarkCount)
    );

    const expectedFrames = Math.max(
      frames.length,
      Number.isFinite(track?.expectedFrameCount) ? track.expectedFrameCount : 0
    );

    const visibilities = frames
      .map((frame) => clamp01(frame.visibleFraction))
      .filter((value) => value !== null);
    const meanVisibility = visibilities.length
      ? visibilities.reduce((sum, value) => sum + value, 0) / visibilities.length
      : null;

    const detectionConfidences = frames
      .map((frame) => clamp01(frame.detectionConfidence))
      .filter((value) => value !== null);
    const meanDetection = detectionConfidences.length
      ? detectionConfidences.reduce((sum, value) => sum + value, 0) /
        detectionConfidences.length
      : null;

    // Per-region scalars, computed in the rigid reference frame. Only produced
    // when a topology named the landmarks; a region that cannot be measured is
    // left out of the map rather than given a value.
    const regions = {};
    if (options.topology && anchor) {
      for (const region of regionsApi.FACIAL_REGIONS) {
        const indices = options.topology.regions?.[region.id] || [];
        if (indices.length < MIN_LANDMARKS) continue;

        const value = regionRoughnessConsistency(aligned, indices, {
          minRegionMotion: options.minRegionMotion,
          locallyAligned: region.rigidity === regionsApi.RIGIDITY_CLASS.ARTICULATED,
        });

        if (value !== null) regions[region.id] = round(value);
      }
    }

    const lastShape = truncated[truncated.length - 1];

    return {
      regions,
      summary: {
        faceTrackId: String(track?.faceTrackId ?? 'unassigned').slice(0, 80),
        bounds: boundsOf(lastShape),
        frameCount: frames.length,
        landmarkCount,
        visibleFraction: meanVisibility === null ? null : round(meanVisibility),
        confidence: meanDetection === null ? null : round(meanDetection),
      },
      scalars: {
        topology: consistencyFrom(meanResidual, options.residualScale),
        temporal: consistencyFrom(meanStep, options.residualScale),
        contour: clamp01(1 - spacingCv),
        trackContinuity: expectedFrames ? clamp01(frames.length / expectedFrames) : null,
        // Follows the anchor when there is one. What this claims to measure is
        // how well pose was compensated, which is a statement about the
        // reference frame rather than about how much expression varied.
        poseQuality: consistencyFrom(
          rigidResidual === null ? meanResidual : rigidResidual,
          options.residualScale * 2
        ),
        alignment:
          rigidResidual === null
            ? null
            : consistencyFrom(rigidResidual, RIGID_RESIDUAL_SCALE),
        occlusion: meanVisibility,
      },
    };
  }

  function mean(values) {
    const usable = values.filter((value) => Number.isFinite(value));
    if (usable.length === 0) return null;
    return usable.reduce((sum, value) => sum + value, 0) / usable.length;
  }

  function insufficient({ frameFingerprint, sampledAt, testedScope, model, reason }) {
    return {
      status: 'insufficient',
      frameFingerprint,
      sampledAt,
      confidence: null,
      testedScope,
      model,
      findings: [],
      faces: [],
      temporalWindow: { startedAt: 0, endedAt: 0, frameCount: 0, durationMs: 0 },
      metrics: {},
      limitations: [reason],
    };
  }

  function postprocessFacialMappingOutputs({
    tracks,
    frameFingerprint,
    sequenceFingerprint,
    sampledAt = Date.now(),
    testedScope = 'Visible faces in the current rendered screen observation',
    model = { name: 'transpaency-facial-mapping', version: 'unversioned' },
    temporalWindow,
    thresholds = {},
    // The landmark topology, injected rather than imported. No postprocess
    // module in this repository requires a sibling: these files load by script
    // tag as well as by require, so an import would break the renderer path.
    // Absent is legal and leaves behaviour unchanged.
    topology = null,
  }) {
    const anomalyThreshold = thresholds.anomaly ?? 0.7;
    const sufficiencyThreshold = thresholds.sufficiency ?? 0.5;
    const residualScale = thresholds.residualScale ?? 0.08;

    const base = { frameFingerprint, sampledAt, testedScope, model };

    if (!Array.isArray(tracks) || tracks.length === 0) {
      return insufficient({ ...base, reason: 'No face tracks were supplied.' });
    }

    // A topology that cannot supply an anchor is worse than no topology at all:
    // it promises region measurement and cannot deliver a frame to measure
    // against. A missing anchor and an untrusted one get the same answer.
    const rigidIndices = rigidIndicesFor(topology);
    if (topology && !rigidIndices) {
      return insufficient({
        ...base,
        reason: 'The topology supplied fewer rigid landmarks than an alignment needs.',
      });
    }

    const summarized = tracks
      .slice(0, 16)
      .map((track) =>
        summarizeTrack(track, {
          residualScale,
          topology,
          rigidIndices,
          // Below this a region did not move enough for the roughness ratio to
          // mean anything. Provisional, tied to the residual scale so the two
          // move together.
          minRegionMotion: residualScale / 4,
        })
      )
      .filter(Boolean);

    if (summarized.length === 0) {
      return insufficient({
        ...base,
        reason:
          'No face track had enough frames or landmarks to compare geometry.',
      });
    }

    const metrics = {
      landmarkTopologyConsistency: round(mean(summarized.map((s) => s.scalars.topology))),
      temporalGeometryConsistency: round(mean(summarized.map((s) => s.scalars.temporal))),
      contourContinuity: round(mean(summarized.map((s) => s.scalars.contour))),
      faceTrackContinuity: round(mean(summarized.map((s) => s.scalars.trackContinuity))),
      poseCompensationQuality: round(mean(summarized.map((s) => s.scalars.poseQuality))),
      occlusionRobustness: round(mean(summarized.map((s) => s.scalars.occlusion))),
    };

    if (rigidIndices) {
      const alignmentQuality = mean(summarized.map((s) => s.scalars.alignment));

      // Abstain rather than measure against a frame we do not trust. Occlusion,
      // a lost tracker, and an edited anchor all land here, and all three are
      // reasons to say nothing rather than to report twelve anomalies.
      if (alignmentQuality === null || alignmentQuality < MIN_ALIGNMENT_QUALITY) {
        return insufficient({
          ...base,
          reason:
            'The rigid landmarks did not agree with themselves, so the reference frame is untrusted.',
        });
      }

      metrics.alignmentQuality = round(alignmentQuality);

      // Merged across face tracks by taking the worst score per region. A
      // region is only as consistent as the least consistent face showing it,
      // and averaging would let one clean face mask another.
      //
      // A region absent from every track stays absent: it was not measured,
      // which is a different statement from measured and found consistent.
      const regions = {};
      for (const summary of summarized) {
        for (const [id, value] of Object.entries(summary.regions || {})) {
          regions[id] = id in regions ? Math.min(regions[id], value) : value;
        }
      }
      metrics.regions = regions;
    }

    // Sufficiency reflects how much usable geometry there was, not how anomalous
    // it looked: a short, half-occluded, poorly tracked face cannot support a
    // verdict in either direction.
    const sufficiency = clamp01(
      mean([
        metrics.faceTrackContinuity,
        metrics.occlusionRobustness,
        metrics.poseCompensationQuality,
      ])
    );

    const limitations = [
      'Expression, pose change, occlusion, and compression can disturb landmark geometry.',
      'Consistent geometry does not establish authenticity, identity, or liveness.',
    ];

    // Say plainly that the weaker measurement was taken. Without a topology,
    // spacing includes distances between landmarks that are not adjacent, so
    // the number is noisier than it looks.
    if (!topology) {
      limitations.push(
        'No landmark topology was supplied, so contour spacing was computed over raw index order and may include distances between landmarks that are not adjacent.'
      );
    }

    if (sufficiency === null || sufficiency < sufficiencyThreshold) {
      const result = insufficient({
        ...base,
        reason: 'Face tracking was too short, occluded, or unstable to test geometry.',
      });
      result.faces = summarized.map((s) => s.summary);
      result.metrics = { ...metrics, evidenceSufficiency: round(sufficiency) };
      result.sequenceFingerprint = sequenceFingerprint;
      result.temporalWindow = temporalWindow ?? result.temporalWindow;
      return result;
    }

    // Anomaly is driven by the weakest of the three geometry channels, not
    // their mean. They measure independent kinds of consistency, so a break in
    // any one is a real inconsistency, and averaging dilutes exactly the signal
    // being looked for. Measured on synthetic tracks:
    //
    //   case                    topology  temporal  contour  -> mean / worst
    //   stable                     1.00      1.00     1.00      0.00 / 0.00
    //   rigid motion (pose+scale)  1.00      1.00     1.00      0.00 / 0.00
    //   uniformly odd shape        1.00      1.00     1.00      0.00 / 0.00
    //   mid-sequence break         0.25      0.64     0.42      0.56 / 0.76
    //
    // The mean puts a genuine break at 0.56, below any threshold that also
    // clears rigid motion with margin. The worst channel separates cleanly.
    // Note the uniformly odd shape stays at 0: this tests consistency, not
    // whether a face looks unusual.
    const channels = [
      metrics.landmarkTopologyConsistency,
      metrics.temporalGeometryConsistency,
      metrics.contourContinuity,
    ].filter((value) => Number.isFinite(value));

    const anomalyProbability =
      channels.length === 0 ? null : clamp01(1 - Math.min(...channels));

    if (anomalyProbability === null) {
      const result = insufficient({
        ...base,
        reason: 'No geometry channel produced a usable consistency score.',
      });
      result.faces = summarized.map((s) => s.summary);
      result.sequenceFingerprint = sequenceFingerprint;
      return result;
    }

    const detected = anomalyProbability >= anomalyThreshold;
    const findings = detected
      ? summarized
          .filter((s) => Number.isFinite(s.scalars.temporal) && s.scalars.temporal < 0.5)
          .slice(0, 32)
          .map((s) => ({
            type: 'temporal_geometry_break',
            faceTrackId: s.summary.faceTrackId,
            confidence: round(clamp01(1 - s.scalars.temporal)),
            bounds: s.summary.bounds,
            explanation:
              'Pose-compensated facial geometry changed more between frames than tracking noise explains.',
          }))
          .filter((finding) => finding.bounds)
      : [];

    return {
      status: detected ? 'anomaly_detected' : 'no_anomaly_detected',
      frameFingerprint,
      sequenceFingerprint,
      sampledAt,
      confidence: round(detected ? anomalyProbability : 1 - anomalyProbability),
      testedScope,
      model,
      findings,
      faces: summarized.map((s) => s.summary),
      temporalWindow: temporalWindow ?? {
        startedAt: 0,
        endedAt: 0,
        frameCount: Math.max(...summarized.map((s) => s.summary.frameCount)),
        durationMs: 0,
      },
      metrics: {
        ...metrics,
        modelAnomalyProbability: round(anomalyProbability),
        evidenceSufficiency: round(sufficiency),
      },
      limitations,
    };
  }

  return {
    postprocessFacialMappingOutputs,
    centerAndScale,
    alignedResidual,
    consistencyFrom,
  };
});
