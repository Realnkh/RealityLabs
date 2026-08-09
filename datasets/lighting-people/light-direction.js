// Light-source geometry for labelling composites.
//
// Yale B records each source as an azimuth/elevation pair in degrees. Azimuth
// difference alone is a poor severity measure: two sources 180 degrees apart in
// azimuth are nearly coincident when both sit near the pole. Converting to unit
// vectors and taking the angle between them gives the true separation, which is
// what a lighting-consistency model should be calibrated against.

const DEG = Math.PI / 180;

function toUnitVector({ azimuthDeg, elevationDeg }) {
  const az = azimuthDeg * DEG;
  const el = elevationDeg * DEG;
  const cosEl = Math.cos(el);
  return {
    x: cosEl * Math.sin(az),
    y: Math.sin(el),
    z: cosEl * Math.cos(az),
  };
}

// Angle between two light directions, in degrees, on [0, 180].
function separationDeg(a, b) {
  if (
    !Number.isFinite(a?.azimuthDeg) ||
    !Number.isFinite(a?.elevationDeg) ||
    !Number.isFinite(b?.azimuthDeg) ||
    !Number.isFinite(b?.elevationDeg)
  ) {
    return null;
  }

  const u = toUnitVector(a);
  const v = toUnitVector(b);
  const dot = u.x * v.x + u.y * v.y + u.z * v.z;
  // Guard against floating-point drift pushing |dot| past 1.
  return Math.acos(Math.min(1, Math.max(-1, dot))) / DEG;
}

module.exports = { toUnitVector, separationDeg };
