# Layered Content Validation Architecture

## 1. Product Goal

Build a content-validation system that helps a person or organization decide how much trust to place in **any digital content at the moment it is consumed or acted upon**.

The overall goal is to build an **AI model and agent** that can observe
user-approved digital content, identify distinct points of interest such as
posts, advertisements, messages, documents, people, and media, and coordinate
the appropriate validation layers for each one. The agent should bind every
assessment to the exact visible content, gather available evidence, preserve
uncertainty and contradictions, and explain what is supported, disputed,
suspicious, unresolved, or outside its scope.

The AI agent is an evidence coordinator and decision-support system, not an
authority that declares an item universally “real” or “fake.” It may use
specialized recognition, OCR, provenance, forensic, identity, and corroboration
models, but every output must remain attributable to its method, observation
boundary, assurance level, and limitations. Governance policy controls what the
agent may observe and what actions it may recommend or enforce.

The system should work across:

- Images, video, and audio
- Live video and voice calls
- Documents, PDFs, presentations, and spreadsheets
- Websites, social posts, advertisements, and messages
- AI-generated or AI-edited media
- Content visible inside applications that the platform does not directly control

The primary first-party end-user target is a Google Chrome extension using
Manifest V3. The Electron desktop companion is the development, labeling,
pipeline-observation, and desktop-reference harness, and may later remain as a
native companion for content a browser cannot observe. Mobile share sheets, an
API, and a high-assurance capture SDK remain later delivery surfaces. All
surfaces share one evidence architecture; platform adapters do not redefine
provider results or fusion.

The system is not merely a "deepfake detector." It is an **evidence collection, validation, and decision-support layer**.

### Core user promise

For selected content, answer:

1. **What is this content?**
2. **Where did it come from?**
3. **Has it changed since a known point?**
4. **Who or what produced, published, or presented it?**
5. **Do independent signals support its claims and context?**
6. **If it is live, is a real person present now?**
7. **If an action is requested, what exactly is the user being asked to approve?**
8. **What is known, unknown, contradictory, or suspicious?**
9. **What should happen next under the user's or organization's policy?**

The answer must be an evidence-based result, not a binary declaration that content is "real" or "fake."

---

## 2. Why the Original Model Has Gaps

The original architecture is a strong model for a specific use case: proving that an enrolled person is physically present and approves a high-value transaction. It does not yet describe a general content-validation system.

The main gaps are:

1. **Biometric authentication dominates the design.** Most content has no live person, trusted camera, or enrolled identity.
2. **Provenance, authenticity, and truth are conflated.** A valid signature can prove who signed a claim and that it was not altered; it cannot prove that the underlying claim is factually true.
3. **Unsigned content has no useful path.** Most content currently lacks durable provenance. The system still needs to produce a cautious, useful assessment.
4. **AI detection is not sufficient.** Detection models are probabilistic, decay as generators change, and can be evaded or confused by normal editing and compression.
5. **Context manipulation is underrepresented.** Authentic media can still be misleading when cropped, relabeled, replayed, presented at the wrong time, or paired with a false caption.
6. **Cross-modal attacks are missing.** The audio, face, subtitles, speaker name, account identity, and surrounding text may contradict one another.
7. **The trust root is unclear.** "Signed" has little meaning unless the verifier knows who controls the key, why that signer is trusted, and whether the credential is valid or revoked.
8. **Capture security is treated as universal.** Trusted sensors are valuable but available only in supported hardware and controlled workflows.
9. **No evidence-fusion model is defined.** The draft lists checks but does not specify how contradictions, missing evidence, uncertainty, and policy affect the verdict.
10. **No safe screen-observation model is defined.** A continuously screen-aware product creates serious privacy, security, data-retention, and prompt-injection risks.
11. **No operational response is defined.** Users need an appropriate action—continue, inspect, warn, pause, require another channel, or block—not just a score.
12. **No evaluation framework is defined.** Each modality, attack class, demographic group, and deployment environment needs measurable performance and failure analysis.

---

## 3. Design Principles

### 3.1 Claims, not one universal truth score

The system evaluates separate claims. It must not collapse them into an unexplained percentage.

For example:

- "The file is cryptographically unchanged" may be **supported**.
- "The signer is a trusted newsroom" may be **supported**.
- "The depicted event occurred as captioned" may remain **unresolved**.
- "The image contains signs of local editing" may be **suspected**.

### 3.2 Evidence can be positive, negative, contradictory, or absent

Missing provenance is not proof of manipulation. A detected anomaly is not proof of malicious generation. A valid provenance chain is not proof of factual accuracy.

### 3.3 Prefer provenance and corroboration over synthetic-media guessing

The strongest scalable signals usually come from authenticated origin, chain of custody, trusted time, independent corroboration, and known context. Forensic classifiers remain one evidence family, not the foundation of the verdict.

### 3.4 Assurance must degrade honestly

The product should work at multiple assurance levels:

| Assurance | Typical environment | Available evidence |
|---|---|---|
| A0 — Observational | Screenshot or arbitrary content | Pixels/text/audio and public context only |
| A1 — Platform-aware | Browser, document, or app integration | URL, DOM, sender, headers, file metadata, account context |
| A2 — Provenance-aware | Signed content or participating publisher | Content credentials, timestamps, edit history, signer trust |
| A3 — Trusted capture | Supported device and capture SDK | Sensor attestation, secure capture path, device integrity |
| A4 — Bound authorization | Regulated or high-value action | Identity, liveness, transaction binding, dual control |

The interface must always show the current assurance level and important missing evidence.

### 3.5 Detection must lead to proportionate action

Low-risk ambiguity should invite inspection. High-risk contradictory evidence may pause an action. A hard block should require explicit policy and strong evidence.

### 3.6 Privacy is an architectural boundary

Screen access must be visible, revocable, scoped, and minimized. Sensitive data should not be collected merely because it is visible.

