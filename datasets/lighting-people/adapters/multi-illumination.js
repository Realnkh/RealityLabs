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
  // Verified against the SDK's own scenes.json: all 1015 scenes are unoccupied
  // rooms (lab, kitchen, living, basement, bedroom, bathroom, office, dining,
  // lobby). This corpus contains no human subjects.
  subjectKind: 'indoor_scene_no_human_subject',
  parse,
};
