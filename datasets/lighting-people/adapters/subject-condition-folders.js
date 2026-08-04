const IMAGE = /^([^\\/]+)[\\/]([^\\/]+)[\\/][^\\/]+\.[^.]+$/;

const NAMED_DIRECTIONS = Object.freeze({
  front: { azimuthDeg: 0, elevationDeg: 0 },
  left: { azimuthDeg: -90, elevationDeg: 0 },
  right: { azimuthDeg: 90, elevationDeg: 0 },
  above: { azimuthDeg: 0, elevationDeg: 60 },
  below: { azimuthDeg: 0, elevationDeg: -60 },
  back: { azimuthDeg: 180, elevationDeg: 0 },
});

function parse(relativePath) {
  const match = IMAGE.exec(relativePath);
  if (!match) return null;

  const [, subjectId, conditionId] = match;
  const named = NAMED_DIRECTIONS[conditionId.toLowerCase()];
  return {
    subjectId,
    pose: null,
    conditionId,
    lighting: {
      kind: named ? 'named_direction' : 'unspecified',
      azimuthDeg: named ? named.azimuthDeg : null,
      elevationDeg: named ? named.elevationDeg : null,
    },
  };
}

module.exports = {
  id: 'subject-condition-folders',
  label: 'Generic <subject>/<lighting-condition>/<image> layout',
  subjectKind: 'unspecified',
  parse,
};
