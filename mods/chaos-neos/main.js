import { View, div, svg, PathBuilder } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, v_virtual_list } from "gpui-base";
import { spaces, panes, focused, terminals, exec, watchFolder, theme, window } from "herdr";
import { MONO, duration, SHAPE, chip } from "./neos.js";
import { parseLog, layout } from "./lanes.js";
import { ROW as LINE, isTop, onScreen, projectRow, storeOf, sweep } from "./repos.js";

// The focused terminal's `agent.folder` label first, then the pane's cwd, then the space folder.
function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  const folder = f?.terminal ? terminals().find(t => t.address === f.terminal)?.labels?.["agent.folder"] : null;
  return { cwd: folder || pane?.cwd || f?.cwd || space?.folder, on };
}
const key = () => JSON.stringify(location());
const under = (root, path) => `${/[\\/]$/.test(root) ? root : root + "/"}${path}`;
// The project around the folder; the ones inside go by their path.
const HERE = "";

// Git reads that write nothing under .git.
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "log.showSignature=false"];
const FORMAT = "--format=%H%x1f%P%x1f%D%x1f%s%x1f%ct%x1f%an%x1e";
const LIMIT = 300, ROW = 24, LANE = 12, FILE = 18, FILES = 40, POLL = 15000;
// Lane colors, by lane index, as theme() keys.
const LANES = ["ansi4", "ansi2", "ansi5", "ansi3", "ansi6", "ansi1"];
const PILL = { head: "accent", local: "ansi2", remote: "ansi4", tag: "ansi3" };
// A ref change: HEAD, a worktree's HEAD, packed-refs, anything under refs/.
const REF_PATH = /\/(HEAD|packed-refs)$|\/refs\//;

