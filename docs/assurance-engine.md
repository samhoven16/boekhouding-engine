# Assurance Engine v1

Run from the repository root: `node scripts/assurance/run.cjs`. No dependencies or production credentials are required. The runner executes the real Apps Script source in isolated Node VM contexts, compares financial calculations with an independent BigInt oracle, and injects failures at journal balance-write boundaries using mocks. It writes assurance-report.json with source hashes, commit identity (in CI), counts and counterexamples. Any failed or errored check returns nonzero. A missing report fails artifact upload.

## Acceptance contract
- MONEY-001: symmetric half-up for decimal strings, -100 to 100 euros in mill increments.
- MONEY-002: exact rate multiplication for signed cent amounts in that range and rates 0, 9, 21%.
- LEDGER-001: successful journal posting reconciles; failed posting leaves no active journal row or residual balances. Mocked storage only; this does not prove Google Sheets transactional behavior.

## Release governance
The PR check must be green before merging; configure branch protection to require Independent financial assurance. The initial gate intentionally exposes existing failures; do not weaken the oracle to make it green. Existing production deploy workflow is unchanged in this proposal. Before production enforcement, integrate this gate as a dependency of deploy and verify branch rules, rollback and migration in a sandbox. No production credentials, customer data or live calls are used by this workflow.

## Outstanding assurance domains (not certified)
Fiscal classification against official dated sources, real Sheets concurrency and interruption recovery, security and privacy, restore, end-to-end onboarding, accessibility, performance, legal and customer economics. Each needs its own independent evidence and explicit acceptance criteria; no aggregate percentage substitutes for these. Human approval remains mandatory for risky production changes.
