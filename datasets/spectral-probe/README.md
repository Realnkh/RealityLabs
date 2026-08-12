# Spectral probe

Measures the frequency signature that upsampling and decoder architectures leave
in an image, and reports how well it separates two folders.

**This is a measurement tool, not a detector and not a layer.** It exists to
answer one question before anything is built on top of it: *does the frequency
signature separate this generator's output from real photographs, and by how
much?*

## The physics

A diffusion image is decoded from a latent by a VAE whose final stages are
transposed convolutions. A transposed convolution is zero-insertion followed by a
filter, and zero-insertion **replicates the spectrum**. The filter suppresses the
replicas but never removes them, so a decoded image keeps faint periodic peaks at
simple fractions of Nyquist that a camera has no mechanism to produce.

For stride 2, the strongest component sits at (0.5, 0.5) cycles/pixel — the
**corner** of the spectrum, at radius √2 in on-axis-Nyquist units.

## Two things validation caught

Both were found by testing against constructed cases with known answers, and
both would have made this tool report confident nonsense.

**1. `rolloff_slope` was measuring resolution, not artifacts.** Against images
downscaled-then-upsampled it scored AUC 1.000 — for nearest, bilinear *and*
transposed-convolution alike, including the bilinear case that suppresses
replicas almost entirely. It was reading the fact that upsampled images have less
high-frequency content. That will not transfer to real diffusion output: a VAE
decoder produces full-resolution detail, and a Stable Diffusion image is not a
blurry upscale. **Do not read `rolloff_slope` as evidence of generation.**

**2. The radial profile was blind to the corner.** It stopped at
`min(centre_y, centre_x)` — on-axis Nyquist — while a stride-2 checkerboard lives
at radius √2. The tool structurally could not see the artifact it was built to
find, and measured a 5% checkerboard at chance (AUC 0.58) in an uncompressed PNG.
The profile now runs to the corners, and `corner_excess` measures that band
directly.

The isolation test that exposed it is the one to keep: hold the source field
fixed, add *only* a checkerboard gain modulation, and vary nothing else. Anything
that separates those two sets is the artifact and nothing else.

## The confound

**JPEG blocking produces peaks in the same places.** An 8-pixel block period puts
energy at 0.25 of Nyquist and harmonics at 0.50, 0.75 and 1.00 — and 2x
upsampling puts its replica at exactly 0.50. They collide.

Peaks are therefore measured in two families, on the JPEG grid and off it.
`offgrid_peak` and `corner_excess` carry the decoder information; `grid_peak` is
reported beside them so the collision stays visible. `probe.py` warns when
`grid_peak` separates better than `offgrid_peak`, which means the two folders
differ in compression history rather than in origin.

## Measured operating envelope

Same source field throughout, 2% peak-to-peak checkerboard, 40 images per set,
varying only JPEG quality:

| JPEG quality | `corner_excess` AUC | FPR at 80% sensitivity |
|---:|---:|---:|
| 92 | 1.000 | 0.000 |
| 75 | 1.000 | 0.000 |
| 55 | 0.959 | 0.000 |
| 35 | 0.738 | 0.575 |

**The signature survives to roughly quality 55 and collapses by 35.** At q55 the
absolute values are already near zero for both sets and only the ordering still
separates.

That is an abstention threshold, and it is exactly the shape the passive
subsystem requires: below it, a layer built on this must return `anomaly: null`
rather than "nothing unusual". Heavily recompressed social video sits at or below
that line, which is the deployment condition that matters most.

## Use

```bash
python probe.py --authentic ./pilot/data/authentic --synthetic ./pilot/data/synthetic
```

numpy and Pillow. Reports per-feature AUC and the false-positive rate at 80%
sensitivity — AUC because it needs no threshold and 0.5 legibly means "carries
nothing"; FPR because that is the number that decides whether a layer built on
this could ever be seated against a 99.5% specificity target.

## What has NOT been shown

Everything above was measured on **simulated** checkerboards, not on real
generator output. It shows the tool measures what it claims and where it stops
working. It does **not** show that Stable Diffusion, aMUSEd or Tiny-SD leave a
detectable signature at all.

That test is one command against the existing 6C pilot, and it has not been run
here because those images are gitignored:

```bash
python probe.py --authentic ../../src/layers/layer-06-manipulation-analysis/layer-06c-synthetic-media-detection/training/pilot/data/authentic/train --synthetic ../../src/layers/layer-06-manipulation-analysis/layer-06c-synthetic-media-detection/training/pilot/data/synthetic/train
```

Run it per generator family. aMUSEd is the informative one — it is a masked-token
architecture with a different decoder, whereas Tiny-SD is distilled from SD-1.x
and shares its VAE lineage, so SD → Tiny-SD is close to an in-family test at
exactly the level where these artifacts live.

If `corner_excess` and `offgrid_peak` are at chance on real generator output,
`spectral_upsampling` is not worth building and this tool has earned its keep by
saying so cheaply.
