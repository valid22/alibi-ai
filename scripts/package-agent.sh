#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../skills"
output="${1:-$PWD/../dist/agent}"
mkdir -p "$output"
output=$(cd "$output" && pwd)
stage=$(mktemp -d)
files=(alibi/SKILL.md alibi/README.md alibi/LICENSE alibi/package{,-lock}.json alibi/scripts/{cli,client,mcp}.mjs alibi/references/setup.md)
zip -Xq "$stage/alibi.zip" "${files[@]}"
unzip -tq "$stage/alibi.zip"
mv "$stage/alibi.zip" "$output/alibi.zip"
rmdir "$stage"
cd alibi
archive=$(npm pack --ignore-scripts --silent --pack-destination "$output")
cd "$output"
sha256sum alibi.zip "$archive" > SHA256SUMS
sha256sum -c SHA256SUMS
