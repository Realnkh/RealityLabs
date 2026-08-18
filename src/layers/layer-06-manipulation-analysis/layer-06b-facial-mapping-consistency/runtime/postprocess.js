(function exposeFacialMappingPostprocess(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.FacialMappingPostprocess = Object.freeze(api);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function createApi() {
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
  function procrustesMean(shapes, iterations = 2) {
    let reference = shapes[0];
    let aligned = shapes;

    for (let pass = 0; pass < iterations; pass += 1) {
      aligned = shapes.map((shape) => rotateOnto(shape, reference));
      const next = averageShape(aligned);
      const prepared = centerAndScale(next);
      reference = prepared ?? next;
    }

    return { mean: reference, aligned };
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

    const normalized = [];
    for (const shape of truncated) {
      const prepared = centerAndScale(shape);
      if (prepared) normalized.push(prepared);
    }
    if (normalized.length < MIN_FRAMES) return null;

    const { mean, aligned } = procrustesMean(normalized);
    const residuals = aligned.map((shape) => rmsDistance(shape, mean));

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

    const lastShape = truncated[truncated.length - 1];

    return {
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
        poseQuality: consistencyFrom(meanResidual, options.residualScale * 2),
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

    const summarized = tracks
      .slice(0, 16)
      .map((track) => summarizeTrack(track, { residualScale, topology }))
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
