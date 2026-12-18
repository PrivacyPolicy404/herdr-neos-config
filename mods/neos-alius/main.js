// The Files panel: a lazy tree of the focused pane's folder, files in tabs, rendered
// Markdown, search, and a right-click menu. props.file draws one document as a pane.
import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, Input, InputState, ScrollHandle, Scrollbar, TextView, v_virtual_list } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, window, props, run, notify, shared, setShared, checking } from "herdr";
import { ask, Menu } from "./menu.js";
import { cacheImage, cleanCache, download, downloadFolder, fileTypes, folderSize, listFiles, openOutside, reveal } from "./download.js";
import { goneIn, markColor, summary } from "./git.js";
import { fileIcon } from "./icons.js";
import { SHAPE, chip, tilde } from "./neos.js";
import { ROW, isTop, markOf, onScreen, repoLabel, storeOf, sweep, touch, under } from "./repos.js";
import { OPEN, basename, commonTypes, frontMatter, isDocument, isImage, isMarkdown, isSvg, lineRange, matches, rank, resolveLink, sections, sizeLabel } from "./util.js";

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const key = () => JSON.stringify(location());
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
// A folder over either of these asks before it downloads.
const LARGE = { size: 50 * 1024 * 1024, files: 5000 };
const PER_FOLDER = 500, TOTAL = 5000, SAVED = "neos-alius.tabs", PANES = "neos-alius.panes", TO_PANE = "neos-alius.to-pane", ZOOM = "neos-alius.zoom";

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Select-Object -First 502 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows" && !settings()?.wsl) return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 501 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

export default class Files extends View {
  init(_props, cx) {
    const p = props() ?? {};
    if (p.menu) { this.menu = new Menu(cx); return; }
    this.tabs = []; this.at = -1; this.query = ""; this.find = ""; this.hit = 0;
    this.docScroll = ScrollHandle.new();
    this.finder = InputState.new({ placeholder: "Find in document…" });
    this.finder.on("change", (_e, cx) => { this.find = this.finder.value(); this.hit = 0; this.jump(0); cx.notify(); });
    this.finder.on("submit", (_e, cx) => { this.jump(1); cx.notify(); });
    cx.timer.every(5000, cx => this.reload(cx));
    if (p.file) { this.paneOnly = true; this.open(p.file, p.on ?? null, cx); return; }
    this.search = InputState.new({ placeholder: "Search files…" });
    this.search.on("change", (_e, cx) => { this.query = this.search.value(); this.index(cx); this.lookUp(cx); cx.notify(); });
    this.search.on("focus", (_e, cx) => this.index(cx));
    this.search.on("submit", (_e, cx) => { const first = this.results?.paths[0]; if (first && this.searching) this.open(under(this.root, first), this.on, cx); });
    this.types = new Set(); this.common = []; this.results = null;
    if (!checking()) {
      cx.spawn(async () => { await cleanCache().catch(() => null); });
      const saved = shared(SAVED);
      if (Array.isArray(saved?.tabs)) for (const t of saved.tabs.slice(0, 30)) if (typeof t?.path === "string") this.tabs.push(this.tab(t.path, t.on ?? null, t.code === true));
    }
    this.saved = new Map();
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {}; this.git = summary([], new Map());
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
  }

