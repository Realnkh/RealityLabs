// The unit of analysis: a video already playing on screen.
//
// This system observes; it cannot challenge. There is no way to emit a flash,
// change the illumination, or ask the subject to do anything. Every property
// here is something readable from footage that already exists.
//
// `landmarkSeries` is cached on the clip rather than recomputed per layer.
// Several layers need face landmarks, and running a landmark detector once per
// layer would dominate the runtime for no benefit.

const REQUIRED_FIELDS = Object.freeze([
  'durationS',
  'bitrateKbps',
  'resolution',
  'hasAudio',
]);

function createClip({
  clipId = null,
  durationS,
  bitrateKbps,
  resolution,
  hasAudio,
  platform = null,
  sourceUrl = null,
  uploadMetadata = {},
  // Cached so a landmark detector runs once for the whole clip.
  landmarkSeries = null,
  frames = null,
  audio = null,
} = {}) {
  const clip = {
    clipId,
    durationS,
    bitrateKbps,
    resolution,
    hasAudio: Boolean(hasAudio),
    platform,
    sourceUrl,
    uploadMetadata,
    landmarkSeries,
    frames,
    audio,
  };

  for (const field of REQUIRED_FIELDS) {
    if (clip[field] === undefined || clip[field] === null) {
      throw new Error(`Clip is missing required field: ${field}`);
    }
  }
  if (!Number.isFinite(clip.durationS) || clip.durationS < 0) {
    throw new Error(`Clip durationS must be a non-negative number, got ${clip.durationS}`);
  }
  if (!Number.isFinite(clip.bitrateKbps) || clip.bitrateKbps < 0) {
    throw new Error(`Clip bitrateKbps must be a non-negative number, got ${clip.bitrateKbps}`);
  }
  if (
    !clip.resolution ||
    !Number.isFinite(clip.resolution.width) ||
    !Number.isFinite(clip.resolution.height)
  ) {
    throw new Error('Clip resolution must be { width, height }');
  }

  return Object.freeze(clip);
}

module.exports = { createClip, REQUIRED_FIELDS };
