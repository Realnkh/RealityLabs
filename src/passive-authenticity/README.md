# Passive video authenticity

Observes video that is already playing on screen and outputs one of four
verdicts: `VERIFIED_AUTHENTIC`, `MANIPULATED`, `LIKELY_SYNTHETIC`, or
`NO_SIGNAL`. **`NO_SIGNAL` is the correct answer for the overwhelming majority
of content and is the default.**

This subsystem is **additive**. Nothing in the numbered pipeline under
[`../layers/`](../layers/) is modified, renamed, or replaced.

## The one number

The binding constraint is **specificity, not accuracy**. Accuracy is never
computed or reported here — on a problem this imbalanced it is actively
misleading. At 2% synthetic prevalence:

| Sensitivity | Specificity | Fraction of flags correct |
|---|---|---|
| 0.95 | 0.95 | 28% |
| 0.90 | 0.99 | 65% |
| 0.90 | 0.995 | 78% |
| 0.80 | 0.999 | 94% |

Sensitivity barely moves the result. A missed synthetic video costs one silent
failure; a false flag costs user trust across every future flag. Target is
99.5% specificity at whatever sensitivity that permits.

## Columns

Layers are grouped by the attacker capability that defeats them **together**.
Adding a layer to a column that already has several buys little; coverage
across columns is what makes evasion expensive.

| Column | Capability required to defeat it |
|---|---|
| `artifacts` | Retrain or re-architect the generator. One-time, fully amortised. Weakest. |
| `composite` | Generate fully synthetic content with no real component and no laundering |
| `audiovisual` | Jointly model audio and video as one physical scene |
| `temporal` | Generate coherently over long horizons |
| `origin` | Compromise a signing key, or exist outside any provenance corpus |
| `context` | Operational discipline — aged accounts, staggered distribution |

Two properties are enforced in code with tests, not left as understandings:

- **`artifacts` may never flag alone**, even with all four of its layers
  maximally anomalous.
- **`origin` is asymmetric.** A valid manifest is strong evidence of
  authenticity; an absent manifest is *zero information*, because most
  authentic video has no manifest either. Absence never raises an anomaly.

## Status: steps 1 and 3 built; step 2 (fixtures) is the open human task

Per the specification's build order — one layer per work session, with measured
numbers before moving on. The gate was built ahead of the fixtures at the
project owner's direction; the consequence of that ordering is stated below
rather than hidden.

**Done — step 1:** interface (`LayerResult`, `TrustVector`, `Clip`),
registration with the duration gate, fusion implementing the five ordered
steps, one trivial layer wired end to end.

**Done — step 3, mechanisms only:** `confounder_gate`
([`confounder-gate.js`](confounder-gate.js), measurements in
[`frame-stats.js`](frame-stats.js)). Detects edge-preserving smoothing (flat
regions silenced while edges stay sharp — the combination natural footage and
natural blur both lack), geometric warp from landmark ratios, low bitrate,
tiny faces, missing audio, and targeted face-region degradation (surfaced as a
signal for `composite`, not an exclusion). Applies the §4 output rules,
records every exclusion reason, and is deterministic.

**Validated vs not, precisely:**

| Claim | Status |
|---|---|
| Mechanisms discriminate on constructed frames (filtered vs natural vs blurred, blocky vs smooth, degraded face vs normal) | Tested, 23 tests |
| §4 output rules (filter → artifacts+composite out; bitrate; face size; audio) | Tested |
| Missing pixel data excludes fragile columns rather than assuming clean | Tested |
| **Thresholds hold on real social video** | **NOT validated — requires fixtures** |

Every trust vector carries `quality.thresholdsValidated: false` until the
fixture numbers exist. Calibrate against
[`fixtures/passive-authenticity/`](../../fixtures/passive-authenticity/)
(instructions there), then run:

```bash
npm run fixtures:measure-gate
```

It reports filter-detection rate on `authentic_filtered` first, false-filter
rate on `authentic` second, and never reports accuracy.

`reference_probe` is **not one of the nineteen layers**. It exists to prove the
plumbing and abstains in production; delete it once two real layers are
registered.

## The nineteen layers

**6 already exist** elsewhere in this repo (see the overlap table further
down); **13 remain**. `confounder_gate` is not one of the nineteen — it is the
pre-filter and is built.

The **needs** column matters for planning: §12 forbids pretrained
fake/real classifiers and any neural network training, but permits pretrained
*feature* extractors — landmarks, identity embeddings, ASR — as components.
Six of the thirteen need no model at all.

### `artifacts` — defeated by retraining the generator
Weakest column, worst false-positive behaviour. **May never flag alone**;
enforced in `fusion.js` with a test.

