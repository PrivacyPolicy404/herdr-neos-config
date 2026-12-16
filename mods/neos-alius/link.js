// Ctrl-click (Cmd-click on macOS) on a file path in a remote terminal opens it in the Files panel.
// A local path goes to Herdr's own opener, unless the layout option local_links is on.
import { exec, layoutOptions, notify, run, setShared, settings, window } from "herdr";
import { listFiles } from "./download.js";
import { OPEN, linkPaths, psq } from "./util.js";

// Prints "f" or "d" and the absolute path of the first spelling that exists, looked up
// from the terminal's folder and then from its repo. Prints the folder searched if none does.
const LOCATE = `cd "$1" 2>/dev/null || cd; shift
top=$(git rev-parse --show-toplevel 2>/dev/null) || top=$PWD
for p in "$@"; do
  case $p in "~/"*) p=$HOME/\${p#"~/"} ;; esac
  case $p in /*) set -- "$p" ;; *) set -- "$PWD/$p" "$top/$p" ;; esac
  for f in "$@"; do
    [ -e "$f" ] || continue
    if [ -d "$f" ]; then kind=d; else kind=f; fi
    printf '%s\\n%s/%s' "$kind" "$(cd "$(dirname "$f")" && pwd)" "$(basename "$f")"; exit 0
  done
done
printf 'n\\n%s' "$top"`;

async function locate(paths, cwd, on) {
  const r = await exec("sh", ["-c", LOCATE, "locate", cwd || ".", ...paths], { on });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Cannot look up this file");
  const cut = r.stdout.indexOf("\n"), kind = r.stdout.slice(0, cut), path = r.stdout.slice(cut + 1);
  if (kind !== "n") return { kind, path };
  // A path relative to a subfolder: taken only when a single file ends in it.
  const tails = paths.map(p => "/" + p.replace(/^(\.\/)+/, "")).filter(t => t.length > 1 && !t.startsWith("//") && !t.startsWith("/~"));
  const files = tails.length ? await listFiles(path, on) : [];
  for (const tail of tails) {
    const found = files.filter(f => ("/" + f).endsWith(tail));
    if (found.length === 1) return { kind: "f", path: `${path}/${found[0]}` };
  }
  return null;
}

export async function handleLink({ link, source }) {
  const on = source.machine ?? null, paths = linkPaths(link.raw);
  if (!on && layoutOptions().local_links !== true) return "pass";
  let hit;
  if (!on && window()?.platform === "windows" && !settings()?.wsl) {
    if (!link.path) return "pass";
    const r = await exec("powershell", ["-NoProfile", "-Command", `Test-Path -LiteralPath ${psq(link.path)} -PathType Leaf`]);
    if (r.stdout.trim() !== "True") return "pass";
    hit = { kind: "f", path: link.path };
  } else {
    hit = await locate(link.path ? [link.path] : paths, source.cwd, on);
    if (!on && hit?.kind !== "f") return "pass";
  }
  if (hit?.kind !== "f") {
    notify({ title: hit ? "This link is a folder" : "File not found", body: `${on} · ${hit?.path ?? paths[0]}`, level: "warning" });
    return "handled";
  }
  setShared(OPEN, { path: hit.path, on, line: link.line ?? null, at: Date.now() });
  run("layout.show", { id: "panel" });
  run("layout.select", { stack: "panel-body", child: "files" });
  return "handled";
}
