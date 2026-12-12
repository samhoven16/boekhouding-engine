# Assurance audit — 2026-12-12

## Scope and provenance

- Repository: `samhoven16/boekhouding-engine`
- Audit base: `fd8e7c8b9301ad7dd9eff7cbbc63fb3afea11375` (main, latest commit visible during this audit).
- Assurance implementation: `b9f43463d47ac21b78c89a8218ec46fdc5ca7cdd` (merged PR #338).
- Requested branch `assurance/independent-gate-v1` was not present when checked. This report is isolated on `assurance/audit-evidence-2026-12-12`.
- PR #338 is closed and merged; its description says the gate is intended to expose existing failures and requires branch protection before enforcement.

## Current CI evidence

The GitHub commit-run lookup returned no workflow runs for the latest visible main commit (push event) and no pull-request runs associated with the Assurance merge commit. The combined commit status for the latest main commit returned an empty status list. This means **no current pass/fail result is evidenced by these lookups**; it does not prove that the workflow never ran or that the checks failed.

The latest visible main commit is a version/changelog bump marked `[skip ci]`. Therefore it is not valid to infer a fresh Assurance result from the older PR merge.

## Existing independent controls

The merged runner `scripts/assurance/run.cjs` defines:
- `MONEY-001`: 200,001 signed mill-euro inputs checked against a BigInt half-up oracle.
- `MONEY-002`: 60,003 signed cent/rate combinations (rates 0%, 9%, 21%) checked against a BigInt oracle.
- `LEDGER-001`: four mocked journal-write scenarios (success, debit failure, credit failure, rollback failure).

It hashes `src/Utils.gs` and `src/Boekingen.gs`, writes `assurance-report.json`, and exits nonzero unless all three controls pass. The runner is deliberately narrow; it is not an end-to-end certification.

## Highest evidenced bottleneck: release enforcement and missing current evidence

The workflow `.github/workflows/assurance.yml` runs on pull requests to main and pushes to main/assurance branches. The documentation `docs/assurance-engine.md` explicitly says branch protection must be configured to require the named check and that deploy dependency, rollback and sandbox migration still need verification.

No branch-protection/ruleset evidence was available in this audit, and the current-main lookup returned no CI run or status. Consequently the highest evidenced blocker is **absence of verifiable current gate evidence and unverified enforcement**, not a newly reproduced arithmetic defect. Do not treat historical failure counts from older logs as current without rerunning the exact commit.

## Uncertified domains

The existing assurance documentation explicitly leaves these outside certification:
- official, dated fiscal classification sources;
- real Google Sheets concurrency and interruption recovery (current ledger checks use mocks);
- security and privacy;
- backup/restore;
- end-to-end onboarding and accessibility;
- performance;
- legal review and customer economics.

## Safety decision

- No production deployment, merge, live data access, customer data, payment action or legal commitment was performed.
- No financial calculation or ledger implementation was changed.
- No CI pass is claimed. The branch push should trigger the existing Assurance workflow; its actual result must be inspected before treating this report as validated.
- Release recommendation remains **NO-GO** until the independent check is green on the candidate commit, required branch protection/deploy dependency is demonstrated, and the uncertified domains have explicit evidence and human acceptance.
