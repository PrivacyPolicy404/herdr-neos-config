// Workspace spaces, in order, and where each tab lives. A space groups work, not a
// folder: every space is a borderless card, its name and, folded, its tab count. Open, its
// tabs hang from a tree line, each with its folder and branch. An open space's header
// sticks to the top while its tabs scroll by.
// Worktrees sit under their checkout, machines get a header once one isn't this
// computer. Agent state lives in the agents list, not here. Click to switch,
// right-click a space or a tab for its menu, drag to reorder, chevron to list its tabs.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { MONO, narrow, tilde, chevron, button, treeLine, leadOf, label, icon, SHAPE } from "./neos.js";
import { spaces, machines, panes, run, openOverlay, exec, hc, theme, shared, setShared, watchFolder, window } from "herdr";

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}
const rowHeight = () => 26;
const where = (s, ps) => JSON.stringify([s.machine ?? null, place(s, ps)]);
// A tab's place: its first terminal's live folder.
const tabWhere = (s, tab, ps) => {
  const cwd = ps.find((p) => p.tab === tab.id && p.cwd)?.cwd;
  return cwd ? JSON.stringify([s.machine ?? null, cwd]) : null;
};
const arrows = (g, t) => [
  ...(g.ahead > 0 ? [div().flex_none().text_size(11.5).text_color(t.ansi2).child(`\u2191${g.ahead}`)] : []),
  ...(g.behind > 0 ? [div().flex_none().text_size(11.5).text_color(t.ansi1).child(`\u2193${g.behind}`)] : []),
];
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;

const leafOf = (path) => (tilde(path) === "~" ? "~" : base(path ?? ""));

// `a` moved toward `b` by `k`, both #rrggbb.
const mix = (a, b, k) => "#" + [1, 3, 5].map((i) => {
  const x = parseInt(a.slice(i, i + 2), 16), y = parseInt(b.slice(i, i + 2), 16);
  return Math.round(x + (y - x) * k).toString(16).padStart(2, "0");
}).join("");
// The line under a pinned header: halfway from the card's fill to the theme border
// (Mocha #282839), quiet enough not to frame the card.
const divider = (t) => mix(t.background, t.border, 0.5);

// A space speaks up only when something in it needs you.
export function glyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}

export function tone(t, status) {
  return t[status] ?? t.unknown;
}

export default class Spaces extends View {
  init(_props, cx) {
    this.git = {}; // where() -> { name, branch, ahead, behind, repo, linked }, null: not a repo
    this.checked = {}; // where() -> when it was last looked at
    this.unsure = new Set(); // where()s git couldn't answer for (a machine away)
    this.pending = new Set(); // where()s to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its where() at the last look
    this.watching = new Set(); // local repos' git folders
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.pressed = null;
    this.over = null;
    this.machines = [];
    this.reconnecting = JSON.parse(localStorage.getItem("machines.reconnecting") ?? "{}");
    for (const state of Object.values(this.reconnecting)) state.busy = false;
    this.folded = new Set(JSON.parse(localStorage.getItem("machines.folded") ?? "[]"));
    this.open = new Set(JSON.parse(localStorage.getItem("spaces.open") ?? "[]")); // spaces showing their tabs
    this.scroll = ScrollHandle.new();
    this.sections = []; // each drawn space: { r, top, bottom } in list px, for the sticky header
    // A scrollbar drag and the end of a trackpad's momentum send no wheel event the
    // sticky header can follow: look at the offset, and redraw when it moved.
    cx.timer.every(100, (cx) => {
      const y = this.scroll.offset().y;
      if (y !== this.lastY) {
        this.lastY = y;
        cx.notify();
      }
    });
    this.refreshMachines(cx);
    cx.timer.every(15000, cx => this.refreshMachines(cx));
    // `git status` walks the whole tree, on another machine a process there:
    // only when its answer could have changed (see `due`).
    cx.timer.every(250, (cx) => this.checkNew(cx));
  }