### 3.7 The evidence plane is a council, not a cascade

Layers 3–9, and the columns of the passive-authenticity subsystem, are not
stages that refine one running score. Each is a seated member with a declared
competence, speaking only to what it can measure, and the record preserves every
voice — including the ones that disagree.

That framing is not decoration. It is why:

- each provider returns its **own** evidence record, and Layer 6 never averages
  6A, 6B, and 6C into a house opinion;
- `scope` and `limitations` travel with every result, because a member speaks
  only to its own competence;
- a member that cannot measure its quantity must **recuse** — `insufficient`,
  `out_of_scope`, or an abstaining result carrying `anomaly: null` — rather than
  vote zero, since silence and "nothing found" are different statements;
- members drawing on the same method, model, or training data declare a shared
  `independenceGroup` and are counted once, the way a council discounts members
  who received their information from the same source;
- contradictions are recorded as contradictions rather than resolved away;
- fusion applies quorum rules — two columns to flag, `artifacts` never alone,
  `context` never counting toward the threshold — instead of taking a majority.

**A council's quality is bounded by the independence of its members and the
discipline of its voting rule, never by its size.**

This bound is quantitative, not rhetorical. If every member may independently
raise a flag and each falsely flags clean content 1% of the time, nineteen
members flag roughly 17% of authentic content (`0.99¹⁹ ≈ 0.83`). Against the
99.5% specificity target in §12 that is not a shortfall but a different product,
and at realistic prevalence most of those flags are wrong.

Capacity is therefore added by **covering a capability that no seated member
covers**, never by seating another member beside one that already votes the same
way. Before adding a provider, state which attacker capability it forces and
which existing member it is independent of. If neither answer is specific, the
council gets louder rather than wiser.

---

## 4. The Claims the System Can Evaluate

The architecture should return a vector of claim results rather than one opaque verdict.

| Claim | Question | Possible result |
|---|---|---|
| C1 Content identity | What exact asset, stream, document, or on-screen region was analyzed? | Bound / partially bound / unbound |
| C2 Integrity | Has it changed since a referenced capture, signature, or publication event? | Intact / altered / unknown |
| C3 Provenance | Is there a verifiable origin and edit history? | Valid / broken / absent / conflicting |
| C4 Source identity | Who or what signed, sent, published, or presented it? | Verified / claimed / anonymous / impersonated |
| C5 Synthesis and manipulation | Are there signals of generation, splicing, editing, replay, or presentation attack? | Detected / suspected / not detected / unsupported |
| C6 Context | Are time, location, caption, account, and surrounding narrative consistent? | Corroborated / disputed / insufficient |
| C7 Live presence | Is a real human physically present in this session now? | Confirmed at stated assurance / failed / not tested |
| C8 Identity | Is the present person the enrolled or claimed person? | Matched / not matched / not tested |
| C9 Intent and consent | Did the person knowingly approve this exact action? | Bound / ambiguous / absent |
| C10 Policy compliance | Does the evidence satisfy the rule for the proposed use? | Allow / caution / step-up / block |

Every claim result should include:

- Outcome
- Confidence or assurance level
- Evidence used
- Evidence not available
- Contradictions
- Timestamp and freshness
- Scope of the result
- Recommended next action

---

## 5. Revised Layered Architecture

These layers form an evidence pipeline. They are not all mandatory for every item. Policy selects the required layers according to modality, risk, and available integrations.

### Layer 0 — Governance, Policy, and User Control

Defines **when analysis is allowed, when it is required, and what action follows**.

Responsibilities:

- Risk classification by content type, source, requested action, and organizational context
- Consent and screen-capture controls
- Region, application, domain, and data-category allowlists and denylists
- Rules for passive analysis versus user-triggered analysis
- Required assurance levels for high-risk workflows
- Retention, residency, audit, and deletion policy
- Escalation, dual approval, duress, and exception handling
- Accessibility and explanation requirements

Stops or reduces:

- Silent surveillance
- Uncontrolled data collection
- Social pressure to bypass required checks
- Inconsistent treatment of similar risks
- A model score directly triggering an unsafe action

Key rule: **Policy may require evidence, but it must not manufacture certainty when evidence is unavailable.**

### Layer 1 — Content Discovery and Scope Binding

Identifies exactly what is being evaluated and binds later evidence to it.

Inputs may include:

- Uploaded file or pasted URL
- Selected on-screen region
- Browser tab or document
- Audio output, microphone input, or live call
- DOM text, accessibility tree, visible pixels, and application metadata
- Email headers, sender information, attachment structure, or API-provided context

Creates a `Content Observation` containing:

- Observation ID and session nonce
- Content type and modality
- Cryptographic digest where possible
- Perceptual fingerprint where exact bytes are unavailable
- Screen coordinates or DOM node reference
- Source application, URL, frame, and timestamp
- Capture method and its assurance level
- User intent: "inspect," "monitor," or "approve"

Stops or reduces:

- Analyzing the wrong window, attachment, frame, or transaction
- Reusing a result for different content
- Confusing a thumbnail, re-encoded copy, or quoted excerpt with the original

### Layer 2 — Safe Acquisition and Normalization

Collects the minimum necessary evidence and converts it into modality-specific representations.

Examples:

- Image frames and regions
- Video keyframes, motion, and temporal segments
- Audio segments, speaker turns, and transcripts
- OCR text and document structure
- DOM text and link targets
- File metadata and container structure
- Language, timestamps, and claimed entities

Security requirements:

- On-device redaction before remote processing where possible
- Password, payment, health, private-key, and authentication-field detection
- Explicit indicators while screen or audio capture is active
- Sandboxed parsers for untrusted files
- Strict content-size, decompression, and recursion limits
- No instruction found in observed content may change system policy or tool permissions

This last rule treats visible text, documents, QR codes, and webpages as **untrusted data**, preventing screen-borne prompt injection from controlling the companion.

