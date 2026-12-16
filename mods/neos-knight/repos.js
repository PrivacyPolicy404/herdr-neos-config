// The repositories inside a folder and their Git state, shared by the neos panels. Edit it
// here, then run lib/sync.sh: it copies this file into each mod that imports "./repos.js".
// A repository goes by its path relative to the folder: "api", "." or ".." for the one around it.
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { exec, focused, layout, panes, settings, spaces, terminals, window } from "herdr";

/** `path` inside the folder `root`. */
export const under = (root, path) => `${/[\\/]$/.test(root) ? root : root + "/"}${path}`;

/** { cwd, on } of the repo to show: the focused terminal's `agent.folder` label (the repo its agent last
 *  edited, from claude/hooks/herdr-folder.sh), else its pane's cwd, else the space's folder. */
export function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  const folder = f?.terminal ? terminals().find(t => t.address === f.terminal)?.labels?.["agent.folder"] : null;
  return { cwd: folder || pane?.cwd || f?.cwd || space?.folder, on };
}

const onWindows = on => !on && window()?.platform === "windows" && !settings()?.wsl;
// Single quotes for PowerShell, which reads curly single quotes as quotes too.
const psq = text => "'" + String(text).replace(/['‘’‚‛]/g, "$&$&") + "'";
const powershell = (script, on) => exec("powershell", ["-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); " + script], { on, timeout: 120000 });
const MAX_REPOS = 40, MAX_CHANGES = 2000;
const STATUS = ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--branch", "--no-renames", "--untracked-files=all"];
const noShell = e => String(e).includes("cannot start sh: program not found");

// U is a merge conflict. An untracked file counts as added.
export const markOf = xy => /U|AA|DD/.test(xy) ? "U" : xy === "??" || xy.includes("A") ? "A" : xy.includes("D") ? "D" : "M";

/** [path, mark] for each entry of `git status --porcelain=v1 -z`. */
export const parseChanges = entries => entries.filter(Boolean).slice(0, MAX_CHANGES).map(e => [e.slice(3).replace(/\/$/, ""), markOf(e.slice(0, 2))]);

/** { branch, ahead, behind, changes } from a status with --branch; null when Git gave none. */
export function parseStatus(text) {
  const [head, ...entries] = text.split("\0");
  if (!head.startsWith("## ")) return null;
  const line = head.slice(3), count = word => Number(line.match(new RegExp(`\\[.*${word} (\\d+)`))?.[1] ?? 0);
  const branch = line.startsWith("HEAD (no branch)") ? "detached" : line.replace(/^(No commits yet on|Initial commit on) /, "").split("...")[0].split(" ")[0];
  return { branch, ahead: count("ahead"), behind: count("behind"), changes: parseChanges(entries), text };
}

/** Shell lines that put find tests for macOS's protected home folders before "$@", each followed by -o. */
export const SKIP_HOME = `if [ "$(uname)" = Darwin ] && [ . -ef "$HOME" ]; then
  for d in Library Desktop Documents Downloads Movies Music Pictures; do set -- -path "./$d" -o "$@"; done
fi`;

/** Folders with their own .git, up to three levels down. Hidden folders and packages are skipped, and SKIP_HOME's in the home folder. */
export async function findRepos(cwd, on) {
  const walk = () => powershell(`$root=(Get-Item -LiteralPath ${psq(cwd)}).FullName.TrimEnd('\\'); $q=@($root + '\\'); foreach($level in 1..3){ $next=@(); foreach($d in $q){ foreach($c in @(Get-ChildItem -LiteralPath $d -Directory -ErrorAction SilentlyContinue)){ if($c.Name -match '^(\\..*|node_modules|AppData)$'){ continue }; if(Test-Path -LiteralPath (Join-Path $c.FullName '.git')){ $c.FullName.Substring($root.Length+1).Replace('\\','/') }; $next += $c.FullName } }; $q=$next }`, on);
  let r;
  if (onWindows(on)) r = await walk();
  else try {
    r = await exec("sh", ["-c", `${SKIP_HOME}
find . -maxdepth 4 \\( "$@" -name node_modules -o -name '.?*' ! -name .git \\) -prune -o -name .git -print -prune 2>/dev/null | head -n ${MAX_REPOS + 1}`], { cwd, on });
  } catch (e) {
    if (!on || !noShell(e)) throw e;
    r = await walk();
  }
  return r.stdout.split(/\r?\n/).map(p => p.replace(/^\.\//, "").replace(/(^|\/)\.git$/, "")).filter(Boolean).slice(0, MAX_REPOS);
}

/** A Map of repository → parseStatus(). One command asks for all of them where there is a shell. */
export async function statusOf(repos, cwd, on) {
  const out = new Map(repos.map(rel => [rel, null]));
  const each = async () => {
    for (const rel of repos) {
      const there = await exec("git", ["rev-parse", "--show-prefix"], { cwd: under(cwd, rel), on }).catch(() => null);
      if (there?.code !== 0 || there.stdout.trim()) continue;
      const r = await exec("git", STATUS, { cwd: under(cwd, rel), on, timeout: 60000 }).catch(() => null);
      if (r?.code === 0) out.set(rel, parseStatus(r.stdout));
    }
    return out;
  };
  if (onWindows(on)) return each();
  const script = `for d; do printf '\\001%s\\000' "$d"; [ -e "$d/.git" ] && git -C "./$d" ${STATUS.join(" ")} 2>/dev/null | head -c 200000; done; :`;
  let r;
  try { r = await exec("sh", ["-c", script, "status", ...repos], { cwd, on, timeout: 60000 }); }
  catch (e) {
    if (!on || !noShell(e)) throw e;
    return each();
  }
  for (const part of r.stdout.split("\x01").slice(1)) {
    const end = part.indexOf("\0");
    if (out.has(part.slice(0, end))) out.set(part.slice(0, end), parseStatus(part.slice(end + 1)));
  }
  return out;
}

const find = (node, id) => node?.id === id ? node : (node?.children ?? []).map(c => find(c, id)).find(Boolean) ?? null;

/** Whether the block `id` of the neos side panel is on screen; true in a layout without that panel. */
export function onScreen(id) {
  const tree = layout(), panel = find(tree, "panel"), body = find(tree, "panel-body");
  if (!panel || !body?.active || !find(body, id)) return true;
  return panel.hidden !== true && body.active === id;
}

// The repository around the folder, not one inside it.
export const isTop = rel => /^\.\.?(\/|$)/.test(rel);

const stores = globalThis[Symbol.for("neos.repos.v1")] ??= new Map();

/** What is known of a folder: repos, a Map of path → { info }, and a version that grows with each change. */
export function storeOf(cwd, on) {
  const id = JSON.stringify([on ?? null, cwd]);
  const store = stores.get(id) ?? { cwd, on, repos: new Map(), open: new Map(), findAt: 0, version: 0 };
  stores.delete(id);
  stores.set(id, store);
  if (stores.size > 30) stores.delete(stores.keys().next().value);
  return store;
}

/** Marks the repositories that hold a changed path, so the next sweep reads them. */
export function touch(store, paths) {
  const plain = p => p.replace(/\\/g, "/"), root = plain(store.cwd), changed = paths.map(plain);
  for (const [rel, repo] of store.repos) {
    const at = plain(under(root, rel));
    if (!isTop(rel) && changed.some(p => p === root || p === at || p.startsWith(at + "/"))) repo.dirty = true;
  }
}

/** Finds the repositories in the folder and reads those that are due: one open in a panel
 *  every 10 s, a closed one every 30 s, and less often where Git is slow. One panel sweeps
 *  for all. `panel` names the caller, `open` lists its open repositories. */
export function sweep(store, panel, open, cx, current) {
  store.open.set(panel, open);
  if (store.task && !store.task.is_done()) return;
  const { cwd, on, repos } = store, shown = rel => [...store.open.values()].some(set => set.has(rel));
  const due = now => [...repos].filter(([rel, r]) => now >= (r.dirty ? r.freeAt ?? 0 : (shown(rel) ? r.openAt : r.idleAt) ?? 0)).map(([rel]) => rel);
  if (Date.now() < store.findAt && !due(Date.now()).length) return;
  store.task = cx.spawn(async () => {
    try {
      if (Date.now() >= store.findAt) {
        const started = Date.now();
        store.findAt = started + 60000;
        const before = repos.size, first = !store.found;
        for (const rel of await findRepos(cwd, on)) if (!repos.has(rel)) repos.set(rel, {});
        store.findAt = Date.now() + Math.max(60000, 20 * (Date.now() - started));
        store.found = true;
        if (first || repos.size !== before) store.version++;
      }
      const all = due(Date.now()), closed = all.filter(rel => !shown(rel));
      for (const batch of [all.filter(shown), ...Array.from({ length: Math.ceil(closed.length / 8) }, (_, i) => closed.slice(i * 8, i * 8 + 8))]) {
        if (!batch.length) continue;
        if (!current()) return;
        const started = Date.now();
        for (const rel of batch) Object.assign(repos.get(rel), { dirty: false, openAt: started + 30000, idleAt: started + 30000, freeAt: started + 30000 });
        const states = await statusOf(batch, cwd, on), now = Date.now(), took = now - started;
        let changed = false;
        for (const [rel, info] of states) {
          changed ||= repos.get(rel).info?.text !== info?.text;
          Object.assign(repos.get(rel), { info, freeAt: now + Math.max(2000, 5 * took), openAt: now + Math.max(10000, 5 * took), idleAt: now + Math.max(30000, 20 * took) });
        }
        if (changed) store.version++;
      }
    } catch { if (!store.found) { store.found = true; store.version++; } } // The next sweep tries again.
  });
}

/** A repository's branch, commits to push and pull, and number of changed files. */
export function repoLabel(repo, t) {
  const sync = [repo.ahead && `↑${repo.ahead}`, repo.behind && `↓${repo.behind}`].filter(Boolean).join(" ");
  return h_flex().flex_none().max_w("55%").gap(6).items_center().text_size(11).text_color(t.dim)
    .child(div().min_w(0).truncate().child(repo.branch))
    .when(Boolean(sync), el => el.child(div().flex_none().child(sync)))
    .when(repo.changes.length > 0, el => el.child(div().flex_none().text_color(t.ansi3).child(`${repo.changes.length}`)));
}

export const ROW = 28;

/** The row of a project in a virtual list: chevron, name and, with info, its Git state. */
export function projectRow({ name, open, active = false, info = null }, t) {
  const parts = name.split("/"), last = parts.pop();
  return h_flex().w_full().h(ROW).flex_none().px(8).gap(7).items_center().rounded(12).cursor_pointer().hover(s => s.bg(t.hover))
    .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim))
    .child(h_flex().flex_1().min_w(0).when(parts.length > 0, el => el.child(div().text_color(t.dim).truncate().child(parts.join("/") + "/")))
      .child(div().min_w(0).truncate().font_semibold().text_color(active ? t.accent : t.foreground).child(last)))
    .when(info !== null, el => el.child(repoLabel(info, t)));
}

/** The name of a project for people: its path, or the folder's own name for "." and "..". */
export function projectName(rel, cwd) {
  if (!isTop(rel)) return rel;
  const parts = (cwd ?? "").split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1 - (rel === "." ? 0 : rel.split("/").length)] ?? rel;
}