  // drawing: called from render, where Herdr refuses cx.notify(); that draw already shows the news.
  refreshIfDue(cx, drawing = false) {
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (active && context.store && onScreen("files")) {
      sweep(context.store, "files", this.folders, cx, () => this.context === context);
      if (context.version !== context.store.version) {
        context.version = context.store.version;
        this.git = summary(context.top, context.store.repos);
        if (!drawing) cx.notify();
      }
    }
    this.countTypes(cx);
    if (!active || this.loading) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            touch(context.store, paths);
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  current(context) {
    return this.context === context && (key() === context.key || this.readingPane());
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const listed = await directory(path ? under(root, path) : root, on), entries = listed.filter(e => e.name !== ".git");
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    if (path && entries.length < listed.length && !context.store.repos.has(path)) context.store.repos.set(path, {});
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  // A document pane has no folder of its own: the tree stays where it was.
  readingPane() {
    const f = focused(), pane = f?.pane && panes().find(p => p.pane === f.pane);
    return Boolean(this.context && pane && pane.mod === "neos-alius" && this.context.space === f.space);
  }

  refresh(cx) {
    const keep = this.readingPane();
    const { cwd, on } = keep ? this.context : location(), next = keep ? this.context.key : key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        this.saved.set(this.context.key, { folders: this.folders });
        this.context.watch?.pending?.cancel();
      }
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on, dirtyAt: 0, space: focused()?.space, top: [], store: cwd ? storeOf(cwd, on) : null }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.pending = new Set(); this.marks = {}; this.files = null; this.error = null; this.limited = false;
      this.git = summary([], this.context.store?.repos ?? new Map());
      this.loading = false;
      this.results = null; this.common = [];
      if (this.searching) this.index(cx);
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || context.catchUp,
      allowInactive: visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        this.watch(cwd, context, cx);
        const dirtyAtListing = context.dirtyAt;
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel", "--show-prefix"], { cwd, on }).catch(() => null);
        if (!this.current(context)) return;
        const marks = {}, inside = [];
        let covered = dirtyAtListing;
        if (top?.code === 0) {
          const [root, prefix = ""] = top.stdout.split(/\r?\n/);
          const scan = await repoStatus(root, on, request, cx, () => this.context === context);
          if (!scan || !this.current(context)) return;
          const { status, started, pollAt, watchAt } = scan;
          context.lastStatus = started;
          context.pollAt = pollAt;
          context.watchAt = watchAt;
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const path = entry.slice(3).replace(/\/$/, ""), mark = markOf(entry.slice(0, 2));
            marks[under(root, path)] = mark;
            if (path.startsWith(prefix)) inside.push([path.slice(prefix.length), mark]);
          }
        } else {
          context.watchAt = Date.now();
        }
        if (!this.current(context)) return;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.marks = marks; this.error = null;
        context.top = inside; this.git = summary(inside, context.store.repos);
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  // ---- documents ----

  tab(path, on, code = false) { return { id: `${on ?? ""}:${path}`, path, on, code, text: null, error: null, editor: null }; }
  get doc() { return this.tabs[this.at] ?? null; }

  save() {
    if (!this.paneOnly && !checking()) setShared(SAVED, { tabs: this.tabs.map(({ path, on, code }) => ({ path, on, code })) });
  }

  // Opens the file of a clicked link (link.js). A request left from an earlier run is dropped.
  take(request, cx) {
    if (!request || this.took === request.at) return;
    this.took = request.at;
    cx.spawn(async cx => {
      await cx.sleep(1); // Past this draw.
      setShared(OPEN, null);
      if (Date.now() - request.at < 30000) this.open(request.path, request.on ?? null, cx, request.line);
    });
  }

  // Document panes by the token in their props, so "Open in a pane" adds a tab to one on screen.
  async openPane(path, on, cx) {
    const tab = spaces().find(s => s.active)?.tabs.find(c => c.active)?.id;
    const live = panes(), known = Object.entries(shared(PANES) ?? {}).filter(([, id]) => live.some(p => p.pane === id));
    const there = known.find(([, id]) => live.some(p => p.pane === id && p.tab === tab));
    if (there) {
      setShared(TO_PANE, { to: there[0], path, on, at: Date.now() });
      run("pane.focus", { pane: there[1] });
      return;
    }
    const token = `${Date.now()}`, before = new Set(live.map(p => p.pane));
    run("pane.split", { direction: "right", mod: "neos-alius", props: { file: path, on, token } });
    for (let n = 0; n < 40; n++) {
      const made = panes().find(p => p.mod === "neos-alius" && !before.has(p.pane));
      if (made) return setShared(PANES, { ...Object.fromEntries(known), [token]: made.pane });
      await cx.sleep(50);
    }
  }

  // A click focuses its pane first, so a pane without a token is the focused one.
  closePane() {
    const own = panes().filter(p => p.mod === "neos-alius"), token = props()?.token, f = focused();
    const id = (token && own.find(p => p.pane === shared(PANES)?.[token])?.pane) ?? own.find(p => p.pane === f?.pane)?.pane;
    if (id) return run("pane.close", { pane: id });
    const shown = own.filter(p => p.tab === f?.tab);
    if (shown.length === 1) run("pane.close", { pane: shown[0].pane });
    else notify({ title: "Click inside the pane, then close it", level: "info" });
  }

  zoom(tab) { return isImage(tab.path) && !tab.code ? tab.zoom ?? 1 : shared(ZOOM) ?? 1; }

  setZoom(tab, value, cx) {
    value = Math.round(Math.min(4, Math.max(0.5, value)) * 100) / 100;
    if (isImage(tab.path) && !tab.code) tab.zoom = value;
    else setShared(ZOOM, value);
    cx.notify();
  }

  goToLine(tab) {
    if (!tab.line || !tab.editor) return;
    tab.editor.set_selected_range(lineRange(tab.source, tab.line));
    tab.line = null;
  }

