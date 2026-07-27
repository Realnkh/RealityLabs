# Layer 4: Integrity, Freshness, and Replay

Determines whether the observed content is intact, current, and bound to the
expected session.

Checks:

- Exact and perceptual digests
- Nonces and timestamps
- Duplicate and replay evidence
- Stream discontinuities
- Container and metadata inconsistencies
- Visible-link and destination mismatch

Outputs integrity, freshness, replay, and substitution evidence independently.

