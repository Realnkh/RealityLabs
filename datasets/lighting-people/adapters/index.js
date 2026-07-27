const yaleB = require('./yale-b');
const multiIllumination = require('./multi-illumination');
const subjectConditionFolders = require('./subject-condition-folders');

const ADAPTERS = Object.freeze([
  yaleB,
  multiIllumination,
  subjectConditionFolders,
]);

function adapterById(id) {
  return ADAPTERS.find((adapter) => adapter.id === id) || null;
}

function detectAdapter(relativePaths) {
  let best = null;
  for (const adapter of ADAPTERS) {
    const matched = relativePaths.filter((path) => adapter.parse(path)).length;
    if (matched > 0 && (!best || matched > best.matched)) {
      best = { adapter, matched };
    }
  }
  return best ? best.adapter : null;
}

module.exports = { ADAPTERS, adapterById, detectAdapter };
