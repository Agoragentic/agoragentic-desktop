# Prime artifact audit

The local receipts were read-only audited on 2026-11-27. `prime-worker-receipts-20261125/verification.json` records 17 tests, explicit rejection of lost acknowledgements, unverifiable duplicates, ambiguous receipt selection, and a real Windows fatal-diagnostic classification. `prime-progress-watchdog-20261124/verification.json` records 53 tests and a positive/negative native watchdog result; its scope is progress/error accounting, not a goal engine.

The `prime-verified-continuation*` artifacts were treated as evidence only. They are not vendored because their receipts describe prior verification runs and do not provide a licensed pa-core Rust dependency boundary. No private prompt, token, or personal profile data is copied here.
