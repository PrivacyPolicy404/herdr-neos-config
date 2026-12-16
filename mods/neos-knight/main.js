import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list } from "gpui-base";
import { spaces, panes, focused, terminals, agents, exec, readTextFile, watchFolder, theme, settings, window, shared, setShared } from "herdr";
import { SHAPE, chip } from "./neos.js";
import { ROW, isTop, onScreen, projectName, projectRow, storeOf, sweep } from "./repos.js";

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
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  // The focused terminal's `agent.folder` label: the repo the agent in it last edited (claude/hooks/herdr-folder.sh).
  const folder = f?.terminal ? terminals().find(t => t.address === f.terminal)?.labels?.["agent.folder"] : null;
  return { cwd: folder || pane?.cwd || f?.cwd || space?.folder, on };
}
const key = () => JSON.stringify(location());
const under = (root, path) => `${/[\\/]$/.test(root) ? root : root + "/"}${path}`;
// The focused terminal, when it runs an agent: comments on diff lines go there.
const commentTarget = () => { const t = focused()?.terminal; return t && agents().some(a => a.address === t) ? t : null; };
// Reads write nothing under .git (no index refresh or lock, no fsmonitor cookie):
// the folder watch would see it, and every refresh would start the next one.
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const countLines = (text) => text ? text.split("\n").length - Number(text.endsWith("\n")) : 0;
const wideGlyph = /[\p{Ideographic}\p{Emoji_Presentation}\p{Extended_Pictographic}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6]/gu;

// Keep room for spacing marks and give wide glyphs at least two columns.
function displayColumns(text) {
  let columns = text.length;
  for (const glyph of text.match(wideGlyph) ?? []) {
    if (glyph.length === 1) columns++;
  }
  return columns;
}

// The diff was laid out for 11px text: 20px rows, 7px characters.
const rowHeight = size => Math.ceil(size * 1.8), charWidth = size => size * 0.64;

// Text draws a tab as nothing: pad each to the next 4-column stop.
const untab = (text) => text.replace(/[^\t]*\t/g, (s) => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 4 + 4));

// Numbers each diff line once, so a frame only draws the rows on screen.
function diffRows(lines) {
  let old = 0, next = 0;
  return lines.map((line) => {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (match) { old = +match[1]; next = +match[2]; return { kind: "@", text: line }; }
    const kind = line[0];
    if (kind === "-") return { kind, number: old++, text: untab(line.slice(1)) || " " };
    if (kind === "+") return { kind, number: next++, text: untab(line.slice(1)) || " " };
    if (kind === " ") { old++; return { kind, number: next++, text: untab(line.slice(1)) || " " }; }
    return { kind: "", text: line };
  });
}