| Layer | Measures | Min | Needs | Status |
|---|---|---|---|---|
| `spectral_upsampling` | 2D FFT → radial power spectrum → high-frequency rolloff slope and isolated periodic peaks left by transposed convolutions and diffusion upsamplers | 0s | nothing | **to build** |
| `lighting_consistency` | Spherical-harmonic light fit on the face vs. background light direction; reports angular error | 0s | — | **exists: Layer 6A** |
| `anatomy_plausibility` | Ear topology through rotation, teeth count stability, eyeglass continuity and refraction, jewelry symmetry, hair silhouette | 2s | landmarks | **to build** |
| `scene_physics` | Shadow convergence to one light source, mutual reflection consistency, vanishing points, sun angle vs. claimed location | 0s | partly nothing | **to build** |

### `composite` — defeated by fully synthetic generation with no real component
What makes cheap laundering expensive. Both major evasion routes land here.

| Layer | Measures | Min | Needs | Status |
|---|---|---|---|---|
| `recapture` | Filmed off a display: moiré FFT peaks, refresh banding, LED backlight chroma, absent parallax between subject and background | 1s | nothing | **to build — next** |
| `region_inconsistency` | Per-region noise, frequency and quantisation mismatch across mouth/eyes/nose/cheeks/jaw/forehead, plus blend-seam detection | 2s | landmarks | **~exists: Layer 6E** |
| `noise_coherence` | Is the noise one physical process? Real sensor noise scales with brightness and carries Bayer structure; added noise is uniform Gaussian | 1s | nothing | **to build** |

### `audiovisual` — defeated by jointly modelling audio and video
Strongest column, and the content supplies the speech for free.

| Layer | Measures | Min | Needs | Status |
|---|---|---|---|---|
| `viseme_sync` | Lip closure at every bilabial (/p/ /b/ /m/) within ±2 frames; mouth-interior texture entropy | 5s | ASR + forced alignment | **to build** |
| `acoustic_scene` | Room impulse response (RT60, early reflections) vs. the visible room; voice distance tracking speaker distance | 10s | partly nothing | **to build** |
| `voice_artifacts` | Vocoder traces: harmonic phase incoherence, over-smooth F0, missing breaths, jitter and shimmer | 5s | nothing | **to build** |

### `temporal` — defeated by long-horizon coherent generation
Power scales with duration; mostly abstains on short-form video, which is
correct. This is why the product is structurally stronger on meetings and
interviews than on feed clips.

| Layer | Measures | Min | Needs | Status |
|---|---|---|---|---|
| `identity_drift` | Face embedding distance from the clip's *own* rolling centroid — self-consistency, so it works on strangers | 30s | identity embedding | **to build** |
| `blink_statistics` | Rate, duration *distribution*, bilateral symmetry, inter-blink intervals. Compare distributions, not means | **300s** | landmarks | **to build** |
| `occlusion_response` | Behaviour at occlusion events — the world supplying the stress test this architecture can no longer emit | 30s | landmarks | **to build** |
| `geometry_drift` | Procrustes-aligned landmark geometry, low-passed below 0.5 Hz | 30s | — | **~exists: Layer 6B** |

### `origin` — asymmetric, and the only route to a positive verdict

| Layer | Measures | Min | Needs | Status |
|---|---|---|---|---|
| `c2pa_manifest` | Content Credentials: signature chain, coverage. Three outcomes, and `ABSENT` is **zero information** | 0s | — | **exists: Layer 3** |
| `perceptual_lineage` | Perceptual-hash match against known originals. Retrieval, not detection — does not decay as generators improve | 0s | corpus | **to build** |
| `earliest_appearance` | Earliest known appearance vs. claimed provenance | 0s | search index | **~exists: Layer 7** |

### `context` — defeated by attacker operational discipline
Corroborating only. **Never counts toward the two columns required to flag.**

| Layer | Measures | Min | Needs | Status |
|---|---|---|---|---|
| `account_signals` | Account age, posting velocity, history coherence, sibling-content fingerprints | 0s | platform metadata | **~exists: Layer 5** |
| `cross_account_spread` | Same clip across many unrelated accounts simultaneously. The only layer with a compounding asset behind it | 0s | index | **~exists: Layer 7** |

## Chrome deployment

This subsystem remains separate from the numbered pipeline, but it shares the
Chrome capture infrastructure described in
[`CHROME_EXTENSION_TARGET.md`](../../CHROME_EXTENSION_TARGET.md). The offscreen
document produces a decoded `Clip`; the service worker and side panel receive
only trust vectors, evidence summaries, timing, and declared limitations — never
frames, audio buffers, landmarks, or embeddings.

