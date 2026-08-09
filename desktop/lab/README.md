# Reality Lens Lab

A second window holding two tools. Open it from the chart icon in the overlay
titlebar, or launch with `npm.cmd start -- --open-lab`.

It runs under the same Electron posture as the overlay: `contextIsolation`,
`sandbox`, no node integration, navigation and window-open denied, and
`setContentProtection(true)` so the lab excludes itself from capture — the lab
displays evidence about what is on screen, so capturing it would feed the
product's own UI back into an observation.

The lab has its own preload (`../lab-preload.js`) and its own IPC channels.
**It can never arm or start a capture**: `capture:*`, `analysis:*`, and
`overlay:*` remain bound to the overlay by `assertOverlaySender`.

## Pipeline monitor (`monitor.js`)

Shows one observation at a time:

- **Execution timeline** — every stage positioned by real start time and
  duration, so the sequential gate, the concurrent 3–9 fan-out, and the 6A–6D
  subproviders inside Layer 6 are visible as they actually ran.
- **Stage cards** grouped by wave, each showing status, duration, record count,
  and the evidence classes it emitted. Stages that never ran read `not reached`
  rather than disappearing.
- **Detail rail** — the full evidence record for a selected stage: claim, method,
  result, evidence class, confidence, scope, independence group, freshness
  window, every limitation, and the raw `details` object.
- **Fused claims** — what Layer 10 concluded per claim and what Layer 11 decided.

`insufficient` and `probabilistic_negative` are rendered as distinct states,
because they are distinct facts.

### Probes

The probe control runs the pipeline against synthetic input that never touches
the screen. It exists to make hard-to-trigger behaviour observable — a stale
result, a result bound to another frame, all-negative results that must stay
`unresolved`, and a processing profile that narrows a downstream test. Probes are
labelled as probes throughout.

Traces are held in memory for the open monitor and discarded when it closes.
They are never written to disk.

## Live log (`logview.js`)

The monitor shows one observation at a time, which is the wrong shape for a live
session. The log is the running view, and its job is to show **why a claim scored
the way it did** — so it is organised the way the evidence is actually scoped
rather than as a flat stream of lines.

One card per observation, containing:

- **A region map** — the frame as a box with each bound region drawn inside it.
  Positions only. This window never receives pixels, so the map is deliberately a
  wireframe and not a preview; a region a provider reported on is filled, one
  nobody reported on stays dashed.
- **Whole observation** — records scoped to the observation rather than to any
  region. Provenance, integrity, and source identity live here, because they are
  properties of the whole thing.
- **One section per bound region**, holding the records attributed to it. A
  region no provider reported on says exactly that.
- **Why these scores** — per claim: the status, the Layer 10 rule that fired, the
  tally of evidence classes, and the records that actually moved it. When nothing
  moved a claim the deciding list is empty and the card says so, because the
  shortfall is the reason and no record should be blamed for it.

Attribution comes from `evidence.pointOfInterestId`. A model result names its own
`clientDetectionId` — it is computed before Layer 1 has minted anything — and the
subprovider resolves that against the regions Layer 1 actually bound, only after
the fingerprint binding has passed. A rejected result is never attributed.

With no model connected the model strip reads `no model connected` four times per
frame and every region reads `no provider reported on this region`, which is the
honest current state.

The log is derived entirely from traces, so it can only ever show what already
crossed the sanitization boundary. It holds the last 200 observations in memory.
Text filter, follow-tail, and copy-to-clipboard operate on the filtered view.

## Labeling workbench (`trainer.js`)

Scroll through a folder of images and call each one real or AI.

- The corpus is shuffled deterministically, so classes arrive interleaved.
- **Blind mode** hides the file path — a path can name the label — and reveals
  the folder-derived answer only after you commit. The scoreboard tracks your
  accuracy, per-class recall, and confusion matrix.
- Calling something AI opens the manipulation-type row from the Layer 6C dataset
  label set.
- `R` real, `A` AI, `U` unsure, `S` skip, `↑`/`↓` to move.

Images load lazily and are held as a small ring of blob URLs. The renderer never
receives a path: it asks for an opaque sample id, and the main process resolves
it against the corpus it scanned from the folder chosen in a native dialog.

Export writes a Layer 6C manifest. See [`src/training/README.md`](../../src/training/README.md)
for the rights gate and the known limits of an exported manifest.

### Region annotation

`B` toggles drawing. Drag on the image to mark where the evidence is; click a box
to edit it; `Del` removes it. Each region carries what kind of manipulation it
is, **how you know**, a confidence, and a free-text "why".

Coordinates are normalized against the **rendered image**, not the media box, so
they stay correct under letterboxing and survive a window resize.

The `known` / `inferred` split is the important control. `known` means you
generated the image or hold the original; `inferred` means it is your judgement
from looking at it. **Only `known` regions reach the training export** — a
detector trained on inferred boxes learns human intuition rather than generation
artifacts. Inferred regions stay in the session and in the CSV, labelled as
inferred, so nothing is lost, only gated.

Export writes a YOLO label set (`labels/*.txt` plus `data.yaml`) and a
`regions.csv` holding every region including the excluded ones. Authentic regions
are recorded as hard negatives but are not emitted as a detection class, because
background is implicit in detection training.
