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

**Next:** populate fixtures (human task), calibrate the gate against them,
then `c2pa_manifest` is already covered by Layer 3 — so `recapture` (step 5)
is the next real layer to build.

## Already present elsewhere in this repo

The specification says to skip a mechanism that already exists under another
name rather than build a duplicate. These overlap:

| Specified layer | Existing equivalent | Assessment |
|---|---|---|
| `lighting_consistency` | `layers/layer-06-manipulation-analysis/layer-06a-lighting-consistency/` | **Direct duplicate.** Tests illumination, shadow, colour-temperature and reflection consistency within a frame or region. Has a runtime postprocess and a training pipeline. Do not rebuild. |
| `c2pa_manifest` | `layers/layer-03-provenance/` | **Direct duplicate.** Already covers C2PA manifests, asset bindings, signature and certificate chains, and emits manifest validity separately from signer identity. |
| `geometry_drift` | `layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/` | **Substantial overlap.** Already does Procrustes-aligned, pose-compensated landmark geometry over a temporal window. Missing only the 0.5 Hz band-split. |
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