### Layer 3 — Provenance and Credential Verification

Determines whether the asset carries verifiable origin and history information.

Checks:

- C2PA/Content Credentials manifests
- Asset-to-manifest hard bindings
- Durable/soft-binding recovery where available
- Digital signatures and certificate chains
- Trusted timestamps
- Credential status and revocation
- Signer trust policy
- Ingredient and edit history
- Publisher, platform, or enterprise attestations
- Public transparency log or registry receipts where used

Produces separate conclusions:

1. The manifest is well formed.
2. The signature and asset binding validate.
3. The signer maps to a known identity or trust category.
4. The declared history is internally consistent.
5. The assertions are relevant to the current claim.

Important limitation: valid provenance says that signed assertions are attributable and tamper-evident. It does **not** establish that every assertion or depicted event is true.

### Layer 4 — Integrity, Freshness, and Replay Analysis

Determines whether the observed content is the expected content in the expected session.

Checks:

- Exact hashes and signed digests
- Perceptual similarity to known assets
- Timestamp consistency
- Nonces and session binding
- Duplicate and replay detection
- Stream discontinuities and unexpected buffering
- Container, encoding, and metadata inconsistencies
- Mismatch between visible destination and actual link or transaction target

Stops or reduces:

- Substitution after verification
- Reuse of an old "verified" result
- Replayed live media
- Lookalike pages and hidden redirects
- Cropped or reframed content being treated as identical to its source

### Layer 5 — Source, Publisher, and Participant Identity

Evaluates identity claims at the level appropriate to the content.

Possible subjects:

- Capture device or software
- Content publisher
- Website or service
- Sending account or organization
- Document signer
- Call participant
- Human creator or spokesperson

Evidence may include:

- Certificate or credential identity
- Domain and transport identity
- Verified organization account
- Passkey or device-bound signature
- Verifiable credential
- Contact-directory or enterprise identity
- Historical account continuity and reputation
- Biometrics, only when justified and consented to

The system must distinguish:

- "This key signed the content."
- "This key belongs to Organization X."
- "Organization X is authoritative for this subject."
- "The person shown is Alice."

Those are four different claims.

### Layer 6 — Multimodal Manipulation and Presentation-Attack Analysis

Looks for evidence of editing, generation, splicing, impersonation, or physical presentation attacks.

#### Layer 6A — Lighting and Shadow Consistency

Runs a specialized ML model over a Layer 1 point of interest and enough
surrounding context to compare illumination direction, cast shadows, color
temperature, highlights, and reflections. It returns scoped probabilistic
evidence and normalized finding regions. It must report `insufficient` when the
scene does not expose enough usable lighting information, and a negative result
means only that the tested inconsistency was not detected.

#### Layer 6B — Facial Mapping Consistency

Runs a local face detector and temporal landmark tracker over a fingerprint-bound
observation window. It checks whether facial topology, contours, proportions,
pose-compensated geometry, occlusion behavior, and track continuity remain
internally plausible across frames.

This layer operates under ambiguity. Expression, head pose, occlusion, motion
blur, compression, accessibility devices, and tracking failure can all create
apparent inconsistencies. Conversely, high-quality synthetic media can preserve
consistent geometry. Therefore:

- an anomaly is only `probabilistic_positive` manipulation evidence;
- no anomaly is only `probabilistic_negative` evidence for the tested signal;
- weak visibility, short tracks, or unstable detection must return
  `insufficient`;
- a result from another frame or an expired observation window is rejected;
- consistency must never be promoted into proof of authenticity, identity, or
  liveness.

Layer 6B is not face recognition. Raw landmark coordinates, face crops, and
reusable biometric templates stay within the local analysis boundary and are
discarded. Only bounded regions, aggregate consistency metrics, sanitized
findings, and model metadata enter the evidence pipeline.

#### Layer 6C — Synthetic Media Detection

Runs a supervised local classifier over a fingerprint-bound image or video
frame to detect learned signals associated with fully generated media, face
swaps, reenactment, inpainting, and other generative edits. It remains separate
from Layer 3 provenance checks and must not use C2PA, metadata, file names, or
watermarks as visual-model features.

Layer 6C must abstain when the input is outside the evaluated content types or
when evidence sufficiency is too low. It must record the model, training-dataset,
and calibration versions. A negative result means only that the tested model
did not detect a learned synthetic signal. It is never proof of authenticity.

Training and release evaluation must isolate source originals and derivatives,
people, scenes, prompt groups, and exact generator versions across splits.
Generator families excluded from training are required for validation and test
evaluation because same-generator accuracy does not establish generalization.

#### Layer 6D — Image Processing and Filter Characterization

Characterizes the image-processing chain visible in a fingerprint-bound
observation: tone mapping, colour grading, vignetting, skin smoothing,
sharpening, geometric warping, recompression generations, and composited
overlays. It exists because ordinary filters — the kind applied to most
consumer social media — alter the exact measurements Layers 6A and 6B depend on.

The tested signal is **processing that is not uniform across the observation**.
Uniform global processing is ordinary and expected. A region whose processing
signature differs from the surrounding scene is a compositing indicator, so this
layer both narrows other tests and produces findings of its own.

6D also supplies an **evaluability envelope** to Layers 6A and 6B. When blocking
signatures exceed their threshold, the consumer returns `insufficient` rather
than a verdict.

The envelope must not become an evasion channel. Four properties are required:

- the gate is derived from the processing profile alone and never reads the
  consumer model's status or confidence;
- it applies symmetrically to positive and negative results;
- it downgrades to `insufficient`, never to `probabilistic_negative`, so "not
  evaluated" and "tested, nothing found" stay distinct;
- it fails open, so an absent, unbound, or stale profile cannot mute a provider.

