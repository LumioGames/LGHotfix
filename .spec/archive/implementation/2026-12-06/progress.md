BASE f07a1c388fd20e22a668199fa4842cf4b1be10f0
Task 1 (wave 0): complete (public contract 23e5b88, protocol 58996f5, portable and protocol tests integrated)
Task 3 (wave 1): complete (publisher a9d7d3c merged)
Task 2 (wave 1): complete (6151960, 7d4b87c with shared asset-base 86e5710, merged)
Task 6 (wave 2): complete (553bcdc merged)
Task 5 (wave 2): sample fb7000f merged, browser and full verification pending
Task 4 (wave 1): complete (86e5710, 82f2154, f945ce1 merged)
Task 7 (wave 2): complete (2524d37 merged, S3 conditional GET/PUT and mixed origins)
Task 8 (wave 2): complete (c64a08f merged as 8e65fc9; verified live Chromium: cross-tab active lease and a 3 byte orphan)
Task 4 (wave 1): mobile store targets 18d04cd merged as fd4083a; publication paths sourced in platform matrix.
Task 5 (wave 2): completed browser, dual origins and offline rollback; executable symlink regression 942276d merged as 9d410d5.
Review: quick review of f07a1c3..2b1fa22 independently replayed examples/verify.mjs and raised 2 P1 (corrupt non-string head CAS, invalid Mini blob pointer) and 2 P2 (case-insensitive directory scope collision, JS adapter without compact).
Fix: 295b8b2 merged as 433cd94 with 7 regression tests. Chrome failure against the previous version and success after recovery captured in update-chrome-bad-head-before.log / update-chrome.log. SDK now passes 87/87 on Node 26.14.0 and 22.13.0. Cold consumer and full ZIP source test passed. Custom asset provider methods preserve this and expose the unsupported result when GC is absent.
