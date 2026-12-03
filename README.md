# Pioneer Valley Kids Camps

A static summer-camp directory for the Amherst, Massachusetts area. Open `index.html` through a local HTTP server, or use the deployed GitHub Pages website.

2027 information is partial. Pending fields may show explicitly labeled historical 2026 information. Dates, prices, eligibility and availability should be confirmed with the provider. Existing duplicate/conflicting listings remain separate to preserve saved plans and links.

Browse `archive.html` for historical records. The archive loads canonical datasets from `data/archives.json` on demand and never adds historical facts to current results or planner totals. Active browsing retains records with seasonal facts in the planning year or previous year; older IDs stay recoverable through saved plans and archive links.

## Public checks

Run `python3 scripts/public_checks.py` with Python 3.9+ and Node.js 22+. This checks the explicit public-file boundary, data structure and seasons, Python regressions using synthetic evidence, and UI/planner regressions. GitHub Actions runs the same checks.

Real provider captures, extracted text, research proposals, reviews, the production evidence ledger and local verification receipts remain offline. They are not included in this repository. Full evidence verification and all production integration tests run on the owner's Mac before the release exporter copies a public package. Public CI does not independently attest to production facts. Running the full `check_data.py` or `check_evidence.py` command in this public checkout will fail because the private ledger is intentionally absent; use the public check command here.

The public package includes product data, historical JSON, source code, tests, synthetic fixtures and vendored map assets. It includes no automated provider-fetch workflow. Future releases are prepared from the private working project using its gated exporter; do not copy the private workspace wholesale or add real evidence to this repository.
