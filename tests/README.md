# Test Architecture

Tests should mirror the production boundaries:

```text
tests/
├── contracts/       Schema compatibility and serialization
├── layers/          Unit and adversarial tests per layer
├── orchestration/   Routing, cancellation, timeout, and dependency tests
├── integration/     Adapter and provider contract tests
├── scenarios/       End-to-end use cases and policy outcomes
└── security/        Parser, prompt-injection, privacy, and replay tests
```

Every evidence-producing test should verify:

- Claim and observation binding
- Scope and assurance
- Freshness
- Limitations
- Reproducible verifier version
- Correct treatment of absent and contradictory evidence

