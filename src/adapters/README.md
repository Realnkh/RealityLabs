# Adapters

Adapters isolate the core from platforms and external services.

Expected adapters:

- Browser extension: DOM, URL, selected region, tab capture, and warning UI
- Desktop companion: approved window/region capture and local permission state
- Meeting platforms: participant, transcript, and media metadata
- File parsers: images, video, audio, PDF, office files, and archives
- C2PA validator and trust lists
- Credential, timestamp, and revocation providers
- Reverse-search and corroboration sources
- Identity, passkey, and device-attestation providers
- Enterprise policy and audit systems

Adapters return shared contract types. Vendor-specific errors and objects must
not leak into layers.

