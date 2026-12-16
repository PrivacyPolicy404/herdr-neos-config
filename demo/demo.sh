#!/usr/bin/env bash
# A demo Herdr with Yu-Gi-Oh data: its own home, core and app home, so your window and terminals stay untouched.
#   demo/demo.sh up      build it fresh and open the window
#   demo/demo.sh env     print its environment: eval "$(demo/demo.sh env)", then herdr-app and hc talk to it
#   demo/demo.sh shoot   up, save the README shots to shots/, down
#   demo/demo.sh down    close the window and stop its core
# NEOS_DEMO picks its folder (default /private/tmp/neos-demo, a real path: Herdr shows resolved folders). Keep it short: the core socket path is capped at 103 bytes.
set -euo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd)
D=${NEOS_DEMO:-/private/tmp/neos-demo}
H=$D/home
REAL=$HOME
W=1280 # window width in points; crops are in points

env_lines() {
  cat <<EOF
export HOME='$H' HERDR_APP_HOME='$H/.config/herdr-app' HC_SESSION=nd HERDR_APP_NO_UPDATE=1 HERDR_TELEMETRY=0
export XDG_CONFIG_HOME='$H/.config' XDG_STATE_HOME='$D/s' XDG_DATA_HOME='$H/.local/share' XDG_CACHE_HOME='$H/.cache'
export PATH='$REPO/demo/bin:$H/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
EOF
}
nap() { perl -e "select(undef,undef,undef,$1)"; }

# patch <mod> <old> <new>: the demo gets a copy of the mod with one exact string replaced.
patch() {
  local m=$HERDR_APP_HOME/mods/$1
  rm "$m" && cp -R "$REPO/mods/$1" "$m"
  python3 -c 'import sys;p,o,n=sys.argv[1:];s=open(p).read();assert o in s,"demo patch is stale: "+p;open(p,"w").write(s.replace(o,n))' "$m/main.js" "$2" "$3"
}

down() {
  if [[ -f $D/app.pid ]]; then
    local pid; pid=$(cat "$D/app.pid")
    kill "$pid" 2>/dev/null || true
    for _ in $(seq 1 20); do kill -0 "$pid" 2>/dev/null || break; nap 0.25; done
    rm "$D/app.pid"
  fi
  if [[ -d $H ]]; then (eval "$(env_lines)"; hc server stop >/dev/null 2>&1 || true); fi
}

up() {
  down
  rm -rf "$D" && mkdir -p "$H/.local/share" "$H/.local/bin" "$H/.config/herdr-app"
  ln -s "$REAL/.local/share/herdr-core" "$H/.local/share/herdr-core"
  ln -s "$REAL/.local/bin/hc" "$REAL/.local/bin/herdr-app" "$REAL/.local/bin/herdr-core" "$H/.local/bin/"
  eval "$(env_lines)"
  printf '%s\n' "PROMPT='%F{magenta}duelist%f %F{blue}%1~%f ❯ '" "export PATH=\"$PATH\"" | tee "$H/.zshrc" > "$H/.zprofile"
  echo "{\"state\":\"windowed\",\"bounds\":[0,33,$W,820]}" > "$HERDR_APP_HOME/window.json"
  echo '{"frame.welcomed":"finished"}' > "$HERDR_APP_HOME/shared.json"
  if [[ -f $REAL/.config/herdr-app/update-notes.json ]]; then cp "$REAL/.config/herdr-app/update-notes.json" "$HERDR_APP_HOME/"; fi
  "$REPO/install.sh" >/dev/null
  ln -s "$REPO/demo/neos-demo" "$HERDR_APP_HOME/mods/neos-demo"
  # The Agents panel reads git and PRs in the background too; Files opens src/fusion.ts.
  patch flare-scarab 'window()?.active === false' 'false'
  patch neos-alius 'this.marks = {}; this.files = null;' 'this.marks = {}; this.files = null; if (!saved) this.open(under(this.root, "src/fusion.ts"), on, cx);'
  "$REPO/demo/repos.sh" >/dev/null

  (cd "$H" && exec herdr-app </dev/null >"$D/app.log" 2>&1) &
  echo $! > "$D/app.pid"
  disown
  for _ in $(seq 1 40); do herdr-app ls >/dev/null 2>&1 && break; nap 0.5; done

  "$REPO/demo/world.sh"
  local kaiba
  kaiba=$(herdr-app ls | python3 -c "import json,sys;print(json.load(sys.stdin)['spaces'][0]['id'])")
  mkdir -p "$HERDR_APP_HOME/data/neo-space"
  python3 -c 'import json,sys;print(json.dumps({"spaces.open":json.dumps([sys.argv[1]])}))' "$kaiba" > "$HERDR_APP_HOME/data/neo-space/store.json"
  herdr-app do layout.switch --name neos >/dev/null
  herdr-app do layout.resize --id sidebar --px 330 >/dev/null
  herdr-app do mod.open --name neos-demo >/dev/null
}

shot() { herdr-app shot "$D/full.png" >/dev/null; }
# crop <name> <x> <y> <w> <h>, in points
crop() {
  local s; s=$(sips -g pixelWidth "$D/full.png" | awk -v w=$W '/pixelWidth/{print $2/w}')
  local px=() v; for v in "$5" "$4" "$3" "$2"; do px+=("$(awk -v v="$v" -v s="$s" 'BEGIN{printf "%d", v*s}')"); done
  sips -c "${px[0]}" "${px[1]}" --cropOffset "${px[2]}" "${px[3]}" "$D/full.png" --out "$OUT/$1.png" >/dev/null
}
full() { cp "$D/full.png" "$OUT/$1.png"; }
close() { herdr-app do overlay.close >/dev/null; nap 1; }

shoot() {
  OUT=$REPO/shots
  mkdir -p "$OUT"
  up
  # The done agent finishes 20 s after it starts and posts its toast.
  nap 22; shot; crop grand-mole 900 700 380 110
  nap 40; shot; full overview
  crop air-hummingbird 0 1 330 50
  crop neo-space 0 40 330 190
  crop flare-scarab 0 420 330 400
  crop brave-neos 330 0 950 44
  crop glow-moss 330 785 950 35
  herdr-app do mod.open --name aqua-dolphin >/dev/null; nap 1; shot; full aqua-dolphin; close
  herdr-app do mod.open --name dark-neos >/dev/null; nap 1.5; shot; full dark-neos; close
  herdr-app do neos-demo.pane >/dev/null; nap 1; shot; crop dark-panther 745 245 230 235; close
  herdr-app do layout.select --stack panel-body --child files >/dev/null; herdr-app do layout.show --id panel >/dev/null; nap 2; shot; full neos-alius
  herdr-app do layout.select --stack panel-body --child changes >/dev/null; nap 2; shot; full neos-knight
  herdr-app do layout.select --stack panel-body --child graph >/dev/null; nap 2; shot; full chaos-neos
  herdr-app do layout.select --stack panel-body --child timeline >/dev/null; nap 5; shot; full neos-wiseman
  herdr-app do layout.hide --id panel >/dev/null
  down
  echo "shots in $OUT"
}

case ${1:-} in
  up) up; echo "demo window is up. Drive it: eval \"\$($0 env)\"" ;;
  env) env_lines ;;
  shoot) shoot ;;
  down) down ;;
  *) sed -n 2,7p "$0"; exit 1 ;;
esac