  open(path, on, cx, line = null) {
    let at = this.tabs.findIndex(t => t.path === path && t.on === on);
    if (at < 0) { this.tabs.push(this.tab(path, on)); at = this.tabs.length - 1; this.save(); }
    this.tabs[at].line = line;
    this.goToLine(this.tabs[at]);
    this.select(at, cx);
  }

  select(at, cx) {
    this.at = at;
    this.hit = 0;
    if (this.doc) this.load(this.doc, cx);
    cx.notify();
  }

  closeTab(tab, cx) {
    const i = this.tabs.indexOf(tab);
    if (i < 0) return;
    if (this.paneOnly && this.tabs.length === 1) return this.closePane();
    tab.editor?.release(); tab.editor = null;
    this.tabs.splice(i, 1);
    if (this.at > i || this.at >= this.tabs.length) this.at--;
    if (this.at >= 0) this.load(this.doc, cx);
    this.save();
    cx.notify();
  }

  load(tab, cx) {
    if (tab.loading) return;
    if (isImage(tab.path) && !tab.code) return this.loadImage(tab, cx);
    tab.loading = true;
    cx.spawn(async cx => {
      let text = null, error = null;
      try {
        text = await readTextFile(tab.path, { on: tab.on });
        if (text === null) error = "This file is no longer available";
        else if (text.includes("\0")) { text = null; error = "Binary file · no preview"; }
      } catch { error = "Cannot preview this file (binary, over 1 MB, or unreadable)"; }
      tab.loading = false;
      if (!this.tabs.includes(tab)) return;
      if (error && tab.text !== null && error.startsWith("Cannot preview")) return; // Keep the last good copy through a dropped connection.
      if (text === tab.source && error === tab.error) return;
      tab.source = text; tab.error = error;
      tab.cut = text !== null && text.length > 400000;
      tab.text = text === null ? null : frontMatter(tab.cut ? text.slice(0, 400000) : text);
      tab.parts = null;
      tab.editor?.release(); tab.editor = null;
      if (text !== null && !isMarkdown(tab.path)) this.edit(tab);
      else if (text !== null && tab.code) this.edit(tab);
      this.goToLine(tab);
      cx.notify();
    });
  }

  loadImage(tab, cx) {
    if (tab.image && Date.now() - tab.checked < 15000) return;
    tab.loading = true;
    cx.spawn(async cx => {
      let asset = null, error = null;
      try { asset = await cacheImage(tab.path, tab.on, tab.image); }
      catch (e) { error = String(e?.message ?? e); }
      tab.loading = false; tab.checked = Date.now();
      if (!this.tabs.includes(tab) || (error && tab.image) || (asset === tab.image && error === tab.error)) return;
      tab.image = asset; tab.error = error; tab.fit = null;
      cx.notify();
    });
  }

  // Agents rewrite documents while you read them; only the one on screen is re-read.
  reload(cx) {
    if (this.doc && window()?.active !== false && window()?.visible !== false && (this.paneOnly || onScreen("files"))) this.load(this.doc, cx);
  }

