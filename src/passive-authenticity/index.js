// Passive video authenticity subsystem.
//
// Observes video that is already on screen. It cannot challenge anything: no
// flash sequence, no pupil reflex test, no smooth-pursuit target, no photon
// nonce. Those require controlling the camera and emitting illumination, which
// this product does not do. Every active layer is out of scope here.
//
// Additive to the numbered evidence pipeline in src/layers/. Nothing in that
// pipeline is modified or replaced by this module.

const columns = require('./columns');
const layerResult = require('./layer-result');
const trustVector = require('./trust-vector');
const clip = require('./clip');
const registry = require('./registry');
const fusion = require('./fusion');
const frameStats = require('./frame-stats');
const confounderGate = require('./confounder-gate');
const { reference_probe } = require('./layers/reference-probe');

// Layers registered so far. One entry, and it is the wiring probe rather than
// a real measurement -- see the build order in the specification.
function createDefaultRegistry() {
  return new registry.LayerRegistry().register(reference_probe);
}

module.exports = {
  ...columns,
  ...layerResult,
  ...trustVector,
  ...clip,
  ...registry,
  ...fusion,
  ...frameStats,
  ...confounderGate,
  reference_probe,
  createDefaultRegistry,
};