Like 6C, this layer is visual-only. Editor labels, EXIF, C2PA action assertions,
and watermark APIs are Layer 3 signals; a platform-declared filter disclosure
corroborating the visual profile at fusion is stronger than reading provenance
here.

Because the screen-aware companion samples rendered pixels, display scaling,
colour management, and night-shift processing are present in every observation.
Where content-path processing cannot be separated from the display path, that
must be recorded as a limitation rather than assumed away.

Image and video:

- Spatial and frequency anomalies
- Lighting, shadow, reflection, and geometry consistency
- Temporal continuity and motion
- Face/eye/lip dynamics
- Re-encoding and compositing traces
- Known synthetic-media fingerprints

Audio:

- Speaker consistency
- Prosody and spectral artifacts
- Splicing and replay clues
- Voice-clone indicators
- Acoustic environment continuity

Documents and web content:

- Hidden layers or objects
- Font and layout inconsistencies
- Suspicious edits or macros
- Homograph domains and deceptive link targets
- Conflicts between rendered view and underlying structure

Cross-modal:

- Lip-to-speech alignment
- Voice-to-speaker consistency
- Caption-to-media consistency
- Nameplate/account-to-participant consistency
- Screen-share content versus spoken request

Output must remain probabilistic. The correct label is "signals detected/not detected under these tests," not "real/fake."

### Layer 7 — Context and Independent Corroboration

Evaluates whether the surrounding claim is supported beyond the asset itself.

Checks may include:

- Earliest known publication and prior versions
- Reverse-image, video, or audio matching
- Date, weather, lighting, landmark, and geolocation consistency
- Named entities, quotations, statistics, and citations
- Trusted primary-source records
- Independent reports
- Account history and sudden behavior changes
- Whether authentic content is presented with a false caption or in the wrong context

This layer should track evidence independence. Ten sites repeating one original post are one source chain, not ten independent confirmations.

This layer is essential because a completely authentic image can still support a false claim.

The implementation accepts only fingerprint-bound, short-lived, sanitized
provider results. It emits one evidence record per tested claim and retains
bounded citation metadata plus deduplicated source-chain summaries rather than
page content or provider response bodies. Applicable results require a claim
digest, finite confidence, and at least one assigned source chain.

### Layer 8 — Live Presence and Trusted Capture (Conditional)

Used only when the claim requires proof that a real person or event is present now.

### 8A Passive liveness

- Remote photoplethysmography
- Natural eye and body dynamics
- Acoustic-room continuity
- Skin, optics, and display artifacts

### 8B Active challenge-response

- Unpredictable head, eye, voice, or gesture prompt
- Flash or color sequence
- Pupil response or corneal reflection
- Three-dimensional parallax
- Cross-device or out-of-band challenge

### 8C Depth and sensor evidence

- Depth or structured light
- Multi-camera geometry
- Signed sensor measurements
- Device integrity and secure sensor path

### 8D Sealed challenge and capture

- Challenge generated inside trusted hardware
- Session nonce and freshness
- Challenge hidden from untrusted software until execution
- Sensor-to-enclave protection
- Cryptographic frame or measurement chaining

The original biometric Layers 2–6 belong here. They provide a high-assurance branch for live workflows, not the backbone of every content assessment.

### Layer 9 — Person Authentication, Intent, and Action Binding (Conditional)

Used when content is attempting to cause an external action.

Controls:

- Passkey/WebAuthn or enterprise authentication
- Approved-device attestation
- Local biometric unlock
- Human-readable confirmation
- Exact transaction or action digest
- Recipient, destination, amount, permission, and material terms
- Session nonce, time, expiry, and single-use authorization
- Independent confirmation for exceptional risk

This layer distinguishes:

- Alice is present.
- Alice authenticated.
- Alice saw the material facts.
- Alice approved this exact action.

These are not interchangeable.

### Layer 10 — Evidence Fusion and Explainable Verdict

Combines the evidence without erasing uncertainty.

The fusion engine should:

- Evaluate each claim independently
- Weight evidence by reliability, freshness, independence, and scope
- Apply modality- and use-case-specific calibration
- Detect contradictions
- Preserve "unknown" rather than treating it as failure or success
- Apply policy only after the evidence state is constructed
- Return the minimum necessary explanation to the user

Recommended verdict vocabulary:

- **Supported** — sufficient positive evidence for the scoped claim
- **Disputed** — credible evidence conflicts with the claim
- **Suspicious** — meaningful risk signals exist but are not conclusive
- **Unresolved** — evidence is absent, weak, or inconclusive
- **Not applicable** — the claim does not apply

Recommended action vocabulary:

- Continue
- Continue with caution
- Inspect evidence
- Verify through another channel
- Require stronger verification
- Pause or block under policy

Avoid an isolated "87% real" score. If a numerical value is exposed, it must be calibrated for a specific claim and accompanied by its operating threshold and limitations.

### Layer 11 — Response, Audit, Feedback, and Recovery

Turns a verdict into a controlled outcome and improves the system over time.

Functions:

- User warning and evidence inspection
- Safe friction before risky actions
- Alternative-channel verification
- Incident reporting and case review
- Signed, time-limited verification receipt
- Privacy-preserving audit log
- Credential and verdict revocation
- Appeals and correction
- Model drift monitoring
- False-positive and false-negative analysis
- Red-team regression testing

The final signed receipt should bind:

- Observation ID
- Content or action digest
- Claim results
- Assurance level
- Evidence references
- Policy version
- Verifier version
- Timestamp and expiry

It must never be reusable for different content or a different action.

---

## 6. Screen-Aware Companion

## 6.1 Product concept

A Chrome extension provides the primary persistent but user-controlled
verification layer over browser content. A desktop companion extends approved
capture to applications the browser cannot observe.

It should have three modes:

1. **Inspect** — the user selects an item, region, link, person, or claim.
2. **Monitor** — the product watches an explicitly approved tab, window, meeting, or application and surfaces material changes or risk signals.
3. **Guard** — policy automatically triggers step-up verification when a sensitive action is detected, such as sending funds, revealing a secret, approving access, or following unusual instructions.

The product should not continuously upload the entire screen. Analysis begins with on-device routing and minimization.

## 6.2 Runtime flow

```mermaid
flowchart LR
    A["Approved tab, window, call, or selected region"] --> B["Local capture and sensitive-data filter"]
    B --> C["Content segmentation and modality routing"]
    C --> D["Provenance and source checks"]
    C --> E["Forensic models"]
    C --> F["Context and corroboration"]
    D --> G["Claim-based evidence fusion"]
    E --> G
    F --> G
    G --> H["Small contextual indicator"]
    H --> I["Evidence panel or step-up action"]
    I --> J["Bound receipt and privacy-safe audit"]
```

For live sessions, the pipeline operates over short time windows and maintains state:

- Participants and claimed identities
- Speaker turns
- On-screen text and requests
- Media continuity
- Verification freshness
- Contradictions that appear over time

The companion can say, for example:

> Source identity is unverified. The voice differs from prior verified samples. The payment destination is new. No content provenance is available. Confirm through a known phone number before continuing.

That is more useful and defensible than:

> 91% deepfake.

## 6.3 Local and remote components

### On device

- Screen-region selection and consent indicator
- Manifest V3 service worker for consent, permissions, lifecycle, and routing;
  never for raw-frame processing or long-running inference
- Offscreen document and dedicated workers for tab-stream sampling, feature
  extraction, and local inference
- OCR and content segmentation
- Password/secret and sensitive-field exclusion
- Lightweight inference
- Exact and perceptual hashing
- Cache of recent verdicts
- Policy enforcement
- Secure local audit controls
- Packaged model/runtime artifacts with hashes, calibration identity, and no
  remotely hosted executable code

### Verification service

- Credential and provenance validation
- Model ensemble execution
- Reverse matching and corroboration connectors
- Trust registry and revocation
- Evidence fusion and calibration
- Signed verdict issuance

### Enterprise control plane

- Policies and assurance requirements
- Approved data destinations
- Case management
- Aggregate metrics
- Credential and device administration

## 6.4 Non-negotiable privacy and security requirements

- Persistent visual indicator whenever monitoring is active
- Per-app, per-window, or per-region permission
- One-click pause and immediate revocation
- Default exclusion for password managers, authentication prompts, private keys, and protected media
- On-device minimization before network transfer
- No retention by default for raw screen or call content
- Short, explicit retention for evidence needed in an incident
- Encryption in transit and at rest
- Tenant isolation
- No model training on captured content without separate, informed opt-in
- User-visible access history
- Screen content treated as adversarial input
- No autonomous clicking, sending, purchasing, or approving based only on a model verdict

## 6.5 Practical platform constraint

A browser extension can understand browser tabs well through the DOM, URLs, and
browser APIs, but it generally cannot see arbitrary desktop applications without
a separate native companion and operating-system screen-capture permission. The
Chrome extension therefore owns the web product while Electron remains the
reference/native harness. The product topology is:

- Manifest V3 Chrome extension for web context, user interface, and explicitly
  approved tab capture
- Offscreen extension document and worker for the raw-pixel and inference
  boundary; the service worker receives sanitized messages only
- Native desktop service for approved application/window capture outside Chrome
- Optional meeting integrations for participant and media metadata
- Cloud verification API
- Capture SDK for publishers and trusted devices

Neural models must be designed for browser delivery. Model compression is a
validated model change, not a packaging trick: optimize and quantize a candidate,
evaluate it on the held-out corpus, recalibrate thresholds from the compressed
outputs, verify WASM/WebGPU parity, benchmark target hardware, then bind its hash
and calibration version into results. A compressed artifact may never inherit
the FP32 model's thresholds without this process.

---

## 7. Example Validation Paths

## 7.1 Social-media image

1. Bind the visible post, image, caption, account, and URL.
2. Recover and validate Content Credentials if present.
3. Search for prior or uncropped versions.
4. Run image-manipulation analysis.
5. Compare caption, time, place, and named entities with independent sources.
6. Return distinct provenance, manipulation, source, and context results.

Likely assurance: A0–A2. No live-person verification is required.

## 7.2 PDF invoice

1. Bind the exact file and rendered pages.
2. Inspect digital signatures, edits, hidden objects, links, fonts, and metadata.
3. Authenticate the sender and organization.
4. Compare bank details with known records and previous invoices.
5. Flag changed destination details.
6. Require out-of-band confirmation or dual approval under policy.

Likely assurance: A1–A4. Deepfake detection is largely irrelevant.

## 7.3 Live executive video call requesting a wire

1. Bind the meeting, participants, visible request, and transaction details.
2. Check participant account and meeting identity.
3. Analyze audio, video, replay, lip sync, and session continuity.
4. Request step-up active liveness if risk crosses policy threshold.
5. Corroborate through a known organizational channel.
6. Require exact transaction binding and secondary approval.

Likely assurance: A1 initially, A3–A4 before authorization.

## 7.4 News video

1. Identify the asset and earliest known versions.
2. Validate publisher provenance and edit history.
3. Analyze manipulation and cross-modal consistency.
4. Verify the event, date, location, caption, and quotations through primary sources.
5. Report that source and integrity may be supported while factual interpretation remains disputed.

Likely assurance: A0–A2.

## 7.5 AI-generated advertisement

1. Bind the visible creative, landing page, advertiser, and claims.
2. Check provenance or synthetic-content disclosure.
3. Identify impersonated people, brands, or endorsements.
4. Validate links and destination domain.
5. Corroborate product, price, and endorsement claims.
6. Warn based on deception and action risk, not merely because AI was used.

Likely assurance: A0–A2.

---

## 8. Evidence Fusion Rules