  edit(tab) {
    if (tab.editor || tab.source == null) return;
    const t = theme(), name = basename(tab.path), ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "txt";
    tab.editor = EditorState.new({ language: isMarkdown(name) ? "markdown" : LANG[ext] ?? ext, readonly: true, value: tab.cut ? tab.source.slice(0, 400000) : tab.source,
      syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6, heading: t.ansi4, link: t.ansi6, code: t.ansi2 } });
    tab.editor.set_soft_wrap(isMarkdown(name));
  }

  rendered(tab) { return isMarkdown(tab.path) && !tab.code; }

  hits() {
    const tab = this.doc;
    if (!tab || !this.finding || !this.find || tab.text === null) return [];
    const text = this.rendered(tab) ? tab.text : tab.source, id = `${tab.id}|${tab.code}|${this.find}`;
    if (this.found?.id !== id || this.found.text !== text) this.found = { id, text, list: matches(text, this.find) };
    return this.found.list;
  }

  jump(step) {
    const tab = this.doc, hits = this.hits();
    if (!hits.length) return;
    this.hit = (this.hit + step + hits.length) % hits.length;
    const hit = hits[this.hit];
    if (tab.editor && !this.rendered(tab)) tab.editor.set_selected_range(hit);
    else {
      const part = this.parts(tab).findLastIndex(p => p.start <= hit.start);
      if (part >= 0) this.docScroll.scroll_to_item(part);
    }
  }

  parts(tab) { return tab.parts ??= sections(tab.text); }

  follow(link, tab, cx) {
    const to = resolveLink(link, tab.path);
    if (to?.url) cx.open_url(to.url);
    else if (to?.path) this.open(to.path, tab.on, cx);
  }

  // ---- search, menu, downloads ----

  index(cx) {
    const context = this.context;
    if (!context?.cwd || context.indexing || (this.files && Date.now() - this.filesAt < 30000)) return;
    context.indexing = true;
    cx.spawn(async cx => {
      try {
        const pause = async () => { await cx.sleep(1); return this.context === context; };
        const files = await listFiles(context.cwd, context.on, this.insideRepos(context), pause);
        if (this.context !== context) return;
        this.files = files; this.filesAt = Date.now(); this.filesError = null;
        this.lookUp(cx);
        this.common = await commonTypes(files, pause);
      } catch (e) { if (this.context === context) { this.files = []; this.filesAt = 0; this.filesError = String(e); } }
      finally { context.indexing = false; cx.notify(); }
    });
  }

  // Fills the type pills once per visit to a folder, after its repositories are known.
  countTypes(cx) {
    const context = this.context, { store } = context;
    if (context.counted || this.doc || this.common.length || !store?.found || (store.task && !store.task.is_done()) || window()?.active === false || !onScreen("files")) return;
    context.counted = true;
    cx.spawn(async cx => {
      const found = await fileTypes(context.cwd, context.on, this.insideRepos(context));
      if (this.context !== context || this.common.length || !found.length) return;
      this.common = found;
      cx.notify();
    });
  }

  insideRepos(context) { return [...context.store?.repos ?? []].filter(([rel, repo]) => repo.info && !isTop(rel)).map(([rel]) => rel); }

  get searching() { return Boolean(this.query.trim()) || this.types.size > 0; }

  // Finds the results in a task, a slice at a time, so no draw waits for a long list.
  lookUp(cx) {
    const run = this.looking = (this.looking ?? 0) + 1, files = this.files;
    if (!files || !this.searching) { this.results = null; return; }
    cx.spawn(async cx => {
      await cx.sleep(30); // Joins the letters typed together.
      if (this.looking !== run) return;
      const found = await rank(files, this.query, this.types, path => this.git.files.get(path) !== "D", async () => { await cx.sleep(1); return this.looking === run; });
      if (!found || this.looking !== run) return;
      this.results = found;
      cx.notify();
    });
  }

  popup(path, on, dir, cx) {
    cx.spawn(async cx => {
      const action = await ask([
        ...(dir ? [{ label: "Download to this computer", icon: "workspace-chrome/archive", action: "folder" }] : [
          { label: "Download to this computer", icon: "workspace-chrome/archive", action: "download" },
          { label: "Open in a pane", icon: "workspace-chrome/panel-right", action: "pane" },
          { label: "Open in a tab", icon: "workspace-chrome/square", action: "tab" },
          ...(isDocument(path) ? [{ label: "Open in its default app", icon: "workspace-chrome/monitor", action: "outside" }] : []),
          { label: "Copy contents", icon: "workspace-chrome/file-text", action: "content" },
        ]),
        { label: "Copy path", icon: "workspace-chrome/layers", action: "path" },
      ], cx);
      if (action) await this.act(action, path, on, cx);
    });
  }

  async act(action, path, on, cx) {
    try {
      if (action === "download") {
        this.say(`Downloading ${basename(path)}…`, cx);
        const to = await download(path, on, part => this.say(`Downloading ${basename(path)}… ${Math.round(part * 100)}%`, cx));
        this.say(`Downloaded: ${basename(to)}`, cx, to);
      } else if (action === "folder") {
        this.say(`Checking ${basename(path)}…`, cx);
        const found = await folderSize(path, on);
        if (!found || found.size > LARGE.size || found.files > LARGE.files) {
          this.say(null, cx);
          const go = await ask([{ label: "Download anyway", icon: "workspace-chrome/archive", action: "go" }, { label: "Cancel", icon: "workspace-chrome/x", action: null }], cx,
            `${found ? `Large folder: ${sizeLabel(found.size)} in ${String(found.files).replace(/\B(?=(\d{3})+$)/g, ",")} files.` : "Could not tell how large this folder is."} It may take several minutes.`);
          if (go !== "go") return;
        }
        this.say(`Packing ${basename(path)}…`, cx);
        const { to, skipped } = await downloadFolder(path, on, part => this.say(`Downloading ${basename(path)}… ${Math.round(part * 100)}%`, cx));
        this.say(`Downloaded: ${basename(to)}${skipped.length ? ` (without ${skipped.join(", ")})` : ""}`, cx, to);
      } else if (action === "outside") {
        this.say(`Opening ${basename(path)}…`, cx);
        const to = await openOutside(path, on, part => this.say(`Downloading ${basename(path)}… ${Math.round(part * 100)}%`, cx));
        this.say(to ? `Downloaded: ${basename(to)}` : null, cx, to);
      } else if (action === "pane") await this.openPane(path, on, cx);
      else if (action === "tab") run("tab.new", { name: basename(path), mod: "neos-alius", props: { file: path, on } });
      else if (action === "path") { cx.write_to_clipboard(path); this.say("Path copied", cx); }
      else if (action === "content") {
        const text = await readTextFile(path, { on });
        if (text === null) throw new Error("This file is no longer available");
        cx.write_to_clipboard(text); this.say("Contents copied", cx);
      }
    } catch (e) {
      this.say(null, cx);
      notify({ title: `Could not finish: ${basename(path)}`, body: String(e?.message ?? e), level: "error" });
    }
  }

  say(text, cx, file = null) { this.status = text && { text, file, until: Date.now() + (file ? 20000 : 4000) }; cx.notify(); }

  // The tree as plain rows; only the ones on screen become elements.
  rows(prefix, depth, out) {
    if (out.length >= TOTAL || depth > 40) return out;
    const entries = this.entries.get(prefix) ?? [], start = prefix ? `${prefix}/` : "";
    for (const entry of entries) {
      if (out.length >= TOTAL) break;
      const path = start + entry.name;
      out.push({ key: `file-${path}`, path, name: entry.name, dir: entry.dir, depth });
      if (entry.dir && this.folders.has(path)) this.rows(path, depth + 1, out);
    }
    if (this.git.gone.length && this.entries.has(prefix)) for (const { name, count } of goneIn(this.git.gone, prefix, new Set(entries.map(e => e.name)))) {
      if (out.length >= TOTAL) break;
      out.push({ key: `gone-${start}${name}`, path: start + name, name, gone: true, count, depth });
    }
    return out;
  }

  // ---- drawing ----

  // Shows a changed file's diff in the Changes panel (neos-knight). path: relative to the folder, or null.
  showChange(path) {
    if (path) setShared("neos-knight.open", { path, cwd: this.root, on: this.on ?? null, at: Date.now() });
    run("layout.select", { stack: "panel-body", child: "changes" });
  }

  treeRow({ path, name, dir, gone, count, depth }, t) {
    const row = h_flex().w_full().h(ROW).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(SHAPE.md);
    if (gone) return row.text_color(t.ansi1).when(!count, el => el.cursor_pointer().hover(s => s.bg(t.hover)))
      .child(div().w(12).flex_none())
      .child(count ? svg("mods/files/folder.svg").size(14).flex_none().text_color(t.muted) : fileIcon(name, t))
      .child(div().flex_1().min_w(0).truncate().line_through().child(name))
      .when(count > 1, el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(`${count} files`)))
      .child(this.letter("D", t));
    const mark = (dir ? this.git.folders.get(path) : null) ?? this.git.files.get(path), repo = dir ? this.context?.store?.repos.get(path)?.info : null;
    return row.cursor_pointer().hover(s => s.bg(t.hover))
      .child(dir ? svg(`mods/files/chevron-${this.folders.has(path) ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
      .child(dir ? svg("mods/files/folder.svg").size(14).flex_none().text_color(t.muted) : fileIcon(name, t))
      .child(div().flex_1().min_w(0).truncate().when(Boolean(mark), el => el.text_color(markColor(mark, t))).child(name))
      .when(Boolean(repo), el => el.child(repoLabel(repo, t)))
      .when(Boolean(mark && !repo), el => el.child(dir ? div().size(6).flex_none().rounded_full().bg(markColor(mark, t)) : this.letter(mark, t)));
  }

  foundRow({ path }, t) {
    const mark = this.git.files.get(path), at = path.lastIndexOf("/");
    return h_flex().w_full().h(ROW).flex_none().px(8).gap(7).items_center().rounded(SHAPE.md).cursor_pointer().hover(s => s.bg(t.hover))
      .child(fileIcon(path, t))
      .child(div().flex_none().max_w("70%").truncate().when(Boolean(mark), el => el.text_color(markColor(mark, t))).child(basename(path)))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(at > 0 ? path.slice(0, at) : ""))
      .when(Boolean(mark), el => el.child(this.letter(mark, t)));
  }

  pickRow(row, cx) {
    if (!row) return;
    if (row.gone) { if (!row.count) this.showChange(row.path); }
    else if (row.dir) this.toggle(row.path, cx);
    else this.open(under(this.root, row.path), this.on, cx);
  }

  letter(mark, t) { return div().flex_none().text_size(11).text_color(markColor(mark, t)).child(mark); }

  button(id, icon, on, action, t) {
    return div().id(id).flex_none().p(6).rounded_full().cursor_pointer().when(on, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
      .on_click((_e, cx) => { action(cx); cx.notify(); })
      .child(svg(`mods/workspace-chrome/${icon}.svg`).size(14).text_color(on ? t.foreground : t.muted));
  }

  strip(t) {
    const tab = (id, label, on, select, icon = null) => h_flex().id(id).h(26).flex_none().max_w(190).px(11).gap(6).items_center().rounded_full().cursor_pointer()
      .text_color(on ? t.foreground : t.muted).when(on, el => el.bg(t.selected)).when(!on, el => el.hover(s => s.bg(t.hover)))
      .on_click((_e, cx) => select(cx)).when(icon !== null, el => el.child(icon)).child(div().min_w(0).truncate().child(label));
    const name = x => this.tabs.some(o => o !== x && basename(o.path) === basename(x.path)) ? x.path.split(/[\\/]/).slice(-2).join("/") : basename(x.path);
    return h_flex().id("files-strip").h(42).flex_none().pt(1).px(8).gap(3).items_center().overflow_x_scroll().border_b(1).border_color(t.border).text_size(12.5)
      .when(!this.paneOnly, el => el.child(tab("files-tree", "Files", this.at < 0, cx => this.select(-1, cx))))
      .children(this.tabs.map((x, i) => tab(`files-tab-${x.id}`, name(x), this.at === i, cx => this.select(i, cx), fileIcon(x.path, t))
        .on_mouse_down("middle", (_e, cx) => this.closeTab(x, cx))
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.popup(x.path, x.on, false, cx); })
        .child(div().id(`files-close-${x.id}`).flex_none().rounded_full().p(3).hover(s => s.bg(t.border))
          .on_click((_e, cx) => { cx.stop_propagation(); this.closeTab(x, cx); })
          .child(svg("mods/workspace-chrome/x.svg").size(10).text_color(t.dim)))))
      .when(this.paneOnly === true, el => el.child(div().flex_1()).child(this.button("files-close-pane", "x", false, () => this.closePane(), t)));
  }

  field(state, t) {
    return h_flex().flex_1().min_w(0).h(28).px(10).gap(7).items_center().rounded(SHAPE.md).border_1().border_color(t.border)
      .child(svg("mods/workspace-chrome/search.svg").size(13).flex_none().text_color(t.dim))
      .child(Input.new(state).flex_1().h_full().text_size(12.5).text_color(t.foreground));
  }

  tree(t) {
    const searching = this.searching, notes = [];
    const rows = searching ? (this.results?.paths ?? []).map(path => ({ key: `file-${path}`, path })) : this.rows("", 0, []);
    if (searching) {
      if (this.filesError) notes.push(this.filesError);
      else if (!this.files || !this.results) notes.push("Searching…");
      else if (!rows.length) notes.push("No matches");
      if (this.files?.cut) notes.push("Too many files to search them all: open a smaller folder for the rest");
      if (this.results?.more) notes.push(`Showing the first ${rows.length} files: narrow the search`);
    } else {
      if (this.error || !this.entries.get("")?.length) notes.push(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder"));
      if (this.limited) notes.push("File list limited to 500 entries per folder and 5,000 total");
    }
    const id = searching ? "files-results" : "files-tree-list", at = key => rows.find(r => r.key === key);
    const types = [...new Set(["md", ...this.types, ...this.common.map(([ext]) => ext)])];
    return v_flex().flex_1().min_h(0)
      .child(h_flex().flex_none().px(8).pt(8).child(this.field(this.search, t)))
      .child(h_flex().id("files-types").flex_none().px(8).pt(6).gap(2).overflow_x_scroll().children(types.map(ext => {
        const on = this.types.has(ext);
        return div().id(`files-type-${ext}`).flex_none().px(9).py(3).rounded_full().text_size(11.5).cursor_pointer().text_color(on ? t.foreground : t.muted)
          .when(on, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
          .on_click((_e, cx) => { if (!this.types.delete(ext)) this.types.add(ext); this.index(cx); this.lookUp(cx); cx.notify(); }).child(`.${ext}`);
      })))
      .child(div().flex_none().px(14).pt(7).text_size(11.5).text_color(t.dim).truncate().child(`${this.on ? this.on + " · " : ""}${tilde(this.root)}`))
      .children(notes.map(text => div().flex_none().px(14).pt(8).text_size(12).text_color(t.dim).child(text)))
      .child(div().flex_1().min_h(0).relative().when(rows.length > 0, el => el
        .child(div().size_full().p(6).child(v_virtual_list(id, rows.length, ROW, i => rows[i].key,
          range => rows.slice(range.start, range.end).map(row => (searching ? this.foundRow(row, t) : this.treeRow(row, t)).id(row.key))).size_full()
          .on_item_click((key, cx) => this.pickRow(at(key), cx))
          .on_item_secondary_click((key, _e, cx) => { const row = at(key); if (row && !row.gone) this.popup(under(this.root, row.path), this.on, row.dir === true, cx); })))
        .child(Scrollbar.vertical(id).viewport_from_layout().absolute().inset_0())));
  }

  document(tab, t) {
    const md = isMarkdown(tab.path), hits = this.hits(), font = settings(), zoom = this.zoom(tab);
    const inTree = !this.paneOnly && tab.on === this.on && this.root, base = this.root ? under(this.root, "") : "";
    const rel = inTree && tab.path.startsWith(base) ? tab.path.slice(base.length) : null, changed = Boolean(inTree && (this.marks[tab.path] || this.git.files.has(rel)));
    const pill = (id, label, action) => div().id(id).flex_none().px(11).py(5).rounded_full().border_1().border_color(t.border).text_size(12).cursor_pointer()
      .text_color(t.foreground).hover(s => s.bg(t.hover)).on_click((_e, cx) => cx.spawn(cx => this.act(action, tab.path, tab.on, cx))).child(label);
    let body;
    if (isImage(tab.path) && !tab.code && tab.image) body = h_flex().id(`files-image-${tab.id}`).flex_1().min_h(0).w_full().p(12)
      .when(zoom === 1 || !tab.fit, el => el.items_center().justify_center().overflow_hidden()
        .child(div().id(`files-fit-${tab.id}`).max_w_full().max_h_full().on_size_change(size => { tab.fit = { width: size.width / font.zoom, height: size.height / font.zoom }; })
          .child(image(tab.image).max_w_full().max_h_full())))
      .when(Boolean(zoom !== 1 && tab.fit), el => el.items_start().overflow_scroll()
        .child(image(tab.image).flex_none().w(tab.fit.width * zoom).h(tab.fit.height * zoom)));
    else if (tab.text === null) body = v_flex().flex_1().p(14).gap(10).text_color(t.dim).child(tab.error || "Loading file…")
      .when(Boolean(tab.error) && !tab.error.includes("no longer"), el => el.child(h_flex().gap(8)
        .when(isDocument(tab.path), el => el.child(pill("files-outside", "Open in its default app", "outside")))
        .child(pill("files-save", "Download", "download"))));
    else if (!this.rendered(tab)) body = tab.editor ? Editor.new(tab.editor).font_family(font.font_family).text_size(font.font_size * zoom).flex_1().min_h(0) : div().flex_1();
    else {
      const view = (id, text) => TextView.markdown(id, text).text_size(13 * zoom).selectable(true).on_link_click((url, cx) => this.follow(url, tab, cx));
      // scrollable(true) takes the wheel before the zoom layer while it can scroll; a plain area does not.
      // A long text still uses it, because it draws only what shows.
      const area = (id, build) => v_flex().relative().flex_1().min_h(0).w_full()
        .child(build(v_flex().id(id).size_full().overflow_y_scroll().px(16).py(8)))
        .child(Scrollbar.vertical(id).absolute().inset_0());
      if (!hits.length) body = tab.text.length > 150000
        ? div().flex_1().min_h(0).w_full().pl(16).pr(4).py(8).child(view(`files-doc-${tab.id}`, tab.text).scrollable(true).size_full())
        : area(`files-page-${tab.id}`, el => el.child(div().flex_none().w_full().child(view(`files-doc-${tab.id}`, tab.text))));
      else {
        const parts = this.parts(tab), current = hits[this.hit];
        body = area(`files-found-${tab.id}`, el => el.track_scroll(this.docScroll).gap(10)
          .children(parts.map((p, i) => {
            let el = view(`files-part-${i}-${tab.id}`, p.text);
            for (const h of hits) if (h.start >= p.start && h.end <= p.start + p.text.length) el = el.highlight_range(h.start - p.start, h.end - p.start, h === current ? t.accent : t.selection);
            return div().flex_none().w_full().child(el);
          })));
      }
    }
    const wheel = (e, cx) => {
      if (!e.modifiers.control && !e.modifiers.platform) return;
      cx.stop_propagation();
      this.setZoom(tab, this.zoom(tab) * Math.exp(Math.max(-0.2, Math.min(0.2, e.delta.y * 0.002))), cx);
    };
    return v_flex().flex_1().min_h(0)
      .child(h_flex().id("files-bar").on_scroll_wheel(wheel).flex_none().h(34).px(8).gap(3).items_center()
        .child(div().flex_1().min_w(0).truncate().px(6).text_size(11.5).text_color(t.dim).child(`${tab.on ? tab.on + " · " : ""}${rel ?? tilde(tab.path)}`))
        .when(changed, el => el.child(chip(18).id("files-changes").cursor_pointer()
          .text_size(11).text_color(t.blocked).hover(s => s.bg(t.hover)).on_click(() => this.showChange(rel)).child("Changes →")))
        .when(md || isSvg(tab.path), el => el.child(div().id("files-mode").flex_none().px(9).py(4).rounded_full().text_size(11.5).cursor_pointer().text_color(t.muted).hover(s => s.bg(t.hover))
          .on_click((_e, cx) => { tab.code = !tab.code; tab.error = null; if (tab.code) this.edit(tab); if (!md) this.load(tab, cx); this.hit = 0; this.save(); cx.notify(); }).child(tab.code ? "Preview" : "Source")))
        .when(tab.text !== null || Boolean(tab.image), el => el
          .child(this.button("files-smaller", "minus", false, cx => this.setZoom(tab, zoom / 1.1, cx), t))
          .when(zoom !== 1, el => el.child(div().id("files-zoom").flex_none().px(5).py(4).rounded_full().text_size(11.5).cursor_pointer().text_color(t.muted).hover(s => s.bg(t.hover))
            .on_click((_e, cx) => this.setZoom(tab, 1, cx)).child(`${Math.round(zoom * 100)}%`)))
          .child(this.button("files-larger", "plus", false, cx => this.setZoom(tab, zoom * 1.1, cx), t)))
        .child(this.button("files-find", "search", this.finding === true, () => { this.finding = !this.finding; if (this.finding) this.finder.focus(); else this.finder.blur(); }, t))
        .when(!this.paneOnly, el => el.child(this.button("files-pane", "panel-right", false, cx => cx.spawn(cx => this.act("pane", tab.path, tab.on, cx)), t)))
        .child(this.button("files-down", "archive", false, cx => cx.spawn(cx => this.act("download", tab.path, tab.on, cx)), t)))
      .when(this.finding === true, el => el.child(h_flex().flex_none().px(8).pb(6).gap(4).items_center().child(this.field(this.finder, t))
        .child(div().flex_none().px(4).text_size(11.5).text_color(t.dim).child(this.find ? (hits.length ? `${this.hit + 1}/${hits.length}` : "0") : ""))
        .child(this.button("files-prev", "chevron-left", false, () => this.jump(-1), t))
        .child(this.button("files-next", "chevron-right", false, () => this.jump(1), t))))
      // Painted last, so Ctrl+wheel reaches this layer before the document under it.
      .child(v_flex().relative().flex_1().min_h(0).w_full().child(body)
        .child(div().id("files-wheel").absolute().inset_0().on_scroll_wheel(wheel)))
      .when(tab.cut === true, el => el.child(div().flex_none().px(14).py(6).text_size(11.5).text_color(t.dim).child("Long file: showing the first 400,000 characters")));
  }

  render(cx) {
    if (this.menu) return this.menu.render(cx);
    if (this.paneOnly) {
      const request = shared(TO_PANE);
      if (request && request.to === props()?.token && this.took !== request.at) {
        this.took = request.at;
        if (Date.now() - request.at < 30000) cx.spawn(async cx => { await cx.sleep(1); this.open(request.path, request.on ?? null, cx); });
      }
    } else {
      this.take(shared(OPEN), cx);
      if (!this.readingPane() && key() !== this.context?.key) this.refresh(cx);
      else this.refreshIfDue(cx, true);
    }
    const t = theme(), bare = this.paneOnly || props()?.bare === true, tab = this.doc;
    const status = this.status && this.status.until > Date.now() ? this.status : null;
    return v_flex().id("neos-alius").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(SHAPE.lg).bg(t.background).border_1().border_color(t.border))
      .when(this.paneOnly === true, el => el.bg(t.background))
      .child(this.strip(t))
      .child(tab ? this.document(tab, t) : this.paneOnly ? div().flex_1() : this.tree(t))
      .when(Boolean(status), el => el.child(h_flex().flex_none().px(14).py(8).gap(8).items_center().border_t(1).border_color(t.border).text_size(12)
        .child(div().flex_1().min_w(0).truncate().child(status.text))
        .when(Boolean(status.file), el => el.child(div().id("files-reveal").flex_none().cursor_pointer().text_color(t.accent)
          .on_click((_e, cx) => cx.spawn(async () => { await reveal(status.file).catch(() => null); })).child("Show in folder")))));
  }

  close() {
    if (this.menu) return this.menu.finish(null);
    this.context?.watch?.pending?.cancel();
    for (const tab of this.tabs) tab.editor?.release();
  }
}