const stamp = (ms) => {
  const d = new Date(ms), p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

// `git show --numstat` lines as { path, add, del }; add and del are null for a binary file.
const parseNumstat = (text) => text.split("\n").filter(Boolean).map((line) => {
  const [a, d, ...rest] = line.split("\t");
  return { path: rest.join("\t"), add: a === "-" ? null : Number(a), del: d === "-" ? null : Number(d) };
});

export default class Graph extends View {
  init(_props, cx) {
    this.scope = localStorage.getItem("scope") === "current" ? "current" : "all";
    this.remotes = localStorage.getItem("remotes") !== "false";
    this.saved = new Map();
    this.visit(cx);
    cx.timer.every(1000, (cx) => this.tick(cx));
  }

  // Follows the focused folder. While the panel shows, reads the open graphs that are due:
  // a remote repo or one without a watch every 15 s.
  tick(cx) {
    if (key() !== this.ctx?.key) return this.visit(cx);
    const ctx = this.ctx;
    if (!window()?.active || !onScreen("graph")) return;
    if (ctx.store) {
      sweep(ctx.store, "graph", new Set(), cx, () => this.ctx === ctx);
      if (ctx.version !== ctx.store.version) { ctx.version = ctx.store.version; cx.notify(); }
    }
    for (const rel of ctx.expanded) {
      const g = this.graph(rel);
      if (!g.loading && (g.stale || (!g.watching && Date.now() >= (g.pollAt ?? 0)))) this.load(rel, cx);
    }
  }

  visit(cx) {
    const { cwd, on } = location(), k = key();
    for (const g of this.ctx?.graphs.values() ?? []) g.watch?.cancel();
    if (this.ctx) this.saved.set(this.ctx.key, { expanded: this.ctx.expanded });
    this.ctx = { key: k, cwd, on, store: cwd ? storeOf(cwd, on) : null, graphs: new Map(), expanded: this.saved.get(k)?.expanded ?? new Set([HERE]) };
    if (cwd) for (const rel of new Set([HERE, ...this.ctx.expanded])) this.load(rel, cx);
  }

  // One project's history: commits, lanes, and the commits shown with their files.
  graph(rel) {
    const { graphs } = this.ctx;
    if (!graphs.has(rel)) graphs.set(rel, { commits: [], width: 1, open: new Map(), branch: null, error: null, name: null, loading: false, run: 0 });
    return graphs.get(rel);
  }

  fold(rel, cx) {
    const { expanded } = this.ctx;
    if (expanded.delete(rel)) this.graph(rel).watch?.cancel();
    else { expanded.add(rel); this.load(rel, cx); }
    cx.notify();
  }

  reload(cx) { for (const rel of this.ctx.expanded) this.load(rel, cx); }

  setScope(scope, cx) {
    this.scope = scope; localStorage.setItem("scope", scope);
    this.reload(cx);
  }

  toggleRemotes(cx) {
    this.remotes = !this.remotes; localStorage.setItem("remotes", String(this.remotes));
    this.reload(cx);
  }

  logArgs() {
    const remotes = this.remotes ? ["--remotes"] : [];
    const revs = this.scope === "all" ? ["HEAD", "--branches", "--tags", ...remotes] : ["HEAD"];
    return ["log", "--topo-order", "-n", String(LIMIT), "--no-color", "--decorate=full",
      ...(this.remotes ? [] : ["--decorate-refs-exclude=refs/remotes"]), FORMAT, ...revs, "--"];
  }

  load(rel, cx) {
    const ctx = this.ctx, { on } = ctx, cwd = rel ? under(ctx.cwd, rel) : ctx.cwd, g = this.graph(rel), run = ++g.run;
    g.pollAt = Date.now() + POLL;
    g.loading = true; g.stale = false;
    const current = () => this.ctx === ctx && g.run === run;
    cx.spawn(async (cx) => {
      try {
        const git = (args) => exec("git", [...READ, ...args], { cwd, on });
        const dir = await git(["rev-parse", "--path-format=absolute", "--git-common-dir", "--show-toplevel"]);
        if (!current()) return;
        if (dir.code !== 0) { g.commits = []; g.branch = null; g.error = "Not a git repository"; return; }
        const [common, top = ""] = dir.stdout.split(/\r?\n/);
        g.name = top.split("/").pop() || null;
        if (!on) this.watch(common, g, rel, ctx, cx);
        const [branch, log] = await Promise.all([git(["branch", "--show-current"]), git(this.logArgs())]);
        if (!current()) return;
        if (log.code !== 0) {
          g.commits = []; g.branch = branch.stdout.trim() || null;
          g.error = /unknown revision|does not have any commits/.test(log.stderr) ? "No commits yet" : log.stderr.trim();
          return;
        }
        const name = branch.stdout.trim();
        if (g.log === log.stdout && g.name0 === name) return;
        g.log = log.stdout; g.name0 = name;
        const commits = parseLog(log.stdout);
        g.width = layout(commits);
        g.commits = commits;
        const detached = commits.find((c) => c.refs.some((r) => r.kind === "head"));
        g.branch = name || (detached ? detached.hash.slice(0, 7) : "detached");
        g.error = commits.length ? null : "No commits";
        for (const hash of g.open.keys()) if (!commits.some((c) => c.hash === hash)) g.open.delete(hash);
      } catch (e) {
        if (current()) g.error = String(e);
      } finally {
        if (current()) { g.loading = false; cx.notify(); }
      }
    });
  }

  // Re-reads when HEAD or a ref changes under the repo's common git dir (it holds every worktree's HEAD too).
  watch(dir, g, rel, ctx, cx) {
    if (g.watching === dir) return;
    g.watching = dir;
    cx.spawn(async (cx) => {
      try {
        while (this.ctx === ctx && ctx.expanded.has(rel)) {
          g.watch = watchFolder(dir);
          const paths = await g.watch;
          if (this.ctx !== ctx) return;
          if (paths.some((p) => p === dir || REF_PATH.test(p.replace(/\\/g, "/")))) {
            await cx.sleep(150);
            if (this.ctx === ctx) g.stale = true;
          }
        }
        g.watching = null;
      } catch {
        if (this.ctx === ctx) g.watching = null;
      }
    });
  }

  toggle(rel, hash, cx) {
    const ctx = this.ctx, g = this.graph(rel);
    if (g.open.has(hash)) { g.open.delete(hash); cx.notify(); return; }
    g.open.set(hash, null);
    cx.spawn(async (cx) => {
      const r = await exec("git", [...READ, "show", "--numstat", "--format=", "--diff-merges=first-parent", hash, "--"], { cwd: rel ? under(ctx.cwd, rel) : ctx.cwd, on: ctx.on })
        .catch((e) => ({ code: 1, stderr: String(e) }));
      if (this.ctx !== ctx || !g.open.has(hash)) return;
      g.open.set(hash, r.code === 0 ? parseNumstat(r.stdout) : [{ path: "Cannot read this commit", add: null, del: null }]);
      cx.notify();
    });
    cx.notify();
  }

  graphWidth(g) { return Math.max(44, Math.min(8 + g.width * LANE, 132)); }

  height(c, g) {
    const files = g.open.get(c.hash);
    if (files === undefined) return ROW;
    return ROW + Math.max(1, Math.min(files?.length ?? 1, FILES + 1)) * FILE + 6;
  }

  // The lanes through one row: a line per crossing lane, curves into and out of the commit, its dot.
  // Coordinates are percentages of the cell, so the path scales with it.
  lanes(c, t, w, h) {
    const color = (i) => t[LANES[i % LANES.length]], x = (i) => 8 + i * LANE, mid = ROW / 2;
    const px = (v) => `${(v / w) * 100}%`, py = (v) => `${(v / h) * 100}%`;
    const paths = new Map();
    const line = (i, x1, y1, x2, y2) => {
      let b = paths.get(i) ?? PathBuilder.stroke(1.5);
      b = b.move_to(px(x1), py(y1));
      b = x1 === x2 ? b.line_to(px(x2), py(y2)) : b.cubic_bezier_to(px(x2), py(y2), px(x1), py((y1 + y2) / 2), px(x2), py((y1 + y2) / 2));
      paths.set(i, b);
    };
    for (const i of c.pass) line(i, x(i), 0, x(i), h);
    for (const i of c.ins) line(i, x(i), 0, x(c.col), mid);
    for (const j of c.outs) {
      line(j, x(c.col), mid, x(j), ROW);
      if (h > ROW) line(j, x(j), ROW, x(j), h);
    }
    const head = c.refs.some((r) => r.head), dot = color(c.col);
    return [
      ...[...paths].map(([i, b]) => globalThis.window.paint_path(b.build(), color(i)).absolute().top(0).left(0).size_full()),
      div().absolute().left(x(c.col) - 4).top(mid - 4).size(8).rounded_full()
        .when(head, (el) => el.bg(t.background).border(2).border_color(dot))
        .when(!head, (el) => el.bg(dot)),
    ];
  }

  pill(t, r) {
    const c = t[PILL[r.kind]];
    return chip(16).max_w(140).border(1)
      .border_color(r.head ? c : c + "4d").bg(c + (r.head ? "33" : "1a"))
      .font_family(MONO).text_size(10.5).text_color(c).when(Boolean(r.head), (el) => el.font_semibold())
      .child(div().min_w(0).truncate().child(r.kind === "tag" ? `◆ ${r.name}` : r.name));
  }

  row(c, g, t, w, now) {
    const h = this.height(c, g), files = g.open.get(c.hash), tip = `${c.subject}\n${c.author} · ${c.hash.slice(0, 7)} · ${stamp(c.time)}`;
    const shown = c.refs.slice(0, 2), more = c.refs.length - shown.length;
    return h_flex().w_full().h(h).flex_none().items_start().cursor_pointer().hover((s) => s.bg(t.hover)).when(files !== undefined, (el) => el.bg(t.raised))
      .child(div().relative().w(w).h(h).flex_none().overflow_hidden().children(this.lanes(c, t, w, h)))
      .child(v_flex().flex_1().min_w(0).pr(12)
        .child(h_flex().id(`tip-${c.hash}`).h(ROW).gap(6).items_center().tooltip(tip)
          .children(shown.map((r) => this.pill(t, r)))
          .when(more > 0, (el) => el.child(div().flex_none().font_family(MONO).text_size(10.5).text_color(t.dim).child(`+${more}`)))
          .child(div().flex_1().min_w(0).truncate().child(c.subject))
          .child(div().flex_none().font_family(MONO).text_size(11).text_color(t.dim).child(duration(now - c.time))))
        .when(files !== undefined, (el) => el.pb(6).children(this.fileLines(files, t))));
  }

  fileLines(files, t) {
    const line = (path, add, del, tone = t.muted) => h_flex().h(FILE).gap(8).items_center().text_size(11)
      .child(div().flex_1().min_w(0).truncate().text_color(tone).child(path))
      .when(add != null, (el) => el.child(div().flex_none().font_family(MONO).text_color(t.ansi2).child(`+${add}`)))
      .when(del != null, (el) => el.child(div().flex_none().font_family(MONO).text_color(t.ansi1).child(`−${del}`)));
    if (files === null) return [line("Loading…", null, null, t.dim)];
    if (!files.length) return [line("No file changes", null, null, t.dim)];
    const list = files.slice(0, FILES).map((f) => line(f.path, f.add ?? (f.del == null ? "bin" : null), f.del));
    if (files.length > FILES) list.push(line(`${files.length - FILES} more files`, null, null, t.dim));
    return list;
  }

  // The list as plain rows; only the ones on screen become elements. One project shows its
  // commits alone; several show a foldable row each.
  listRows(inside) {
    const rows = [], { expanded, store } = this.ctx;
    const commits = (rel, g) => { for (const c of g.commits) rows.push({ key: `${rel}\n${c.hash}`, rel, c, g, h: this.height(c, g) }); };
    const here = this.graph(HERE);
    if (!inside.length) { commits(HERE, here); return rows; }
    for (const rel of [...(here.commits.length ? [HERE] : []), ...inside]) {
      const g = this.graph(rel), open = expanded.has(rel), info = store?.repos.get(rel)?.info;
      const state = { branch: info?.branch ?? g.branch ?? "", ahead: info?.ahead ?? 0, behind: info?.behind ?? 0, changes: [] };
      rows.push({ key: `${rel}\n`, rel, head: true, name: rel || g.name || "", open, info: state, h: LINE });
      if (!open) continue;
      if (g.commits.length) commits(rel, g);
      else rows.push({ key: `${rel}\nnote`, rel, note: g.error || "Loading history…", h: LINE });
    }
    return rows;
  }

  drawRow(r, t, now) {
    if (r.c) return this.row(r.c, r.g, t, this.graphWidth(r.g), now);
    if (r.head) return projectRow({ name: r.name, open: r.open, info: r.info }, t);
    return div().w_full().h(LINE).flex_none().pl(27).py(6).text_color(t.dim).truncate().child(r.note);
  }

  pickRow(r, cx) {
    if (r?.head) this.fold(r.rel, cx);
    else if (r?.c) this.toggle(r.rel, r.c.hash, cx);
  }

  render(cx) {
    if (key() !== this.ctx?.key) this.visit(cx);
    const ctx = this.ctx, here = this.graph(HERE), t = theme(), now = Date.now();
    const inside = [...ctx.store?.repos ?? []].filter(([rel, repo]) => repo.info && !isTop(rel)).map(([rel]) => rel).sort((a, b) => a.localeCompare(b));
    const many = inside.length > 0, rows = this.listRows(inside);
    const w = Math.max(44, ...[...ctx.expanded].map((rel) => this.graphWidth(this.graph(rel))));
    const segment = (value, label) => div().id(`scope-${value}`).h(22).px(8).flex().items_center().rounded_full().cursor_pointer()
      .when(this.scope === value, (el) => el.bg(t.background).text_color(t.foreground).border_1().border_color(t.border))
      .when(this.scope !== value, (el) => el.text_color(t.muted).hover((s) => s.text_color(t.foreground)))
      .on_click((_e, cx) => this.setScope(value, cx)).child(label);
    const box = div().size(14).flex_none().rounded(SHAPE.xs).flex().items_center().justify_center()
      .when(this.remotes, (el) => el.bg(t.solid).text_color(t.solid_foreground).child(svg("mods/workspace-chrome/check.svg").size(10)))
      .when(!this.remotes, (el) => el.border(1.5).border_color(t.input));
    const empty = !ctx.cwd ? "No folder" : !here.error || here.loading ? "Loading history…" : !ctx.store.found ? "Looking for repositories…" : here.error;
    return v_flex().id("graph").size_full().min_h(0).rounded(SHAPE.lg).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(12)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).pt(1).border_color(t.border)
        .child(div().text_size(13).font_semibold().child("Graph"))
        .when(many, (el) => el.child(div().flex_1()).child(chip(16).text_size(10).text_color(t.muted).child(`${inside.length + (here.commits.length ? 1 : 0)} projects`)))
        .when(!many && Boolean(here.branch), (el) => el.child(chip(20).flex_shrink(1).min_w(0).gap(4).bg(t.ansi2 + "1f").text_color(t.ansi2).text_size(11)
          .child(svg("mods/workspace-chrome/git-branch.svg").size(11).flex_none())
          .child(div().min_w(0).truncate().child(here.branch)))))
      .child(h_flex().h(40).flex_none().px(10).gap(12).items_center().border_b(1).pt(1).border_color(t.border)
        .child(h_flex().p(2).gap(2).rounded_full().bg(t.raised).child(segment("all", "All branches")).child(segment("current", "Current")))
        .child(h_flex().id("remotes").gap(6).items_center().cursor_pointer().on_click((_e, cx) => this.toggleRemotes(cx))
          .child(box).child(div().text_color(t.muted).child("Remotes"))))
      .child(h_flex().h(26).flex_none().pr(12).items_center().border_b(1).pt(1).border_color(t.border).text_size(11).text_color(t.dim)
        .child(div().w(w).flex_none().pl(8).child("Graph"))
        .child(div().flex_1().child("Description"))
        .child(div().flex_none().child("Date")))
      .child(div().flex_1().min_h(0).relative()
        .when(!rows.length, (el) => el.child(div().p(12).text_color(t.dim).child(empty)))
        .when(rows.length > 0, (el) => el
          .child(div().size_full().child(v_virtual_list("graph-list", rows.length, rows.map((r) => r.h), (i) => rows[i].key,
            // Without an id a row does not repaint when the pointer enters or leaves it.
            (range) => rows.slice(range.start, range.end).map((r) => this.drawRow(r, t, now).id(r.key))).size_full()
            .on_item_click((key, cx) => this.pickRow(rows.find((r) => r.key === key), cx))))
          .child(Scrollbar.vertical("graph-list").viewport_from_layout().absolute().inset_0())));
  }
}