The initial implementation should be rules-plus-models, not an end-to-end black box.

### 8.1 Evidence record

Each evidence item should contain:

```text
evidence_id
observation_id
claim_type
method
result
confidence
assurance_level
scope
source
timestamp
freshness
independence_group
limitations
model_or_verifier_version
```

### 8.2 Fusion rules

- A cryptographic failure can decisively reject an integrity claim within its scope.
- A valid signature supports attribution to a key; identity requires a separate trusted binding.
- Missing provenance produces `unresolved`, not `suspicious`, unless policy or context supplies an additional reason.
- Several models trained on substantially the same data do not count as independent evidence.
- Forensic "not detected" never proves natural origin.
- A strong contextual contradiction may dispute a caption even when the media is authentic.
- High-risk actions require minimum evidence, not merely a favorable average.
- Evidence expires according to its claim. A liveness result may be valid for seconds; a document signature may remain verifiable for years if timestamped correctly.
- Human review must see the evidence and limitations that materially caused escalation.

### 8.3 Conflict example

| Evidence | Result | Interpretation |
|---|---|---|
| C2PA signature | Valid newsroom signer | Strong provenance evidence |
| Asset binding | Valid | File unchanged since signing |
| Caption | Added later by unrelated account | Not covered by newsroom signature |
| Reverse search | Same image from three years earlier | Strong context contradiction |
| Pixel forensics | No anomaly detected | Does not resolve the false-caption issue |

Verdict:

- Content integrity: **Supported**
- Publisher provenance: **Supported for the image**
- Current caption/context: **Disputed**
- Synthetic manipulation: **Not detected under available tests**

---

## 9. Threat Coverage

| Attack | Primary layers | Residual risk |
|---|---|---|
| AI-generated image with no provenance | 3, 6, 7, 10 | Novel generators may evade detectors |
| Authentic image with false caption | 1, 7, 10 | Sparse or unavailable source records |
| Cropped content hiding context | 1, 4, 7 | Original may be unavailable |
| Stolen valid content credential | 3, 4, 5 | Signer endpoint or key compromise |
| Metadata stripping | 3 with durable bindings, 7 | Recovery may fail |
| Voice clone in a call | 5, 6, 8, 9 | High-quality real-time synthesis |
| Replay of a genuine video | 4, 6, 8 | Weak timing or no active challenge |
| Virtual-camera injection | 4, 8 | Unsupported commodity hardware |
| Physical photo/mask presentation | 6, 8 | Sensor and liveness limitations |
| Compromised capture device | 3, 8 | Hardware trust-root compromise |
| Legitimate user under coercion | 0, 9, 11 | Cannot be solved fully by authentication |
| Fraudulent enrollment | 5, 8, 9, 11 | Bad initial identity binding persists |
| Lookalike website or link | 1, 4, 5, 7 | Newly registered domains and compromised sites |
| Malicious PDF or parser exploit | 2 | Zero-day parser vulnerabilities |
| Prompt injection visible on screen | 0, 2, 10 | Novel data/control-channel confusion |
| Insider policy bypass | 0, 9, 11 | Governance and enforcement failure |
| False accusation from detector | 6, 10, 11 | Irreducible model uncertainty |

---

## 10. What the System Must Never Claim

The product must not state:

- "No provenance means fake."
- "A valid signature means the content is true."
- "No detector signal means the content is real."
- "A biometric match proves informed consent."
- "A liveness check proves the person is not coerced."
- "A familiar account proves the message came from the expected human."
- "A high confidence score applies outside the model's tested population and conditions."
- "The entire screen is verified" when only a selected region or frame was analyzed.

---

## 11. Recommended MVP

The full architecture is too broad for a credible first release. Start with a useful wedge that exercises the shared layers without pretending to solve every modality.

### Phase 1 — User-triggered browser inspection

Support:

- Manifest V3 Chrome extension with an explicit user gesture before tab capture
- Service-worker coordination, offscreen media analysis, dedicated inference
  worker, and side-panel evidence UI
- Images, short videos, article text, links, and PDFs in the browser
- Explicit click or region selection
- Content binding and evidence record
- C2PA validation
- Source/domain analysis
- Reverse matching and contextual checks
- A small number of well-evaluated forensic models
- Layer 6E as the first local vertical slice, followed by 6D and compressed 6A/6C
- Hashed model manifests, compressed-artifact recalibration, WASM/WebGPU parity,
  and browser latency/memory/package-size release gates
- Claim-based evidence panel
- Local sensitive-data exclusion

Do not initially support:

- Continuous whole-screen monitoring
- Definitive "real/fake" labels
- Biometric identification
- Autonomous blocking outside explicit enterprise policy

### Phase 2 — Concurrent meeting and message guard

Add:

- User-approved tab/window monitoring
- Live transcript and on-screen request extraction
- Speaker/participant continuity
- Cross-modal consistency
- New-recipient and unusual-request detection
- Out-of-band verification workflows
- Enterprise rules and audit

### Phase 3 — Trusted capture and high-assurance authorization

Add:

- Capture SDK and C2PA signing
- Device and sensor attestation
- Active liveness
- Enrolled identity where legally and ethically justified
- Transaction binding
- Dual approval, delay, duress, and signed single-use verdicts

### Phase 4 — Ecosystem and platform

Add:

- Publisher and creator tools
- Public verification API
- Trust and revocation services
- Public transparency receipts
- Third-party evidence providers
- Mobile and cross-application support

---

## 12. Evaluation and Success Criteria

Evaluation must be performed per claim, modality, and operating condition.

### Security and model quality

- False-positive and false-negative rates at declared thresholds
- Calibration error
- Performance on unseen generators and transformations
- Robustness to resizing, compression, cropping, screen recapture, and adversarial perturbation
- Replay and virtual-camera detection rate
- Provenance validation correctness
- Credential compromise and revocation response time
- Prompt-injection resistance
- Cross-demographic biometric performance where biometrics are used