Its video decoder, audio access, landmark provider, and benchmark harness belong
in the offscreen document and dedicated workers. A single cached landmark
frontend must feed all dependent layers; packaging one copy per layer wastes the
extension budget and falsely suggests model independence. `runsClientSide` must
eventually drive an explicit placement decision, and any client model follows the
same artifact hash, browser benchmark, and compressed-model validation gate.

## The glue that is missing, and why it blocks everything

None of these are layers. None need models. All of them block real layers, and
this is the honest gap in the subsystem today:

| Missing piece | Why it blocks |
|---|---|
| **Video → `Clip` decoder** | `createClip` accepts decoded frames; nothing produces them. Every layer written so far is fed hand-built arrays. **The system cannot yet look at a real video file.** Biggest single gap. |
| **Landmark provider + cache** | The specification wants a detector run once per clip, not once per layer. `Clip.landmarkSeries` exists as a field with no provider behind it; four layers would otherwise each roll their own. |
| **Audio decode and feature access** | The entire `audiovisual` column depends on it. |
| **Benchmark harness (§10)** | Per-layer anomaly distributions, abstain rates, latency p50/p95, and the leave-one-column-out ablation that measures whether the column model buys anything. |
| **Client/server split** | `runsClientSide` is declared on every layer and nothing reads it. An attacker gets a white-box copy of anything shipped client-side. |

## Suggested build order from here

1. **Video → `Clip` decoder.** Model-free. Lets `confounder_gate` run on a real
   file, and turns fixture prep from hand-run ffmpeg into pointing at an mp4.
2. **Fixtures** — human task; see
   [`fixtures/passive-authenticity/`](../../fixtures/passive-authenticity/).
3. **Calibrate `confounder_gate`** against those numbers.
4. **`recapture`** — model-free, self-contained, catches a laundering class.
5. **`spectral_upsampling`** then **`noise_coherence`** — reuse the same FFT and
   noise-estimation machinery.

Steps 1, 4 and 5 need no models and no fixtures to *write*; the fixtures are
what make their thresholds mean anything.

## Already present elsewhere in this repo

The specification says to skip a mechanism that already exists under another
name rather than build a duplicate. These overlap:

| Specified layer | Existing equivalent | Assessment |
|---|---|---|
| `lighting_consistency` | `layers/layer-06-manipulation-analysis/layer-06a-lighting-consistency/` | **Direct duplicate.** Tests illumination, shadow, colour-temperature and reflection consistency within a frame or region. Has a runtime postprocess and a training pipeline. Do not rebuild. |
| `c2pa_manifest` | `layers/layer-03-provenance/` | **Direct duplicate.** Already covers C2PA manifests, asset bindings, signature and certificate chains, and emits manifest validity separately from signer identity. |
| `geometry_drift` | `layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/` | **Substantial overlap.** Already does Procrustes-aligned, pose-compensated landmark geometry over a temporal window. Missing only the 0.5 Hz band-split. |
| `region_inconsistency` | `layers/layer-06-manipulation-analysis/layer-06e-composite-boundary-consistency/` | **Substantial overlap.** Already contracts per-boundary noise, frequency and quantisation continuity plus blend-seam findings, across face perimeter, hairline, jawline, mouth, eye, and subject/background joins. Contract only; no detector connected. |
| `account_signals` | `layers/layer-05-source-identity/` | Overlaps on account and organisation verification and claimed handles. |
| `earliest_appearance`, `cross_account_spread` | `layers/layer-07-context-corroboration/` | Overlaps on reverse image/video search, repetition chains, and corroboration. |

Genuinely new here: `confounder_gate`, `spectral_upsampling`,
`anatomy_plausibility`, `scene_physics`, `recapture`, `region_inconsistency`,
`noise_coherence`, the whole `audiovisual` column, `identity_drift`,
`blink_statistics`, `occlusion_response`, and `perceptual_lineage`.

## Conflicts worth a decision

**`layers/layer-08-live-presence/`** implements the active challenge-response
architecture this specification declares dead — "unpredictable active
challenge-response", "sealed challenge generation". It has not been touched,
because the specification also says not to modify existing layers. Whether it
should be retired is a call for a human.

**Verdict vocabulary.** The numbered pipeline deliberately never says
"real/fake", producing per-claim assessments instead. This subsystem produces
`LIKELY_SYNTHETIC`. The two are kept separate rather than reconciled; this
module does not feed the numbered pipeline's fusion.

**Language.** The specification is written in Python. This is built in
CommonJS to match the project, whose runtime pipeline has no build step and no
dependencies, and because the specification forbids new infrastructure before
step 10. Step 1 needs no image processing, so nothing was compromised — but
`confounder_gate` onward needs real pixel work (FFT, landmarks, wavelets), and
whether that lives in renderer-side JS or a Python service is a genuine
decision due before step 3.
