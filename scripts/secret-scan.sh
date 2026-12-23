#!/usr/bin/env bash
# Scan directories for secrets with gitleaks. It cannot report clean
# without first proving that detection works on the mount it is scanning.
#
#   scripts/secret-scan.sh <dir> [<dir>...]      (npm run secrets)
#
# For each directory:
#   1. plant two canaries INSIDE it: a planted token in plain JSON, and the
#      same token gzipped. They go in the directory being scanned, not a
#      separate one, so they reach gitleaks through the same mount as the
#      real files. A mount that presents no files hides the canaries too.
#   2. scan it, with archives opened (--max-archive-depth 2) and the
#      fingerprint allowlist in .gitleaksignore;
#   3. abort, exit 3, if the report cannot be read or either canary is not
#      in it. Detection or reporting was not working, so no result is
#      reported. (A report read as empty once produced a false clean:
#      bench/METHODOLOGY.md section 8, "A false clean result".);
#   4. fail, exit 1, on any finding other than the canaries.
# The canaries are removed on exit; their names are gitignored in case an
# interrupted run leaves them behind.
#
# Findings are printed as fingerprint and rule only. Their values are
# redacted in gitleaks' report and never printed.
set -euo pipefail

GITLEAKS="${GITLEAKS:-ghcr.io/gitleaks/gitleaks@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f}"
root="$(cd "$(dirname "$0")/.." && pwd)"
CANARY=.secret-scan-canary
# Split so that this file is not itself a finding.
TOKEN="ghp_""k3J9xQ2mZ7vB4nR8tY1wE6pL5sD0aF3gH9jK"

[ $# -gt 0 ] || { echo "usage: scripts/secret-scan.sh <dir> [<dir>...]" >&2; exit 2; }

# Reports are written under the repository: Docker Desktop on macOS can
# present a directory under /private/tmp to a container as empty.
work="$(mktemp -d "$root/.secret-scan.XXXXXX")"
planted=()
cleanup() { rm -rf "$work"; for f in "${planted[@]+"${planted[@]}"}"; do rm -f "$f"; done; }
trap cleanup EXIT

status=0
for target in "$@"; do
  dir="$(cd "$target" && pwd)"
  printf '{"token":"%s"}\n' "$TOKEN" > "$dir/$CANARY.json"
  planted+=("$dir/$CANARY.json")
  printf '{"token":"%s"}\n' "$TOKEN" | gzip > "$dir/$CANARY.jsonl.gz"
  planted+=("$dir/$CANARY.jsonl.gz")

  report="$work/$(basename "$dir").json"
  docker run --rm \
    -v "$dir:/scan:ro" \
    -v "$work:/out" \
    -v "$root/.gitleaksignore:/cfg/.gitleaksignore:ro" \
    "$GITLEAKS" dir /scan --no-banner --redact --max-archive-depth 2 \
      --gitleaks-ignore-path /cfg/.gitleaksignore \
      --report-format json --report-path "/out/$(basename "$report")" --exit-code 0

  node - "$report" "$target" "$CANARY" <<'EOF' && rc=0 || rc=$?
const [report, target, canary] = process.argv.slice(2);
let findings;
try {
  findings = JSON.parse(require('node:fs').readFileSync(report, 'utf8'));
  if (!Array.isArray(findings)) throw new Error('not a list of findings');
} catch (e) {
  // Never read a missing or empty report as zero findings.
  console.error(`ABORT ${target}: gitleaks' report could not be read (${e.message}), so no result is reported.`);
  process.exit(3);
}
const at = (f, name) => f.File === `/scan/${name}` || f.File.startsWith(`/scan/${name}!`);
const plain = findings.some((f) => at(f, `${canary}.json`));
const gz = findings.some((f) => at(f, `${canary}.jsonl.gz`));
if (!plain || !gz) {
  const missed = [!plain && 'plain canary', !gz && 'gzipped canary'].filter(Boolean).join(' and ');
  console.error(`ABORT ${target}: gitleaks did not find the ${missed}. Detection is not working on this mount, so no result is reported.`);
  process.exit(3);
}
const real = findings.filter((f) => !at(f, `${canary}.json`) && !at(f, `${canary}.jsonl.gz`));
if (real.length) {
  console.error(`FAIL ${target}: ${real.length} finding(s). Values are not printed; fingerprints:`);
  for (const f of real) console.error(`  ${f.Fingerprint}  (${f.RuleID})`);
  process.exit(1);
}
console.log(`ok ${target}: both canaries found, no other findings`);
EOF
  [ "$rc" -gt "$status" ] && status=$rc
done
exit "$status"
