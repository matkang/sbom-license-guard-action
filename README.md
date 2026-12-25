# SBOM & SPDX License Compliance Guard

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Scan **npm, PyPI, Go and Cargo** dependencies, classify every declared **SPDX license expression** into a risk tier, generate a **CycloneDX 1.5 SBOM** and a **SARIF 2.1.0** report for GitHub code scanning, and fail CI when your license policy is violated. The engine is deterministic and fully offline: it never calls the network, and the bundled `dist/action.cjs` runs with no `npm install` and no runtime dependencies.

```yaml
- uses: matkang/sbom-license-guard-action@v1
```

## What it scans

| Ecosystem | Files | License source |
|---|---|---|
| npm | `package-lock.json` / `npm-shrinkwrap.json` (lockfile v1, v2, v3), `package.json` | Lockfile `license`, installed `node_modules/<pkg>/package.json`, legacy `licenses` arrays |
| PyPI | `requirements.txt` (including `-r` includes, extras and markers), `pyproject.toml` (PEP 621, Poetry, PDM) | Declared only in the project metadata; dependencies are reported as unknown unless declared |
| Go | `go.mod` (require blocks, single requires, `replace`, indirect markers) | Not declared in `go.mod`; reported as unknown |
| Cargo | `Cargo.lock`, `Cargo.toml` (dependencies, dev/build, target-specific, workspace) | `license` in `Cargo.toml` for the root crate; dependency crates as declared |

Manifests are discovered recursively. `node_modules`, `vendor`, `target`, virtualenvs and build output are skipped. When a lockfile exists next to `package.json` or `Cargo.toml`, the lockfile is authoritative. Each dependency gets a package URL (purl), for example `pkg:npm/%40scope/pkg@2.0.0` or `pkg:pypi/django@4.2.1`.

## License risk tiers

SPDX expressions are parsed with the full grammar: `AND`, `OR`, `WITH`, parentheses (AND binds tighter than OR), the legacy `+` suffix (`GPL-2.0+`) and slash/comma dual-license spellings.

- `OR`: the licensee may choose, so the **least** restrictive option decides the tier. `MIT OR GPL-3.0-only` is permissive.
- `AND`: every license applies, so the **most** restrictive obligation decides the tier. `MIT AND GPL-3.0` is strong copyleft.
- `WITH` a linking exception (Classpath, GCC, LLVM, Autoconf, Bison, ...) relaxes GPL-family licenses to weak copyleft.

| Tier | Examples |
|---|---|
| `permissive` | MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, Unlicense, CC0-1.0, 0BSD, Zlib, BSL-1.0 (Boost) |
| `weak-copyleft` | MPL-2.0, LGPL-2.1, LGPL-3.0, EPL-2.0, CDDL-1.0, GPL-2.0-only WITH Classpath-exception-2.0 |
| `strong-copyleft` | GPL-2.0, GPL-3.0-only, GPL-3.0-or-later, AGPL-3.0-or-later |
| `source-available` | SSPL-1.0, BUSL-1.1 (also written BSL-1.1), Elastic-2.0, UNLICENSED / proprietary |
| `unknown` | Missing license, UNKNOWN, NOASSERTION, unrecognised or malformed expressions |

Note: `BSL-1.0` is the permissive Boost Software License, while `BSL-1.1` is the source-available Business Source License (SPDX id `BUSL-1.1`). The classifier keeps them apart.

## Usage

### Pull request gate

```yaml
name: License compliance
on:
  pull_request:

permissions:
  contents: read

jobs:
  licenses:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: matkang/sbom-license-guard-action@v1
        with:
          path: .
          fail-on-strong-copyleft: true
          fail-on-source-available: true
          deny-licenses: GPL-2.0, AGPL-3.0
```

### SARIF upload to code scanning and SBOM artifact

```yaml
permissions:
  contents: read
  security-events: write

steps:
  - uses: actions/checkout@v4
  - uses: matkang/sbom-license-guard-action@v1
    with:
      sarif-output: license-guard.sarif
      sbom-output: sbom.cdx.json
      fail-on-strong-copyleft: false
  - uses: github/codeql-action/upload-sarif@v3
    if: always()
    with:
      sarif_file: license-guard.sarif
  - uses: actions/upload-artifact@v4
    if: always()
    with:
      name: sbom
      path: sbom.cdx.json
```

### Strict allowlist

```yaml
      - uses: matkang/sbom-license-guard-action@v1
        with:
          allow-licenses: |
            MIT
            Apache-2.0
            BSD-2-Clause
            BSD-3-Clause
            ISC
```

## Inputs

| Input | Required | Default | Description |
|---|---|---|---|
| `path` | no | `.` | Directory, or a single manifest file, to scan. |
| `fail-on-strong-copyleft` | no | `true` | Fail when a dependency is strong copyleft (GPL/AGPL family). |
| `fail-on-source-available` | no | `false` | Fail when a dependency is source-available or proprietary (SSPL, BUSL, Elastic, UNLICENSED). |
| `fail-on-unknown` | no | `false` | Fail when a dependency license is missing or unknown. |
| `allow-licenses` | no | `''` | Comma- or newline-separated SPDX ids. When set, acts as a strict allowlist: a dependency fails unless its expression can be satisfied with listed licenses. Listed licenses are exempt from the tier gates. |
| `deny-licenses` | no | `''` | Comma- or newline-separated SPDX ids that always fail. Deny wins over allow. For `OR` expressions, a denial applies only if no alternative avoids the denied license. |
| `sbom-output` | no | `sbom.cdx.json` | CycloneDX 1.5 JSON output path. `none` disables it. |
| `sarif-output` | no | `license-guard.sarif` | SARIF 2.1.0 output path. `none` disables it. |

License ids in allow/deny lists match regardless of case, and `GPL-3.0` also matches `GPL-3.0-only` and `GPL-3.0-or-later`.

## Outputs

| Output | Description |
|---|---|
| `passed` | `true` if no policy violation was found |
| `package-count` | Unique dependencies scanned |
| `violation-count` | Dependencies violating the policy |
| `strong-copyleft-count` | Strong copyleft dependencies |
| `source-available-count` | Source-available / proprietary dependencies |
| `unknown-license-count` | Dependencies with missing or unknown licenses |
| `weak-copyleft-count` | Weak copyleft dependencies |
| `permissive-count` | Permissive dependencies |
| `sbom-file` | Path of the generated CycloneDX SBOM |
| `sarif-file` | Path of the generated SARIF report |

## Reports

Each run writes a Markdown job summary with the tier counts, a license breakdown table, policy violations, other non-permissive packages and the active policy. Violations are also emitted as error annotations, and non-failing risky licenses as warnings.

SARIF rules:

| Rule | Meaning |
|---|---|
| SLG001 | Strong copyleft license |
| SLG002 | Source-available or proprietary license |
| SLG003 | Unknown or missing license |
| SLG004 | Weak copyleft license (note) |
| SLG005 | License on `deny-licenses` |
| SLG006 | License not on `allow-licenses` |

The CycloneDX SBOM records single SPDX ids as `license.id`, compound expressions as `expression`, and unrecognised text as `license.name`, plus purl, ecosystem, risk tier and source manifest for every component.

## Runtime

`action.yml` declares `node24`, the JavaScript runtime on current GitHub-hosted runners. The bundle is plain JavaScript compiled for Node 20+ and uses only Node built-ins.

## Related

- [Developer compliance kits on Gumroad](https://vortex4844.gumroad.com)
- [Install Guard: supply-chain security](https://github.com/matkang/install-guard)

## Development

```bash
npm install
npm test
```

## License

[MIT](LICENSE)
