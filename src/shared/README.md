# Shared Infrastructure

This module is limited to non-domain utilities such as:

- Structured logging and tracing
- Cryptographic primitives
- Clock and trusted-time abstraction
- Configuration loading
- Feature flags
- Error and retry primitives
- Privacy-preserving metrics
- Secure temporary storage

Do not place claim logic, policy rules, model decisions, or vendor integrations
here. Those belong in layers or adapters.