export default class Changes extends View {
  init(_props, cx) {
    this.files = []; this.rows = []; this.longest = 0; this.gutterChars = 4; this.message = ""; this.handle = cx.focus_handle(); this.saved = new Map();
    this.input = InputState.new({ placeholder: "Commit message" });
    this.input.on("change", (_e, cx) => {
      const hadMessage = Boolean(this.message.trim());
      this.message = this.input.value();
      if (hadMessage !== Boolean(this.message.trim())) cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.commit(cx));
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.commentInput = InputState.new({ placeholder: "Comment for the agent" });
    this.commentInput.on("submit", (_e, cx) => this.sendComment(cx));
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
  }

  // Opens the comment field for one diff line.
  startComment(row, terminal, cx) {
    const project = this.context.project;
    this.comment = { row, path: this.open, sent: project && !isTop(project) ? `${project}/${this.open}` : this.open, terminal };
    this.commentInput.set_value("");
    this.commentInput.focus();
    cx.notify();
  }

  // Pastes `path:line comment` into the agent's terminal and presses Enter.
  sendComment(cx) {
    const c = this.comment, text = this.commentInput.value().trim();
    if (!c || !text) return;
    this.comment = null; this.note = null;
    cx.spawn(async cx => {
      const r = await exec("hc", ["send", c.terminal, `${c.sent}:${c.row.number} ${text}`], { timeout: 120000 }).catch(e => ({ code: 1, stderr: String(e) }));
      if (r.code !== 0) this.note = `Comment not sent: ${(r.stderr || r.stdout || "").trim()}`;
      cx.notify();
    });
    this.handle.focus();
    cx.notify();
  }

  // The Changes button in the tab bar (brave-neos) shows these counts too. Called
  // after a refresh, not in render: Herdr drops setShared made while rendering.
  share() {
    const add = this.files.reduce((n, f) => n + f.add, 0), del = this.files.reduce((n, f) => n + f.del, 0);
    if (add === this.sharedAdd && del === this.sharedDel) return;
    this.sharedAdd = add;
    this.sharedDel = del;
    setShared("changes.lines", { add, del });
  }

  // drawing: called from render, where Herdr refuses cx.notify(); that draw already shows the news.
  refreshIfDue(cx, drawing = false) {
    // A hidden panel doesn't render, so the timer notices another focused folder too.
    if (this.context && key() !== this.context.key) return this.refresh(cx);
    if (!drawing) this.take(cx);
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (active && context.store && onScreen("changes")) {
      // refresh() reads the project in use on its own.
      sweep(context.store, "changes", new Set([...context.expanded].filter(rel => rel !== context.project)), cx, () => this.context === context);
      if (context.version !== context.store.version) { context.version = context.store.version; if (!drawing) cx.notify(); }
    }
    if (!active || this.loading || this.busy) return;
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
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  // One visit to a folder: results from an earlier visit to the same folder are stale too.
  current(context) {
    return this.context === context && key() === context.key;
  }

  refresh(cx, force = false) {
    const { cwd, on } = location(), next = key();
    const moved = next !== this.context?.key, visiting = moved || this.context.fresh === true;
    if (moved) {
      this.leave();
      const saved = this.saved.get(next);
      // project: the repository whose diffs and commit field show. expanded: the open ones.
      this.enter({ key: next, cwd, on, store: cwd ? storeOf(cwd, on) : null, project: saved?.project ?? null, top: saved?.top ?? null, prefix: saved?.prefix ?? "",
        expanded: saved?.expanded ?? new Set(), drafts: saved?.drafts ?? new Map(), clean: saved?.clean ?? false }, null, saved?.closed ?? false);
    }
    this.context.fresh = false;
    // A load left behind in another folder (a slow git, a read that never ends) must not hold this one.
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading || this.busy) return;
    if (force || (context.catchUp && !context.dirtyAt)) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: force || visiting || context.catchUp,
      allowInactive: force || visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const project = context.project, at = project ? under(cwd, project) : cwd;
        const top = await exec("git", ["rev-parse", "--show-toplevel", "--show-prefix", "--show-cdup"], { cwd: at, on });
        if (!this.current(context)) return;
        const [root, prefix = "", up = ""] = top.stdout.split(/\r?\n/);
        if (project && (top.code !== 0 || prefix)) throw new Error("This folder is no longer a repository");
        if (top.code !== 0) { this.root = null; this.files = []; this.share(); this.setLines([]); this.open = null; this.error = "Not a git repository"; return; }
        if (!project) {
          context.project = context.top = up.replace(/\/$/, "") || ".";
          context.prefix = prefix;
          context.expanded.add(context.top);
        }
        if (!context.store.repos.has(context.project)) context.store.repos.set(context.project, {});
        const git = (args) => exec("git", [...READ, ...args], { cwd: root, on });
        this.watch(root, context, cx);
        const scan = await repoStatus(root, on, request, cx, () => this.context === context);
        if (!scan || !this.current(context)) return;
        const { status, started, pollAt, watchAt } = scan;
        context.lastStatus = started;
        context.pollAt = pollAt;
        context.watchAt = watchAt;
        // A failed scan still answers the edit that asked for it: retrying at once would spin.
        if (context.dirtyAt <= started) context.dirtyAt = 0;
        if (scan.error) throw scan.error;
        if (status.code !== 0) throw new Error(status.stderr);
        if (request.urgent && request.after > started) context.catchUp = true;
        const entries = status.stdout.split("\0").filter(Boolean), shown = entries.slice(0, 1000);
        const tracked = shown.some(entry => !entry.startsWith("??"));
        const hasHead = tracked && (await git(["rev-parse", "--verify", "HEAD"])).code === 0;
        const stats = {};
        const results = !tracked ? [] : hasHead ? [await git(["diff", "HEAD", "--numstat", "-z", "--no-renames"])] : [await git(["diff", "--cached", "--numstat", "-z", "--no-renames"]), await git(["diff", "--numstat", "-z", "--no-renames"])];
        for (const result of results) {
          if (result.code !== 0) throw new Error(result.stderr);
          for (const entry of result.stdout.split("\0")) {
            const [a, d, ...parts] = entry.split("\t");
            if (!parts.length) continue;
            const path = parts.join("\t"), old = stats[path] ?? { add: 0, del: 0 };
            stats[path] = { add: old.add + (Number(a) || 0), del: old.del + (Number(d) || 0), binary: a === "-" };
          }
        }
        const files = [];
        for (const entry of shown) {
          const xy = entry.slice(0, 2), path = entry.slice(3), fresh = xy === "??";
          const conflict = xy.includes("U") || xy === "AA" || xy === "DD";
          const s = conflict ? "U" : xy.includes("D") ? "D" : fresh || xy.includes("A") ? "A" : "M";
          const stat = stats[path] ?? { add: 0, del: 0 };
          files.push({ path, status: s, fresh, ...stat });
        }
        if (!this.current(context)) return;
        this.root = root; this.on = on; this.hasHead = hasHead; this.files = files; this.limited = entries.length > 1000; this.error = null;
        this.share();
        if (this.open && !files.some((f) => f.path === this.open)) { this.open = null; this.setLines([]); }
        // The first file's diff shows until you pick another.
        if (!this.open && !this.closed && files.length) this.open = files[0].path;
        if (this.open) {
          try { await this.load(this.open, context); }
          catch { if (this.current(context)) this.setLines(["Cannot preview this diff (too large or unreadable)"]); }
        }
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  async load(path, context) {
    const file = this.files.find((f) => f.path === path), root = this.root, on = this.on;
    if (!file) return;
    let lines;
    if (file.fresh || (!this.hasHead && file.status === "A")) {
      const text = await readTextFile(`${root}/${path}`, { on }).catch(() => null);
      if (text === null) lines = ["Cannot preview this file (binary, too large, or unreadable)"];
      else if (text.includes("\0")) lines = ["Binary file · no text diff"];
      else {
        file.add = countLines(text);
        lines = [`@@ -0,0 +1,${file.add} @@`, ...text.slice(0, 400000).replace(/\n$/, "").split("\n").slice(0, 1500).map(l => `+${l}`)];
      }
    } else {
      const r = await exec("git", [...READ, "diff", ...(this.hasHead ? ["HEAD"] : []), "--no-ext-diff", "--no-textconv", "--no-color", "--", path], { cwd: root, on });
      if (r.code !== 0) throw new Error(r.stderr);
      const all = r.stdout.replace(/\n$/, "").split("\n"), first = all.findIndex((l) => l.startsWith("@@"));
      lines = first < 0 ? [file.binary ? "Binary file changed" : "No text diff available"] : all.slice(first);
    }
    if (this.current(context) && this.open === path) this.setLines(lines.slice(0, 1500).map(line => line.length > 4000 ? line.slice(0, 4000) + "… (line truncated)" : line));
  }

  setLines(lines) {
    this.rows = diffRows(lines);
    this.longest = Math.max(0, ...this.rows.map(row => displayColumns(row.text)));
    this.gutterChars = Math.max(4, String(Math.max(0, ...this.rows.map(row => row.number ?? 0))).length);
  }

  leave() {
    const c = this.context;
    if (!c) return;
    c.watch?.pending?.cancel();
    if (c.project) c.drafts.set(c.project, this.message);
    this.saved.set(c.key, { project: c.project, top: c.top, prefix: c.prefix, expanded: c.expanded, drafts: c.drafts, clean: c.clean, closed: this.closed });
  }

  // A new context, so loads of the one before it are dropped.
  enter(context, open, closed) {
    this.context = { ...context, dirtyAt: 0, lastStatus: undefined, watch: null, catchUp: false, fresh: true };
    this.root = null; this.files = []; this.open = open; this.closed = closed;
    this.setLines([]); this.message = context.drafts.get(context.project) ?? ""; this.input.set_value(this.message);
    this.error = null; this.note = null; this.limited = false; this.comment = null; this.loading = false;
  }

  // Makes a repository the one whose diffs and commit field show.
  use(project, open, cx) {
    if (this.busy) return;
    this.leave();
    this.enter({ ...this.context, project }, open, false);
    this.context.expanded.add(project);
    this.refresh(cx);
    cx.notify();
  }

  toggle(project, cx) {
    const { expanded } = this.context;
    if (!expanded.has(project)) {
      if (project !== this.context.project) return this.use(project, null, cx);
      expanded.add(project);
    } else {
      expanded.delete(project);
      if (project === this.context.project) { this.open = null; this.closed = true; this.comment = null; this.setLines([]); }
    }
    cx.notify();
  }

  // Opens the diff of a file chosen in the Files panel.
  take(cx) {
    const ask = shared("neos-knight.open"), c = this.context;
    if (!ask || this.took === ask.at || !c?.store || this.busy || ask.cwd !== c.cwd || (ask.on ?? null) !== (c.on ?? null)) return;
    if (Date.now() - ask.at > 10000) { this.took = ask.at; return; }
    const inside = [...c.store.repos.keys()].filter(rel => !isTop(rel) && ask.path.startsWith(rel + "/")).sort((a, b) => b.length - a.length)[0];
    if (!inside && !c.top) return;
    this.took = ask.at;
    const project = inside ?? c.top, path = inside ? ask.path.slice(inside.length + 1) : c.prefix + ask.path;
    c.expanded.add(project);
    if (project !== c.project) this.use(project, path, cx);
    else if (this.open !== path) this.pick(path, cx);
  }

  /** The repositories to list, [path, info]: the one around the folder, then by name. */
  projects() {
    const c = this.context;
    if (!c?.store) return [];
    return [...c.store.repos].filter(([rel, r]) => (isTop(rel) ? rel === c.top : r.info || rel === c.project))
      .map(([rel, r]) => [rel, r.info ?? null]).sort(([a], [b]) => Number(isTop(b)) - Number(isTop(a)) || a.localeCompare(b));
  }

  pick(path, cx) {
    this.open = this.open === path ? null : path; this.setLines([]); this.note = null;
    this.closed = !this.open;
    const context = this.context;
    if (this.open) cx.spawn(async (cx) => {
      try { await this.load(path, context); }
      catch (e) { if (this.current(context) && this.open === path) this.note = `Cannot preview this diff (too large or unreadable): ${e}`; }
      cx.notify();
    });
    cx.notify();
  }

  commit(cx) {
    if (!this.message.trim() || !this.root || this.busy || this.loading || this.context?.key !== key()) return;
    const root = this.root, on = this.on, context = this.context, message = this.message.trim();
    this.busy = true; this.note = null;
    cx.spawn(async (cx) => {
      try {
        for (const args of [["add", "-A"], ["commit", "-m", message]]) {
          const r = await exec("git", args, { cwd: root, on });
          if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
        }
        context.drafts.delete(context.project);
        if (this.current(context)) { this.message = ""; this.input.set_value(""); }
      } catch (e) { if (this.current(context)) this.note = `Commit failed: ${e}`; }
      finally {
        this.busy = false;
        const repo = context.store?.repos.get(context.project);
        if (repo) Object.assign(repo, { dirty: true, freeAt: 0 });
        this.refresh(cx, true); cx.notify();
      }
    });
    cx.notify();
  }

  gutter(size) { return Math.ceil(this.gutterChars * charWidth(size)) + 2; }

  diffRow(row, t, size, target) {
    const { kind, number, text } = row, height = rowHeight(size);
    if (kind === "@") return div().w_full().px(12).h(height).flex_none().truncate().bg(t.raised).text_color(t.dim).child(text);
    return h_flex().w_full().h(height).flex_none().gap(10).when(kind === "+", (e) => e.bg(t.ansi2 + "18")).when(kind === "-", (e) => e.bg(t.ansi1 + "18")).when(this.comment?.row === row, (e) => e.bg(t.selected)).when(Boolean(target && number !== undefined), (e) => e.cursor_pointer())
      .child(div().w(this.gutter(size)).flex_none().text_right().text_color(this.comment?.row === row ? t.accent : t.dim).child(number === undefined ? "" : String(number)))
      .child(div().flex_1().min_w(0).truncate().child(text));
  }

  fileRow(f, project, t) {
    const parts = f.path.split("/"), name = parts.pop(), on = (project === null || project === this.context.project) && this.open === f.path;
    return h_flex().w_full().h(ROW).flex_none().pl(project === null ? 8 : 26).pr(8).gap(8).items_center().rounded(SHAPE.md).cursor_pointer().when(on, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
      .child(div().w(14).text_size(11).text_color(f.status === "A" ? t.ansi2 : f.status === "D" || f.status === "U" ? t.ansi1 : t.ansi3).child(f.status))
      .child(h_flex().flex_1().min_w(0).child(div().text_color(t.dim).truncate().child(parts.length ? parts.join("/") + "/" : "")).child(div().max_w(260).min_w(0).truncate().child(name)))
      .when(f.add > 0, (e) => e.child(div().text_size(11).text_color(t.ansi2).child(`+${f.add}`))).when(f.del > 0, (e) => e.child(div().text_size(11).text_color(t.ansi1).child(`−${f.del}`)));
  }

  // The list as plain rows; only the ones on screen become elements. many: one foldable row per
  // project, with its changed files under it; projects without changes stay behind one row.
  listRows(projects, many) {
    const c = this.context, rows = [], keys = new Set();
    const add = (key, row) => { while (keys.has(key)) key += "+"; keys.add(key); rows.push({ key, ...row }); };
    const active = rel => rel === c.project && Boolean(this.root);
    const count = (rel, info) => active(rel) ? this.files.length : info?.changes.length ?? 0;
    if (!many) { for (const f of this.files) add(`file:${f.path}`, { file: f, project: null }); return rows; }
    const project = ([rel, info]) => {
      const open = c.expanded.has(rel), n = count(rel, info);
      add(`project:${rel}`, { project: rel, head: true, open, info: { branch: "", ahead: 0, behind: 0, ...info, changes: { length: n } } });
      if (!open) return;
      if (active(rel)) for (const f of this.files) add(`file:${rel}:${f.path}`, { file: f, project: rel });
      else for (const [path, status] of (info?.changes ?? []).slice(0, 1000)) add(`file:${rel}:${path}`, { file: { path, status, add: 0, del: 0 }, project: rel });
      if (!n) add(`note:${rel}`, { note: rel === c.project && this.error ? this.error : rel === c.project && !this.root ? "Loading changes…" : "No uncommitted changes" });
    };
    const changed = projects.filter(([rel, info]) => count(rel, info) || c.expanded.has(rel)), clean = projects.filter(p => !changed.includes(p));
    changed.forEach(project);
    if (clean.length) add("clean", { clean: clean.length });
    if (c.clean) clean.forEach(project);
    return rows;
  }

  drawRow(row, t) {
    if (row.file) return this.fileRow(row.file, row.project, t);
    if (row.head) return projectRow({ name: projectName(row.project, this.context.cwd), open: row.open, active: row.project === this.context.project, info: row.info }, t);
    if (row.note) return div().w_full().h(ROW).flex_none().pl(26).py(5).text_size(12).text_color(t.dim).truncate().child(row.note);
    return h_flex().w_full().h(ROW).flex_none().px(8).gap(7).items_center().rounded(SHAPE.md).cursor_pointer().text_color(t.dim).text_size(12).hover(s => s.bg(t.hover))
      .child(svg(`mods/workspace-chrome/chevron-${this.context.clean ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim)).child(`${row.clean} without changes`);
  }

  pickRow(row, cx) {
    if (!row || row.note) return;
    if (row.clean) { this.context.clean = !this.context.clean; cx.notify(); }
    else if (row.head) this.toggle(row.project, cx);
    else if (row.project === null || row.project === this.context.project) this.pick(row.file.path, cx);
    else this.use(row.project, row.file.path, cx);
  }

  render(cx) {
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx, true);
    const t = theme(), size = settings().font_size, add = this.files.reduce((n, f) => n + f.add, 0), del = this.files.reduce((n, f) => n + f.del, 0);
    const c = this.context, projects = this.projects(), many = projects.some(([rel]) => !isTop(rel));
    const total = many ? projects.reduce((n, [rel, info]) => n + (rel === c.project && this.root ? this.files.length : info?.changes.length ?? 0), 0) : this.files.length;
    const rows = this.listRows(projects, many);
    const empty = c?.store && !c.store.found && !this.root ? "Looking for repositories…" : this.error || (this.loading ? "Loading changes…" : this.root ? "No uncommitted changes" : "No folder");
    const enabled = Boolean(this.message.trim() && this.root && !this.busy && !this.loading);
    return v_flex().id("changes").size_full().min_h(0).rounded(SHAPE.lg).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13).track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape" && this.comment) { this.comment = null; this.handle.focus(); cx.stop_propagation(); cx.notify(); }
        else if (e.key === "escape" && this.typing) { this.typing = false; this.handle.focus(); cx.stop_propagation(); cx.notify(); }
      })
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).pt(1).border_color(t.border)
        .child(div().font_semibold().child("Changes"))
        .child(chip(16).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(`${total} files`))
        .child(div().flex_1()).when(many, (e) => e.child(chip(16).text_size(10).text_color(t.muted).child(`${projects.length} projects`)))
        .when(!many, (e) => e.child(div().text_size(11).text_color(t.ansi2).child(`+${add}`)).child(div().text_size(11).text_color(t.ansi1).child(`−${del}`))))
      .child(div().flex_1().min_h(44).when(!many || Boolean(this.open), (e) => e.max_h(rows.length * ROW + 12)).relative().border_b(1).border_color(t.border)
        .when(!rows.length, (e) => e.child(div().p(14).text_color(t.dim).child(empty)))
        .when(rows.length > 0, (e) => e.child(div().absolute().inset_0().p(6).child(v_virtual_list("changes-list", rows.length, ROW, (i) => rows[i].key,
          // Without an id a row does not repaint when the pointer enters or leaves it.
          (range) => rows.slice(range.start, range.end).map((row) => this.drawRow(row, t).id(row.key))).size_full()
          .on_item_click((key, cx) => this.pickRow(rows.find((row) => row.key === key), cx))))
          .child(Scrollbar.vertical("changes-list").viewport_from_layout().absolute().inset_0())))
      .when(this.limited, el => el.child(div().px(12).py(4).text_size(11).text_color(t.dim).child("Showing the first 1,000 changed files")))
      .when(!many || Boolean(this.open), (e) => e.child(div().flex_1().min_h(0).relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(size)
        .child(div().id("changes-diff-x").size_full().overflow_x_scrollbar()
          .child(div().w_full().min_w(Math.max(300, this.longest * charWidth(size) + this.gutter(size) + 20)).h_full().child(v_virtual_list("changes-diff", this.rows.length, rowHeight(size), (i) => String(i),
            (range) => { const target = commentTarget(); return this.rows.slice(range.start, range.end).map((row) => this.diffRow(row, t, size, target)); }).size_full()
            .on_item_click((i, cx) => { const row = this.rows[i], target = commentTarget(); if (target && row?.number !== undefined) this.startComment(row, target, cx); }))))
        .child(Scrollbar.vertical("changes-diff").viewport_from_layout().absolute().inset_0())
        .when(!this.open && this.files.length > 0, (e) => e.child(div().absolute().top(6).px(12).text_size(11).text_color(t.dim).child("Select a file to view its changes")))))
      .when(Boolean(this.note), (e) => e.child(div().px(10).pb(8).text_size(11).text_color(t.ansi1).child(this.note)))
      .when(Boolean(this.comment), (e) => e.child(h_flex().flex_none().px(10).pt(10).gap(8).items_center().border_t(1).border_color(t.border)
        .child(div().max_w(160).truncate().text_size(11).text_color(t.dim).child(`${this.comment.path.split("/").pop()}:${this.comment.row.number}`))
        .child(div().id("comment").flex_1().min_w(0).h(32).px(10).flex().items_center().rounded(SHAPE.md).border_1().border_color(t.accent).cursor_text().on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(Input.new(this.commentInput).h_full().text_size(12).text_color(t.foreground)))))
      .child(h_flex().flex_none().p(10).gap(8).border_t(this.comment ? 0 : 1).border_color(t.border)
        .when(many && Boolean(c.project), (e) => e.child(chip(20).max_w(130).text_size(11).bg(t.raised).text_color(t.accent).child(div().min_w(0).truncate().child(projectName(c.project, c.cwd).split("/").pop()))))
        .child(div().id("commit-message").flex_1().min_w(0).h(32).px(10).flex().items_center().rounded(SHAPE.md).border_1().border_color(this.typing ? t.accent : t.border).cursor_text().on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(Input.new(this.input).h_full().text_size(12).text_color(t.foreground)))
        .child(div().id("commit").h(32).px(14).flex().items_center().rounded_full().bg(enabled ? t.solid : t.raised).text_color(enabled ? t.solid_foreground : t.dim).text_size(12).when(enabled, (e) => e.cursor_pointer()).on_click((_e, cx) => this.commit(cx)).child(this.busy ? "Committing…" : "Commit")));
  }
}
