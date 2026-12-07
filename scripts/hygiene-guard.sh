#!/usr/bin/env bash
# Repo hygiene guard: fail if an instruction/design doc, a private key, or an
# environment file is tracked in git. Scans the tracked tree of the current repo
# (git ls-files), so `git add`-ing a forbidden file turns this red; a clean tree
# is green. See tech-gui.md §0.0 / §11.5 and CLAUDE.md for the rule set.
set -eo pipefail
shopt -s nocasematch # catch forbidden names regardless of case

# Instruction/design docs that must never be committed (§11.5).
docs="tech-gui.md CLAUDE.md voice-brandbook.html instruction.md DISTRIBUTION.md"
# Marker for embedded private-key material (BRE; matches SSH/TLS and PGP headers).
key_marker='-----BEGIN [A-Z ]*PRIVATE KEY'

# Fail closed: a security guard must never pass merely because it listed nothing.
if ! tracked=$(git ls-files 2>/dev/null); then
  echo "Repo hygiene guard: unable to list tracked files (not a git repo?)." >&2
  exit 2
fi

violations=()

while IFS= read -r path; do
  [ -n "$path" ] || continue
  base=${path##*/}

  for d in $docs; do
    if [[ $base == "$d" ]]; then
      violations+=("instruction/design doc: $path")
    fi
  done

  case $base in
    .env | .env.*) violations+=("environment file: $path") ;;
  esac

  case $base in
    *.p12 | *.pfx) violations+=("code-signing certificate: $path") ;;
  esac

  # Content scan for private keys; skip this guard's own sources, which must
  # spell the marker out, and these reviewed exceptions (exact paths, no globs —
  # approved by the repo owner for the post-quantum key work, PR #138):
  #  - pqKey.ts / pqKey.test.ts: the code that writes newly generated keys in
  #    OpenSSH format, and its test — no key material, only the PEM armour.
  #  - testSupport/mldsaVectors.ts: a public OpenSSH test key from
  #    golang.org/x/crypto/ssh testdata (not a secret; used for interop tests).
  #  - patches/ssh2+1.17.0.patch: unchanged ssh2 context lines holding ssh2's
  #    own key-parsing regex.
  case $path in
    scripts/hygiene-guard.sh | scripts/hygiene-guard.test.sh) ;;
    packages/electron/src/core/ssh/pqKey.ts | packages/electron/src/core/ssh/pqKey.test.ts) ;;
    packages/electron/src/testSupport/mldsaVectors.ts | patches/ssh2+1.17.0.patch) ;;
    *)
      if [ -f "$path" ] && LC_ALL=C grep -Iq -e "$key_marker" -- "$path" 2>/dev/null; then
        violations+=("embedded private key: $path")
      fi
      ;;
  esac
done <<<"$tracked"

if [ "${#violations[@]}" -gt 0 ]; then
  echo "Repo hygiene guard failed — forbidden files tracked:" >&2
  printf '  - %s\n' "${violations[@]}" >&2
  exit 1
fi

echo "Repo hygiene guard passed: no forbidden files tracked."
