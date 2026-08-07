# Layer 6: Multimodal Manipulation Analysis

Runs modality-specific and cross-modal checks for generation, editing, splicing,
replay, impersonation, and presentation attacks.

Submodules may include:

- **Layer 6A: Lighting and Shadow Consistency** — compares illumination,
  shadows, color temperature, and reflections within a scoped image or POI
- **Layer 6B: Facial Mapping Consistency** — evaluates fingerprint-bound facial
  landmark topology, contour continuity, and temporal geometry without retaining
  raw landmarks or performing identity recognition
- **Layer 6C: Synthetic Media Detection** — evaluates learned signals associated
  with generated and generatively manipulated media without inspecting
  provenance markers or retaining raw pixels and embeddings
- **Layer 6D: Image Processing and Filter Characterization** — characterizes the
  visible processing chain (tone mapping, colour grading, smoothing, warping,
  recompression, overlays), reports region-local processing as its own
  probabilistic evidence, and supplies the evaluability envelope that 6A and 6B
  consume
- **Layer 6E: Composite Boundary Consistency** — finds the join where generated
  content was blended onto an original (face perimeter, hairline, mouth region,
  subject/background) and tests whether both sides behave like one capture,
  without classifying the subject or retaining contours, mattes, or landmarks
- **Layer 6F: Perioral Coupling** — tests whether mouth-corner motion carries the
  cheek displacement that zygomaticus major makes unavoidable, catching
  region-limited edits that regenerate the mouth while leaving the cheeks as
  untouched source pixels; keys on corner elevation rather than jaw opening, and
  abstains when the corners barely move
- **Layer 6G: Periocular Coupling** — tests whether brow raising carries the
  forehead corrugation that frontalis makes unavoidable, and whether both
  eyelids blink together, catching swaps whose mask stops at the eyebrows and
  leaves the forehead as untouched source; keys on brow elevation rather than
  lowering, and abstains when the brows are never raised
- Image and video forensics
- Audio and speaker forensics
- Document and web-structure analysis
- Lip/audio, caption/media, and account/participant consistency
- Model routing, calibration, and versioning

Outputs probabilistic evidence with tested scope and limitations. "No signal
detected" never proves natural origin.

Each submodule returns its own evidence record. Layer 6 does not average or
silently combine provider scores; Layer 10 performs claim-level fusion.

Layer 6 owns the processing envelope so that submodules never import one
another. It calls `processingEnvelopeFor` once per consumer and injects the
result through the shared provider context. A closed envelope downgrades an
applicable 6A, 6B, or 6F result to `insufficient` — never to a negative — and
applies to positive and negative results alike, so it narrows scope rather than
explaining a finding away. 6F is gated at a tighter threshold than the others
because a beauty filter does not merely add noise to its measurement: it
displaces cheeks and mouth corners independently of the underlying muscle,
which is the exact signature 6F reads as decoupling.

Layer 6C includes a dataset specification and manifest validator. It requires
documented ML-training permission and prevents source media, derivation groups,
people, scenes, prompts, and exact generator versions from crossing data
splits.

Submodules must be independent in *mechanism*, not merely separate in code. 6D
measures statistical continuity across a join rather than how the content looks,
so it does not share a failure mode with 6C, a learned classifier that may pick
up the same appearance cues. It also excludes illumination continuity, which is
6A's measurement. Two providers that fail together are one voice at Layer 10
regardless of how they are packaged.

6F is independent of 6E on the same grounds. 6E looks for the seam where
generated content was joined; 6F looks for the physiology that should exist
behind it. A perfectly blended boundary defeats 6E and leaves 6F untouched,
because no amount of blending invents a zygomaticus contraction in cheek pixels
that were never regenerated. 6F is likewise distinct from 6B: 6B asks whether
landmark geometry is self-consistent over time, while 6F asks whether two
regions move together as muscle requires. A region-limited edit can keep each
region internally coherent while breaking the relationship between them.

6F and 6G are the weakest pairing in this set and should be read as such. Both
derive displacement from landmarks and both are suppressed by the same filter
signatures, so they share failure modes and are not two independent voices at
Layer 10 in the way 6A and 6C are. What they do give is coverage of different
*attacks*: 6F reads the mouth-cheek link that lip-sync breaks, 6G the
brow-forehead link that a swap masked at the eyebrows breaks. A lip-sync edit
leaves the upper face untouched and 6G stays silent; a swap masked at the brows
leaves the mouth-cheek relationship intact and 6F may stay silent. Treat a
result from both as one strong signal rather than two.
