# Layer 5: Source, Publisher, and Participant Identity

Evaluates who or what created, signed, sent, published, or presented content.

Possible evidence:

- Credential or certificate identity
- Domain and transport identity
- Account and organization verification
- Passkeys and device-bound signatures
- Enterprise directories and historical continuity
- Consented biometrics when justified

Keep these claims separate:

1. A key signed the content.
2. The key belongs to a named entity.
3. The entity is authoritative for the subject.
4. A depicted human matches an enrolled identity.

## Current implementation

The layer parses the capture-source label (the window or screen title supplied
by the operating system) entirely locally in `source-label.js`:

- **Capture scope** — `entire_screen` captures claim no single source;
  `single_window` captures are parsed further.
- **Claimed browser** — a known browser suffix (Chrome, Edge, Firefox, and
  others) is recognized and removed from the title.
- **Claimed platform** — a small registry of well-known platforms (X, YouTube,
  Slack, and others) is matched against exact title segments.
- **Claimed handles** — `@handle` tokens found in the title.
- Zero-width characters are stripped before parsing and their presence is
  recorded; notification counters such as `(2)` are removed.

Every parsed value is a **claim about presentation, not verified identity**.
The primary evidence record therefore always stays `insufficient`: a window
title is set by the displaying application and can say anything.

### Confusable-brand lookalike heuristic

A deliberately strict check flags title tokens that visually imitate a known
brand using Cyrillic or Greek confusable characters (for example `PayPаl` with
a Cyrillic `а`). A match emits a second, separate evidence record with
`evidenceClass: probabilistic_positive`, which Layer 10 fuses into a
`suspicious` source-identity assessment.

Exact brand spellings are never flagged. Both records share the
`capture_source_label` independence group because they derive from the same
underlying signal.

### Not yet implemented

- URL, domain, or certificate identity (requires a browser adapter)
- Account or organization verification
- Credential, passkey, or directory evidence
- Any promotion of a claimed source to a verified source
