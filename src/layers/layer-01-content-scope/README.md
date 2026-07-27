# Layer 1: Content Discovery and Scope Binding

Identifies the exact asset, stream, on-screen region, document, or action being
evaluated.

Inputs:

- File, URL, DOM selection, screen region, call, or stream
- Source application and user intent

Outputs:

- `ContentObservation`
- Child observations for visible points of interest
- Session nonce
- Exact digest where possible
- Perceptual fingerprint where exact bytes are unavailable
- Capture method, coordinates, source, time, and assurance

Results from later layers must bind to this observation ID.

For screen observations, candidate regions are proposed locally from rendered
pixels and normalized to the range `0..1`. Layer 1 validates those bounds and
binds every accepted region to the parent observation and frame fingerprint.
A candidate region is scope metadata, not evidence that it is truly a complete
post, advertisement, or other semantic object.
