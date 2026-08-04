const IMAGE = /(?:^|[\\/])([A-Za-z0-9_-]+)[\\/]dir_(\d{1,2})_mip(\d)\.[^.]+$/;

function parse(relativePath) {
  const match = IMAGE.exec(relativePath);
  if (!match) return null;

  const [, scene, lightIndex, mip] = match;
  return {
    subjectId: scene,
    pose: null,
    conditionId: `dir_${lightIndex}`,
    lighting: {
      kind: 'indexed_flash_direction',
      sourceIndex: Number(lightIndex),
      azimuthDeg: null,
      elevationDeg: null,
    },
    variant: { mip: Number(mip) },
  };
}

module.exports = {
  id: 'mit-multi-illumination',
  label: 'A Dataset of Multi-Illumination Images in the Wild',
  subjectKind: 'scene_with_occupants',
  parse,
};
