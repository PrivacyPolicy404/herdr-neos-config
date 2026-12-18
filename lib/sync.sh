#!/bin/sh
# Copies each lib/*.js into the mods with a file that imports it as "./<name>.js".
# --check: copy nothing, list stale copies and mods that read an agent's raw `.tab_name`
# (use tabNames() from lib/neos.js), exit 1 if any.
cd "$(dirname "$0")/.." || exit 1
status=0
for lib in lib/*.js; do
  name="${lib#lib/}"
  for mod in mods/*/; do
    grep -qs "from \"./$name\"" "$mod"*.js || continue
    copy="$mod$name"
    cmp -s "$lib" "$copy" && continue
    if [ "$1" = --check ]; then echo "stale: $copy"; status=1
    else cp "$lib" "$copy" && echo "copied: $copy"; fi
  done
done
if [ "$1" = --check ] && grep -nF .tab_name mods/*/*.js; then echo "raw tab name: use tabNames() from lib/neos.js"; status=1; fi
exit $status