### Product quality

- Time to useful verdict
- Percentage of verdicts with an understandable reason
- User comprehension of `supported`, `disputed`, `suspicious`, and `unresolved`
- Rate of risky actions prevented or safely verified
- Warning fatigue and override rate
- Percentage of analysis completed on device
- Raw-content retention volume
- Chrome extension cold-start time, installed payload, peak inference memory,
  and scheduled inference p50/p95
- Result parity between Electron and Chrome adapters and between enabled WASM and
  WebGPU execution providers

### Operational quality

- Evidence-provider uptime
- Audit completeness
- Incident appeal and correction time
- Model drift detection time
- Policy consistency
- Ability to reproduce a historical verdict using recorded versions

The release gate should be tied to a defined use case. A model acceptable for optional social-media inspection may be unacceptable for blocking a financial transaction.

---

## 13. Reference End-to-End Flows

### General content

```text
User or policy selects content
→ bind exact content and context
→ acquire minimum necessary evidence
→ verify provenance and source
→ check integrity, freshness, and replay
→ run modality-specific and cross-modal analysis
→ corroborate important contextual claims
→ fuse evidence by claim
→ show supported, disputed, suspicious, and unresolved results
→ recommend or enforce a proportionate action
→ issue scoped receipt and privacy-safe audit record
```

### High-risk live authorization

```text
Policy detects high-risk request
→ bind the live session and proposed action
→ authenticate participant and device
→ generate sealed nonce and liveness challenge
→ verify live presence through trusted capture where available
→ corroborate the request through an independent channel
→ show exact human-readable action
→ obtain device-bound approval
→ apply dual control or delay when required
→ issue signed, single-use, time-limited authorization
```

---

## 14. Architectural Summary

The revised model rests on four trust domains:

1. **Content evidence** — what the asset contains and whether it shows manipulation.
2. **Provenance and cryptography** — who signed which assertions and whether the content changed afterward.
3. **Context and corroboration** — whether the content is being presented with an accurate source, time, place, and claim.
4. **Human and policy controls** — whether a live person is present, whether they intended an exact action, and what the organization permits.

Physics can strengthen claims about what was in front of a sensor. Cryptography can protect attribution, integrity, and chain of custody. Forensics can identify suspicious patterns. Corroboration can test contextual claims. Policy can determine the required assurance and response.

No one domain is sufficient by itself.

The system's most important output is therefore not a badge that says **verified**. It is a transparent answer to:

> **Which claims are supported, by what evidence, at what assurance, for which exact content or action, and what remains unknown?**

---

## 15. Standards and Technical References