  checkNew(cx) {
    const now = Date.now();
    const sp = spaces();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes());
    if (due.size) this.refreshGit(due, cx);
    if (sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now)) cx.notify();
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps) {
    // Moved there: what it knew of that place may be old.
    const at = {};
    for (const s of sp) {
      at[s.id] = where(s, ps);
      for (const tab of s.tabs ?? []) {
        const k = tabWhere(s, tab, ps);
        if (k) at[`tab:${tab.id}`] = k;
      }
    }
    const keys = new Set(Object.values(at).filter((k) => JSON.parse(k)[1]));
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const spaceOf = {};
    for (const s of sp) for (const t of s.tabs ?? []) spaceOf[t.id] = s;
    const busy = {};
    for (const p of ps) {
      if (!p.terminal || !spaceOf[p.tab]) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[`tab:${p.tab}`] ?? at[spaceOf[p.tab].id], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    for (const m of machines()) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) for (const k of keys) if (JSON.parse(k)[0] === m.name) due.add(k);
      this.ready[m.name] = ready;
    }
    if (window().active) {
      for (const k of keys) {
        const asks = this.git[k] || this.unsure.has(k);
        if (asks && !this.folded.has(JSON.parse(k)[0]) && now - (this.checked[k] ?? 0) > FALLBACK) due.add(k);
      }
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    cx.spawn(async cx => {
      try { const r = await hc(["machine", "ls", "--json"]); if (r.code === 0) this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary); } catch {}
      cx.notify();
    });
  }

  rebuilt(machine) {
    return machine?.state === "unreachable" && /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "");
  }

  reconnect(machine, cx) {
    const name = machine.name;
    if (this.reconnecting[name]?.busy) return;
    const state = this.reconnecting[name] ??= { machine, removed: false };
    state.busy = true;
    state.error = null;
    localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
    cx.notify();
    cx.spawn(async cx => {
      try {
        const ask = async args => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try { error = JSON.parse(r.stdout || r.stderr).error?.message; } catch {}
            throw new Error(error || r.stderr || r.stdout || "Couldn't connect.");
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        for (const key of keys) await this.check(key, cx);
      }
      const used = new Set(Object.values(this.git).filter(Boolean).map((g) => JSON.parse(g.repo)).filter(([on]) => !on).map(([, repo]) => repo));
      for (const repo of this.watching) if (!used.has(repo)) this.watching.delete(repo);
      this.refreshing = false;
      cx.notify();
    });
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      // No optional locks: a status that touched the index would wake the watch again.
      // Writes nothing under .git (index lock, fsmonitor cookie): watch() would wake on it.
      const r = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v2", "--branch"], { cwd, on });
      if (r.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (!/not a git repository/i.test(r.stderr)) this.unsure.add(key);
        this.git[key] = null;
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
      const common = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on });
      const repo = common.stdout.trim();
      const name = repo.endsWith("/.git") ? base(repo.slice(0, -5)) : base(repo).replace(/\.git$/, "");
      const info = { name, branch: null, ahead: 0, behind: 0, repo: JSON.stringify([on, repo]), linked: repo !== `${top.stdout.trim()}/.git` };
      for (const line of r.stdout.split("\n")) {
        if (line.startsWith("# branch.head ")) info.branch = line.slice(14);
        else if (line.startsWith("# branch.ab ")) {
          const [a, b] = line.slice(12).split(" ");
          info.ahead = Math.abs(parseInt(a, 10)) || 0;
          info.behind = Math.abs(parseInt(b, 10)) || 0;
        }
      }
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    this.watching.add(repo);
    cx.spawn(async (cx) => {
      try {
        while (this.watching.has(repo)) {
          await watchFolder(repo);
          const mine = JSON.stringify([null, repo]);
          if (this.watching.has(repo)) this.refreshGit(Object.keys(this.git).filter((k) => this.git[k]?.repo === mine), cx);
        }
      } catch { this.watching.delete(repo); }
    });
  }

  // kind: "space" or "tab", with the target dark-panther takes.
  menu(kind, target) {
    // A popup is as tall as its items; height is only the most.
    openOverlay({ mod: "dark-panther", kind: "popup", frame: "none", width: 200, height: 260, props: { tab: kind, target } });
  }

  orderingDue(now) {
    return this.ordering && now - this.ordering.at >= 1000
      && this.ordering.machines.every(name => machines().some(m => m.name === name && m.layout === "ready"));
  }

  // Spaces in order, each worktree space moved under its main checkout's.
  ordered() {
    const sp = spaces(), ps = panes();
    const ready = (w) => this.shown.has(w.id) || where(w, ps) in this.git || Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    const list = sp.map((w, i) => ({ w, i, g: this.git[where(w, ps)] ?? null }));
    const mains = new Set(list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
    const nested = (r) => r.g?.linked && mains.has(r.g.repo);
    const out = [];
    const placed = new Set(); // repos whose worktrees are listed (under the first of its spaces)
    for (const r of list) {
      if (nested(r)) continue;
      out.push({ ...r, tree: null });
      if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
      placed.add(r.g.repo);
      const kids = list.filter((k) => nested(k) && k.g.repo === r.g.repo);
      kids.forEach((k, n) => out.push({ ...k, tree: n === kids.length - 1 ? "└─" : "├─" }));
    }
    // Simulate the batch so later indexes include earlier moves. An attempted
    // write can lose a sync conflict: allow the echo to settle before retrying.
    const order = sp.map(w => w.id);
    const target = out.map(r => r.w.id);
    const key = JSON.stringify([order, target, machines()]);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else if (this.ordering?.key !== key || this.orderingDue(Date.now())) {
      const moved = new Set();
      this.ordering = { key, at: Date.now(), machines: [] };
      for (let i = 0; i < out.length; i++) {
        const from = order.indexOf(out[i].w.id);
        if (from === i) continue;
        run("space.move", { id: out[i].w.id, index: i + 1 });
        moved.add(out[i].w.machine ?? null);
        order.splice(i, 0, order.splice(from, 1)[0]);
      }
      this.ordering.machines = [...moved];
    }
    return out.filter(r => this.shown.has(r.w.id));
  }

  // The rows, under a header per machine once one isn't this computer.
  grouped(t, collapsed) {
    const rows = this.ordered();
    const ps = collapsed ? [] : panes();
    // Heights as drawn below, so the sticky header knows where each space starts and ends.
    const sections = [];
    let y = 0;
    this.sections = sections;
    const draw = (r) => {
      if (collapsed) return [this.compact(r, t)];
      const tabs = this.tabRows(r, ps, t);
      // Every space is a surface, the card fill on the sidebar with no border, the same
      // folded or open: opening only adds its tabs under the header, so nothing above
      // moves. 4px to the next one.
      const inner = rowHeight() + (tabs.length ? (r.w.tabs?.length ?? 0) * 24 + 4 : 0);
      sections.push({ r, top: y, bottom: y + inner });
      y += inner + 4;
      return [v_flex().id(`space-card-${r.w.id}`).flex_none().mb(4).rounded(SHAPE.lg).bg(t.background)
        .child(this.row(r, t, ps)).children(tabs)];
    };
    const remote = [...new Set([...rows.map(r => r.w.machine).filter(Boolean), ...this.machines.map(m => m.name), ...Object.keys(this.reconnecting)])].sort();
    const loading = m => {
      const layout = machines().find(k => k.name === m)?.layout;
      return layout === "loading" || (!layout && this.machines.some(k => k.name === m && k.state === "connected"))
        || spaces().some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
    };
    const loadingRow = m => div().id(`machine-loading-${m ?? "local"}`).h(28).flex_none().px(8).text_size(12).text_color(t.dim).child(collapsed ? "…" : "Loading…");
    if (!remote.length) return loading(null) && !rows.length ? [loadingRow(null)] : rows.flatMap(draw);
    const machineNames = [null, ...remote];
    return machineNames.flatMap((m) => {
      const mine = rows.filter((r) => (r.w.machine ?? null) === m);
      const repair = this.reconnecting[m];
      const machine = this.machines.find(k => k.name === m) ?? repair?.machine;
      const connected = !m || machine?.state === "connected";
      const rebuilt = this.rebuilt(machine) || !!repair;
      const folded = this.folded.has(m);
      const head = h_flex().id(`machine-${m ?? "local"}`).h(26).flex_none().px(collapsed ? 2 : 8).gap(7).items_center().text_size(11).text_color(t.dim)
        .cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          folded ? this.folded.delete(m) : this.folded.add(m);
          localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(13).flex_none())
        .when(!collapsed, el => el.child(div().flex_1().truncate().child(m ?? "This computer"))
          .when(!connected && !rebuilt, el => el.child(div().flex_none().child((machine?.state ?? "asleep").replace(/_/g, " "))))
          .when(rebuilt, el => el.child(h_flex().flex_none().gap(3).items_center()
            .child(div().max_w(140).truncate().child(repair?.error || "rebuilt ·"))
            .child(div().id(`machine-connect-${m}`).text_color(repair?.error ? t.blocked : t.muted)
              .hover(s => s.text_color(t.foreground))
              .tooltip(repair?.error || "This machine was rebuilt or replaced. Click to connect to the new one.")
              .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })
              .child(repair?.busy ? "Connecting…" : "Connect"))))
          .when(connected, el => el.child(div().id(`machine-add-${m ?? "local"}`).flex_none().px(4).rounded_full().hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: m ?? "" }); }).child("+")))
          .child(div().size(6).rounded_full().flex_none().bg(connected ? t.ansi2 : t.dim))
          .child(chevron(!folded)));
      y += 26;
      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(28).flex_none().px(8).gap(7).items_center().rounded(SHAPE.md)
        .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => run("space.new", { machine: m ?? "" }))
        .child(svg("mods/workspace-chrome/plus.svg").size(12)).when(!collapsed, el => el.child("New space there"));
      if (!collapsed && rebuilt) return [head];
      if (folded) return [head];
      if (!mine.length) y += 28;
      return [head, ...(mine.length ? mine.flatMap(draw) : [loading(m) ? loadingRow(m) : empty])];
    });
  }

  // A space's ahead/behind: its tabs' summed, each repo and branch once.
  total(w, ps) {
    const seen = new Map();
    for (const tab of w.tabs ?? []) {
      const g = this.git[tabWhere(w, tab, ps)];
      if (g) seen.set(JSON.stringify([g.repo, g.branch]), g);
    }
    const sum = (f) => [...seen.values()].reduce((n, g) => n + g[f], 0);
    return { ahead: sum("ahead"), behind: sum("behind") };
  }

  // sticky: the copy pinned on top of the list while its space scrolls by.
  row({ w, i, g, tree }, t, ps, sticky = false) {
    const id = sticky ? "space-sticky" : "space";
    const sum = this.total(w, ps);
    const on = w.active;
    const open = this.open.has(w.id);
    const fromIndex = this.pressed === null ? -1 : spaces().findIndex(s => s.id === this.pressed);
    return v_flex()
      .relative()
      .id(`${id}-${w.id}`)
      .px(8)
      .h(rowHeight({ tree }))
      .flex_none()
      .justify_center()
      .rounded(SHAPE.lg)
      // Folded, the row says you are in this space; open, its active tab does: one highlight.
      .when(on && !open, (el) => el.bg(t.selected))
      .when(!(on && !open), (el) => el.hover((s) => s.bg(t.hover)))
      .when(this.pressed === w.id && this.over !== w.id, (el) => el.opacity(0.5))
      .when(this.pressed !== null && this.over === w.id && this.pressed !== w.id, (el) => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(fromIndex < i, line => line.bottom(0))
          .when(fromIndex > i, line => line.top(0)),
      ))
      .on_mouse_down("left", () => {
        this.pressed = w.id;
        this.over = w.id;
      })
      .on_mouse_move((_e, cx) => {
        const source = spaces().find(s => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.pressed !== null && this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        if (from !== null && over === w.id && from !== w.id) {
          const index = spaces().findIndex(s => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
        } else if (from === w.id) run("space.select", { id: w.id });
        cx.notify();
      })
      .on_mouse_down("right", () => this.menu("space", { id: w.id }))
      .child(
        h_flex()
          .gap(7)
          .items_center()
          .when(Boolean(tree), (el) => el.pl(18))
          .child(h_flex().id(`${id}-fold-${w.id}`).size(14).flex_none().items_center().justify_center().rounded_full().text_color(t.dim)
            .hover((s) => s.text_color(t.foreground))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { cx.stop_propagation(); this.toggle(w.id); cx.notify(); })
            .child(chevron(open)))
          .when(Boolean(tree), (el) => el.child(svg("mods/workspace-chrome/branch.svg").size(11).flex_none().text_color(t.dim)))
          .child(div().flex_1().min_w(0).truncate().font_medium().text_color(on ? t.foreground : t.muted).child(w.name))
          .children(arrows(sum, t))
          .when(!open, (el) => el
            .child(div().flex_none().min_w(10).text_right().font_family(MONO).text_size(10).text_color(t.dim).child(String(w.tabs?.length ?? 0)))),
      );
  }

  toggle(id) {
    this.open.has(id) ? this.open.delete(id) : this.open.add(id);
    const ids = new Set(spaces().map((s) => s.id));
    localStorage.setItem("spaces.open", JSON.stringify([...this.open].filter((s) => ids.has(s))));
  }

  // An open space: its tabs on the Agents panel's tree line, each with its folder and
  // branch. A space groups work, not a folder: those belong to its tabs. A click
  // shows that tab.
  tabRows({ w, tree }, ps, t) {
    if (!this.open.has(w.id)) return [];
    const tabs = w.tabs ?? [];
    const guide = tree ? 33 : 15; // under the chevron
    return [
      ...tabs.map((tab, n) => {
        const on = w.active && tab.active;
        const lead = leadOf(tab.id, ps);
        const cwd = ps.find((p) => p.tab === tab.id && p.cwd)?.cwd;
        const g = this.git[tabWhere(w, tab, ps)];
        const mark = icon(lead?.program, 13, t.muted);
        const last = n === tabs.length - 1;
        return h_flex().id(`space-tab-${tab.id}`).h(24).flex_none().pr(4).items_center()
          // The first starts a little higher, under the chevron.
          .child(treeLine(t, last ? "└" : "├", { at: guide, rise: n ? 0 : 4 }))
          .child(h_flex().id(`space-tab-in-${tab.id}`).flex_1().min_w(0).h_full().px(6).gap(7).items_center().rounded(SHAPE.md)
            .text_size(12).text_color(on ? t.foreground : t.muted)
            .when(on, (el) => el.bg(t.selected))
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click(() => { run("space.select", { id: w.id }); run("tab.select", { id: tab.id }); })
            .on_mouse_down("right", () => this.menu("tab", { id: tab.id, space: w.id }))
            .when(Boolean(mark), (el) => el.child(mark))
            .child(div().flex_1().min_w(0).truncate().child(label(tab, lead)))
            .child(h_flex().flex_none().max_w(140).gap(3).items_center().font_family(MONO).text_size(10).text_color(t.dim)
              .child(svg("mods/workspace-chrome/folder.svg").size(10).flex_none())
              .when(Boolean(cwd), (b) => b.child(div().min_w(0).truncate().child(leafOf(cwd))))
              .when(Boolean(g?.branch), (b) => b.child(div().min_w(0).truncate().opacity(0.8).child(`@${g.branch}`))))
            .children(g ? arrows(g, t) : []));
      }),
      div().h(4).flex_none(),
    ];
  }

  // The open space whose header has scrolled past the top stays pinned there until
  // its last tab leaves, when the next space's header pushes it up (as in Slack).
  sticky(t) {
    const max = this.scroll.content_size().height - this.scroll.viewport_size().height;
    const y = Math.min(this.scroll.offset().y, max);
    if (y <= 0) return null;
    const cur = [...this.sections].reverse().find((s) => s.top < y && s.bottom > y);
    if (!cur || !this.open.has(cur.r.w.id)) return null;
    const left = cur.bottom - y;
    const top = Math.min(0, left - rowHeight());
    // The card's own fill, so it merges into the card below it; a quiet line under it.
    // Over the card's last row it is the card's end: rounded, no line.
    const end = left <= rowHeight() + 1;
    return div().absolute().left(8).right(8).top(top).rounded_t(SHAPE.lg).bg(t.background)
      .when(end, (el) => el.rounded_b(SHAPE.lg))
      .when(!end, (el) => el.border_b(1).border_color(divider(t)))
      .child(this.row(cur.r, t, panes(), true));
  }

  compact({ w, i }, t) {
    return h_flex()
      .id(`space-${w.id}`)
      .h(26)
      .flex_none()
      .justify_center()
      .gap(4)
      .when(w.active, (el) => el.bg(t.raised))
      .hover((s) => s.bg(t.hover))
      .on_click(() => run("space.select", { id: w.id }))
      .child(div().text_color(w.active ? t.foreground : t.muted).child(String(i + 1)))
      .child(div().text_color(tone(t, w.status)).child(glyph(w.status)));
  }

  render() {
    const t = theme();
    const collapsed = narrow();
    const palette = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
    const sp = spaces();
    const ids = new Set(sp.map(p => p.id));
    const kept = Object.fromEntries(Object.entries(shared("space.colors") ?? {}).filter(([id]) => ids.has(id)));
    let changed = Object.keys(kept).length !== Object.keys(shared("space.colors") ?? {}).length;
    for (const p of sp) {
      if (kept[p.id] || p.name === "~") continue;
      const uses = c => Object.values(kept).filter(v => v === c).length;
      kept[p.id] = palette.reduce((best, c) => uses(c) < uses(best) ? c : best);
      changed = true;
    }
    if (changed) setShared("space.colors", kept);
    return v_flex().size_full().min_h(0).bg(t.chrome).text_size(13)
      .child(h_flex().h(24).pl(16).pr(12).items_center().justify_between().text_size(11.5).text_color(t.dim)
        .when(!collapsed, el => el.child("Spaces"))
        .child(button(t, "space-new", () => run("space.new"), svg("mods/workspace-chrome/plus.svg").size(14), { variant: "small", tone: t.dim })))
      .child(div().flex_1().min_h(0).relative().overflow_hidden()
        .child(v_flex().id("space-list").size_full().px(8).pb(6).overflow_y_scrollbar().mode("scrolling").track_scroll(this.scroll)
          // The offset settles after the wheel event's frame: look again a frame later.
          .on_scroll_wheel((_e, cx) => {
            cx.notify();
            cx.spawn(async (cx) => { await cx.sleep(16); cx.notify(); });
          })
          .on_mouse_up("left", (_e, cx) => { this.pressed = null; cx.notify(); })
          .children(this.grouped(t, collapsed)))
        .children([collapsed ? null : this.sticky(t)].filter(Boolean)));
  }
}
