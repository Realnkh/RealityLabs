const DIRECTIONAL = /(?:^|[\\/])yaleB(\d{2})_P(\d{2})A([+-]\d{3})E([+-]\d{2})\.[^.]+$/i;
const AMBIENT = /(?:^|[\\/])yaleB(\d{2})_P(\d{2})_Ambient\.[^.]+$/i;

function parse(relativePath) {
  const directional = DIRECTIONAL.exec(relativePath);
  if (directional) {
    const [, subject, pose, azimuth, elevation] = directional;
    return {
      subjectId: `yaleB${subject}`,
      pose: `P${pose}`,
      conditionId: `A${azimuth}E${elevation}`,
      lighting: {
        kind: 'single_directional_source',
        azimuthDeg: Number(azimuth),
        elevationDeg: Number(elevation),
      },
    };
  }

  const ambient = AMBIENT.exec(relativePath);
  if (ambient) {
    const [, subject, pose] = ambient;
    return {
      subjectId: `yaleB${subject}`,
      pose: `P${pose}`,
      conditionId: 'ambient',
      lighting: {
        kind: 'ambient',
        azimuthDeg: null,
        elevationDeg: null,
      },
    };
  }

  return null;
}

module.exports = {
  id: 'extended-yale-b',
  label: 'Extended Yale Face Database B',
  subjectKind: 'human_face',
  parse,
};