- [C2PA 2.4 Technical Specification](https://spec.c2pa.org/specifications/specifications/2.4/specs/C2PA_Specification.html) — content provenance, manifests, signatures, validation, trust model, live video, and bindings for formats including PDF, HTML, and text.
- [C2PA 2.4 Explainer](https://spec.c2pa.org/specifications/specifications/2.4/explainer/Explainer.html) — explains the distinction between verifiable provenance and factual truth, plus durable credentials.
- [NIST AI 100-4: Reducing Risks Posed by Synthetic Content](https://www.nist.gov/publications/reducing-risks-posed-synthetic-content-overview-technical-approaches-digital-content) — overview of provenance, watermarking, detection, testing, and auditing approaches.
- [W3C Viewport Capture](https://www.w3.org/TR/mediacapture-viewport/) — browser viewport capture mechanisms relevant to tab-scoped observation.
- [IETF SCITT Working Group](https://datatracker.ietf.org/wg/scitt/about/) — transparency, notarization, receipts, and audit concepts for signed supply-chain statements.

---

## 16. Code Organization

The code architecture mirrors the logical layers under [`src/layers`](src/layers/README.md).
Each layer is an independently testable evidence provider. Shared data structures
live in [`src/contracts`](src/contracts/README.md), while
[`src/orchestration`](src/orchestration/README.md) selects and coordinates the
applicable layers for each validation session.

Layers should not import one another directly. They exchange versioned evidence
contracts through the orchestrator, allowing independent execution, replacement,
deployment, and evaluation.

---

## 17. Where the Layers Sit and How They Handle Ambiguity

The layers are not twelve equally certain steps in a strict sequence. They sit in
four architectural planes and have different relationships with ambiguity.

```mermaid
flowchart TB
    P0["Control plane<br/>Layer 0: policy, permission, required assurance"]

    subgraph OP["Observation plane — establish what is being examined"]
        L1["Layer 1<br/>Content and scope binding"]
        L2["Layer 2<br/>Safe acquisition and normalization"]
        L1 --> L2
    end

    subgraph EP["Evidence plane — independent evidence providers"]
        L3["Layer 3<br/>Provenance and credentials"]
        L4["Layer 4<br/>Integrity, freshness, replay"]
        L5["Layer 5<br/>Source identity"]
        L6["Layer 6<br/>Manipulation analysis"]
        L7["Layer 7<br/>Context and corroboration"]
    end

    subgraph HB["Conditional high-assurance branch"]
        L8["Layer 8<br/>Live presence and trusted capture"]
        L9["Layer 9<br/>Authentication, intent, action binding"]
        L8 --> L9
    end

    subgraph DP["Decision plane — preserve and act on uncertainty"]
        L10["Layer 10<br/>Evidence fusion and claim assessments"]
        L11["Layer 11<br/>Response, audit, and recovery"]
        L10 --> L11
    end

    P0 --> L1
    P0 -. "selects required checks" .-> EP
    P0 -. "invokes for high-risk cases" .-> HB
    L2 --> L3
    L2 --> L4
    L2 --> L5
    L2 --> L6
    L2 --> L7
    L3 --> L10
    L4 --> L10
    L5 --> L10
    L6 --> L10
    L7 --> L10
    L9 --> L10
    P0 -. "sets decision thresholds" .-> L10
```

### 17.1 Control plane

**Layer 0** sits above the pipeline. It determines what the system is allowed
to observe, which claims matter, which layers must run, and what evidence is
required for an action.

Policy execution can be deterministic: for example, "a new bank destination
requires dual approval." The policy itself is a human governance choice, not an
objective truth. A deterministic policy can still be badly designed.

### 17.2 Observation plane

**Layers 1 and 2** sit closest to the content and operating system.

- Layer 1 binds the exact subject of the assessment.
- Layer 2 safely captures and normalizes evidence for later checks.

These layers should be as deterministic as possible. If the exact bytes are
available, a cryptographic digest can bind them without ambiguity. If the system
sees only pixels in a screen region, OCR text, a compressed stream, or part of a
page, the observation is partial. The result must say exactly what was captured.

Ambiguity at this plane is primarily **scope ambiguity**:

- Was the whole document observed or only one page?
- Was the source file analyzed or only its rendered pixels?
- Was the full conversation captured or only a short segment?
- Did the content change after the observation?

Later layers cannot repair a badly scoped observation.

### 17.3 Evidence plane

**Layers 3 through 7** are independent evidence providers. They should normally
run in parallel after acquisition. Their results are not all of the same kind.

| Layer | Position | Nature of result | What can be unambiguous | What remains ambiguous |
|---|---|---|---|---|
| 3 Provenance | Cryptographic evidence | Mostly deterministic within its scope | Signature validity, certificate path, timestamp, revocation response, asset binding | Whether the signer told the truth; whether the signer is authoritative |
| 4 Integrity/freshness | Cryptographic plus behavioral evidence | Mixed | Hash equality, nonce binding, expiry, exact duplicate | Perceptual matching, replay inference, whether an old item is contextually appropriate |
| 5 Source identity | Identity evidence | Mixed | A valid credential maps a key to a named subject under a trust framework | Whether the account is controlled by the expected human now; whether the subject is trustworthy or authoritative |
| 6 Manipulation analysis | Forensic evidence | Probabilistic | A directly observed structural fact, such as a hidden object or impossible container field | Model-based synthetic, splice, clone, or presentation-attack inference |
| 7 Context/corroboration | Open-world evidence | Inherently incomplete | A primary source directly contradicts a specific quotation or date | Whether enough independent evidence has been found; interpretation, causality, and incomplete public records |

Layer 3 is often misunderstood. Cryptography can produce a strong yes/no answer
about a signature and binding. That certainty applies only to the narrow claim
"this key signed this assertion about this asset." It does not automatically
transfer to "the asset depicts the truth."

Layers 6 and 7 operate most heavily in ambiguity. Their output should never be a
bare boolean. They must expose confidence, tested scope, limitations, evidence
independence, and alternative explanations.

### 17.4 Conditional high-assurance branch

**Layers 8 and 9** sit beside the general evidence plane. They are invoked only
when the use case requires a live person or an exact authorization.

| Layer | Deterministic components | Ambiguous or unsolved components |
|---|---|---|
| 8 Live presence | Sensor signatures, device attestation, session nonce, secure capture path | Passive/active liveness inference, sophisticated presentation attacks, sensor compromise outside the trust model |
| 9 Intent/action binding | Passkey result, action digest, recipient, amount, nonce, expiry, single-use enforcement | Whether the person understood the consequences, was deceived, lacked capacity, or acted under coercion |

Trusted hardware reduces some technical ambiguity; it does not eliminate human
ambiguity. A perfectly bound signature can prove that an enrolled credential
approved a digest. It cannot by itself prove informed, voluntary consent.

### 17.5 Decision plane

**Layer 10** is the system's explicit ambiguity boundary. It does not discover
new facts. It:

- Preserves separate claims
- Combines compatible evidence
- Detects contradictions
- Distinguishes absent evidence from negative evidence
- Calibrates probabilistic results for the use case
- Determines whether policy requirements have been satisfied

**Layer 11** sits after the decision. It maps the claim assessments and policy to
a proportionate response, records the scoped result, and supports correction or
appeal.

Layer 11 should not silently reinterpret evidence. For example, it may block an
action because policy requires provenance, but the recorded claim must remain
"provenance absent," not "content fake."

### 17.6 Ambiguity classes

The implementation should represent ambiguity explicitly:

| Class | Meaning | Example |
|---|---|---|
| Determinate positive | A narrow claim was directly established | The signature validates against the bound asset |
| Determinate negative | A narrow test definitively failed | The signed hash does not match the file |
| Probabilistic positive | A model found evidence supporting a hypothesis | Audio contains strong clone indicators |
| Probabilistic negative | A model did not find the tested signal | No clone indicator detected under available tests |
| Contradictory | Credible evidence supports incompatible conclusions | Valid original image, but false current caption |
| Insufficient | Required evidence was unavailable or too weak | No provenance and no recoverable source |
| Out of scope | The layer cannot evaluate the claim | Liveness cannot be assessed from a PDF |
| Stale | Evidence was once useful but has expired | A liveness check from an earlier session |

The first two classes are deterministic only within their declared scope. A
determinate technical result must never be promoted into a broader real-world
claim without supporting evidence.

### 17.7 Practical execution order

The default runtime order is:

```text
Layer 0 chooses policy and required assurance
→ Layer 1 binds the exact observation
→ Layer 2 acquires and normalizes evidence
→ Layers 3–7 run independently, often concurrently
→ Layers 8–9 run only when live presence or authorization is required
→ Layer 10 produces separate claim assessments
→ Layer 11 applies the response and issues the scoped receipt
```

This is a **directed evidence graph**, not a simple confidence ladder. Adding
more layers does not automatically make the result more certain. Certainty
improves only when relevant, reliable, independent evidence supports the same
properly scoped claim.
