# Layer 3: Provenance and Credential Verification

Validates attributable, tamper-evident origin and edit-history assertions.

Checks:

- C2PA manifests and asset bindings
- Signatures and certificate chains
- Timestamps, credential status, and revocation
- Trust-list policy
- Ingredients, edit actions, and recovered durable credentials
- Public transparency receipts where applicable

Outputs separate evidence for manifest validity, signature validity, signer
identity, asset binding, and declared history. Valid provenance is not proof of
factual truth.
