// Go to an agent or a tab. Agents come first, in the Agents panel's priority
// sections (needs you, done, working, idle; newest change first); every space
// and its tabs fold into "all spaces". Opens on the top agent you aren't in. Type to filter, ↑/↓ and Enter to go, ctrl+d to close
// a tab, Esc to leave. Last rows: new work (a tab here, a space on this
// computer or on each connected machine).

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { MONO, icon, RANK, SECTION, withShell, duration, statusMark, infoLine, agentLine, hasLine, leadOf, label, SHAPE } from "./neos.js";
import { agents, panes, spaces, terminals, run, hc, theme, settings, props, closeOverlay, shared, setShared } from "herdr";

const PICK = new Set(["agent", "ctx", "new", "space"]);

const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };

// Space colors, kept by space id in shared "space.colors": a theme
// color name ("ansi6") or a picked #rrggbb. A space seen without one gets
// the theme color fewest spaces use, once; every mod does the same in the
// same order, so they agree, and adding or renaming spaces moves nothing.
const PROJECT_COLORS = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
function spaceColors() {
  const ids = new Set(spaces().map((p) => p.id));
  const kept = Object.fromEntries(Object.entries(shared("space.colors") ?? {}).filter(([id]) => ids.has(id)));
  let changed = Object.keys(kept).length !== Object.keys(shared("space.colors") ?? {}).length;
  for (const p of spaces()) {
    if (kept[p.id] || p.name === "~") continue;
    const uses = (c) => Object.values(kept).filter((v) => v === c).length;
    kept[p.id] = PROJECT_COLORS.reduce((best, c) => (uses(c) < uses(best) ? c : best));
    changed = true;
  }
  if (changed) setShared("space.colors", kept);
  return kept;
}
function spaceColor(t, p) {
  if (p.name === "~") return t.dim;
  const c = spaceColors()[p.id] ?? PROJECT_COLORS[0];
  return c.startsWith("#") ? c : (MARK[c] ?? t[c]);
}

export default class Picker extends View {
  init(_props, cx) {
    this.filter = "";
    this.input = InputState.new({ placeholder: "Go to a tab, space or agent…" });
    this.input.on("change", (_e, cx) => { this.filter = this.input.value(); this.at = 0; cx.notify(); });
    this.input.on("submit", () => this.go(this.rows().filter((r) => PICK.has(r.kind))[this.at]));
    this.input.focus();
    cx.timer.after(600, () => this.input.focus());
    this.at = null;
    this.scroll = 0;
    this.showEarlier = false;
    this.machines = [];
    this.handle = cx.focus_handle();
    cx.spawn(async (cx) => {
      try {
        const r = await hc(["machine", "ls", "--json"]);
        if (r.code === 0) this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => m.state === "connected" && !m.temporary).map((m) => m.name);
      } catch {}
      cx.notify();
    });
  }

  close() {
    closeOverlay(props().overlay);
  }

  rows() {
    const f = this.filter.toLowerCase();
    const all = withShell(agents());
    const prOf = (a) => { const n = agentLine(a.address)?.pr?.number; return n ? `#${n}` : ""; };
    const live = terminals().filter((x) => x.state === "live");
    const teamOf = (addrs) => {
      let n = 0;
      const walk = (a) => live.filter((x) => x.parent === a).forEach((k) => (n++, walk(k.address)));
      addrs.forEach(walk);
      return n;
    };
    const ps = panes();
    const names = new Map(spaces().flatMap((w) => w.tabs).map((tab) => [tab.id, label(tab, leadOf(tab.id, ps))]));
    const nameOf = (a) => names.get(a.tab) ?? a.tab_name;
    const groups = spaces().map((w) => {
      const ctxs = w.tabs
        .map((ctx) => {
          const mine = all.filter((a) => a.tab === ctx.id);
          // Herdr's tab word counts a shell agent as done; drop that when no other agent is.
          if (ctx.status === "done" && mine.some((a) => a.shell) && !mine.some((a) => a.status === "done")) ctx = { ...ctx, status: "working" };
          return { w, ctx, name: names.get(ctx.id), mine, team: teamOf(mine.map((a) => a.address)) };
        })
        .filter((c) => !f || [w.name, c.name, ...c.mine.flatMap((a) => [a.title ?? "", a.program?.name ?? "", prOf(a)])].join(" ").toLowerCase().includes(f));
      return { w, ctxs };
    });
    const out = [];
    // ponytail: seq orders by last change, not by time in status like the panel's own clock.
    const ranked = all
      .filter((a) => !f || [a.space_name, nameOf(a), a.title ?? "", a.program?.name ?? "", prOf(a)].join(" ").toLowerCase().includes(f))
      .sort((x, y) => (RANK[y.status] ?? 0) - (RANK[x.status] ?? 0) || y.seq - x.seq);
    let sec = null;
    for (const a of ranked) {
      const rank = RANK[a.status] ?? 0;
      if (sec?.rank !== rank) out.push((sec = { kind: "sec", rank, status: a.status, count: 0 }));
      sec.count++;
      out.push({ kind: "agent", a, name: nameOf(a), h: hasLine(agentLine(a.address)) ? 50 : 32 });
    }
    const listed = groups.filter((p) => p.ctxs.length);
    const add = (p) => {
      out.push({ kind: "head", w: p.w });
      for (const c of p.ctxs) out.push({ kind: "ctx", ...c });
    };
    if (listed.length) {
      out.push({ kind: "earlier", count: listed.length });
      if (this.showEarlier || f) listed.forEach(add);
    }
    out.push({ kind: "new" });
    out.push({ kind: "space", machine: null });
    for (const m of this.machines) out.push({ kind: "space", machine: m });
    return out;
  }

  go(r) {
    if (!r) return;
    this.close();
    if (r.kind === "agent") run("agent.focus", { terminal: r.a.address });
    else if (r.kind === "ctx") run("tab.select", { id: r.ctx.id });
    else if (r.kind === "new") run("tab.new");
    else if (r.kind === "space") run("space.new", { machine: r.machine ?? "" });
  }

  render() {
    const t = theme();
    const rows = this.rows();
    const pickable = rows.filter((r) => PICK.has(r.kind));
    // Opens on the most urgent agent you aren't looking at: Enter goes there.
    if (this.at === null) this.at = Math.max(0, pickable.findIndex((r) => r.kind === "agent" && !r.a.focused));
    this.at = Math.min(this.at, pickable.length - 1);
    const sel = pickable[this.at];
    // One continuous strip: each row (and the group title before it) at a fixed
    // y. Scrolling moves the strip only as far as it takes to keep the selected
    // row in view, so the arrows can't run the selection off the list.
    const H = { sec: 29, agent: 32, head: 29, earlier: 35, new: 36, ctx: 32, space: 32 };
    const hOf = (r) => r.h ?? H[r.kind] ?? 32;
    const tops = [];
    let y = 0;
    rows.forEach((r) => { tops.push(y); y += hOf(r); });
    const total = y;
    const height = Math.min(320, this.listHeight ?? 320);
    const fixed = total > height;
    const maxScroll = Math.max(0, total - height);
    this.scroll = Math.max(0, Math.min(this.scroll, maxScroll));
    const si = rows.indexOf(sel);
    if (si >= 0) {
      if (tops[si] < this.scroll) this.scroll = tops[si];
      if (tops[si] + hOf(sel) > this.scroll + height) this.scroll = tops[si] + hOf(sel) - height;
    }
    const place = (el, i) =>
      fixed
        ? el.absolute().left(0).right(0).top(tops[i] - this.scroll).bottom(height - (tops[i] + hOf(rows[i]) - this.scroll))
        : el;
    const visible = (i) => !fixed || (tops[i] + hOf(rows[i]) > this.scroll && tops[i] < this.scroll + height);

    const row = (r) => {
      if (r.kind === "head") {
        return h_flex()
          .px(10)
          .pt(10)
          .pb(3)
          .gap(8)
          .items_center()
          .text_size(11)
          .font_semibold()
          .text_color(t.dim)
          .child(h_flex().size(18).rounded(SHAPE.sm).bg(spaceColor(t, r.w)).items_center().justify_center().text_size(10.5).font_bold().text_color("#ffffff").child(r.w.name.match(/[\p{L}\p{N}]/u)?.[0].toUpperCase() ?? "?"))
          .child(r.w.name);
      }
      if (r.kind === "sec") {
        return h_flex()
          .px(10)
          .pt(10)
          .pb(3)
          .gap(6)
          .items_center()
          .text_size(11)
          .font_semibold()
          .text_color(r.status === "idle" ? t.dim : t[r.status] ?? t.dim)
          .child(SECTION[r.rank] ?? "Other")
          .child(div().text_color(t.dim).font_normal().child(String(r.count)));
      }
      if (r.kind === "earlier") {
        return h_flex()
          .id("pk-earlier")
          .mt(6)
          .px(10)
          .py(6)
          .border_t(1)
          .border_color(t.border)
          .text_size(12)
          .text_color(t.dim)
          .cursor_pointer()
          .hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => {
            this.showEarlier = !this.showEarlier;
            cx.notify();
          })
          .child(`all spaces: ${r.count} ${this.showEarlier ? "▴" : "▾"}`);
      }
      const on = r === sel;
      if (r.kind === "new" || r.kind === "space") {
        const label = r.kind === "new" ? "new tab" : r.machine ? `new space on ${r.machine}` : "new space";
        return h_flex()
          .id(r.kind === "new" ? "pk-new" : `pk-space-${r.machine ?? "here"}`)
          .mx(4)
          .when(r.kind === "new", (el) => el.mt(4))
          .px(10)
          .h(32)
          .items_center()
          .rounded(SHAPE.md)
          .gap(8)
          .text_color(t.muted)
          .cursor_pointer()
          .when(on, (el) => el.bg(t.hover))
          .hover((s) => s.bg(t.hover))
          .on_click(() => this.go(r))
          .child(div().w(12).child("+"))
          .child(label);
      }
      if (r.kind === "agent") {
        const a = r.a;
        const d = agentLine(a.address);
        const pic = icon(a.program, 16, t.foreground);
        return v_flex()
          .id(`pk-ag-${a.address}`)
          .mx(4)
          .px(10)
          .h(r.h)
          .gap(1)
          .justify_center()
          .rounded(SHAPE.md)
          .cursor_pointer()
          .when(on, (el) => el.bg(t.hover))
          .hover((s) => s.bg(t.hover))
          .on_click(() => this.go(r))
          .child(h_flex().h(20).gap(9).items_center()
            .when(Boolean(pic), (el) => el.child(pic))
            .child(h_flex().flex_1().min_w(0).gap(5).items_center()
              .child(div().min_w(0).max_w(260).truncate().text_color(a.status === "idle" && !on ? t.muted : t.foreground).when(a.focused, (x) => x.font_semibold()).child(a.space_name))
              .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(`· ${r.name}`)))
            .when(Boolean(d?.since), (el) => el.child(div().flex_none().font_family(MONO).text_size(10.5).text_color(a.status === "idle" ? t.dim : t[a.status] ?? t.dim).child(duration(Date.now() - d.since))))
            .child(statusMark(t, a.status, true)))
          .when(r.h > 32, (el) => el.child(infoLine(t, `pk-${a.address}`, d)));
      }
      const who = r.mine.map((a) => a.program?.name ?? "agent").join(" · ");
      const here = r.w.active && r.ctx.active;
      return h_flex()
        .id(`pk-${r.ctx.id}`)
        .mx(4)
        .px(10)
.h(32)
        .rounded(SHAPE.md)
        .gap(10)
        .items_center()
        .cursor_pointer()
        .when(on, (el) => el.bg(t.hover))
        .hover((s) => s.bg(t.hover))
        .on_click(() => this.go(r))
        .child(statusMark(t, r.ctx.status, true))
        .child(div().flex_1().truncate().text_color(t.foreground).when(here, (d) => d.font_semibold()).child(r.name))
        .when(r.ctx.status === "blocked", (el) => el.child(div().text_size(11).text_color(t.blocked).child("needs you")))
        .when(r.ctx.status === "done", (el) => el.child(div().text_size(11).text_color(t.done).child("finished")))
        .child(div().text_size(11).text_color(t.dim).child(who + (r.team ? `  +${r.team}` : "")));
    };

    return v_flex()
      .id("picker")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(18)
      .gap(10)
      .rounded(SHAPE.xl)
      .border_1()
      .border_color(t.border)
      .bg(t.popover)
      .text_size(13)
      .on_key_down((e, cx) => {
        const k = e.key;
        if (k === "escape") return this.close();
        if (k === "down") this.at = (this.at + 1) % pickable.length;
        else if (k === "up") this.at = (this.at + pickable.length - 1) % pickable.length;
        else if (k === "d" && e.modifiers.control) {
          if (sel?.kind === "ctx") {
            this.close();
            run("tab.close", { id: sel.ctx.id });
          }
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child("Go to…")).child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(
        h_flex().h(36).flex_none().px(10).gap(8).items_center().rounded_full().border_1().border_color(t.accent).bg(t.background)
          .child(svg("mods/workspace-chrome/search.svg").size(15).text_color(t.dim))
          .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground)),
      )
      .child(
        v_flex()
          .id("pk-list")
          .on_size_change((size, cx) => {
            this.listHeight = size.height / settings().zoom;
            cx.notify();
          })
          .h(Math.min(320, total))
          .min_h(0)
          .mb(6)
          .when(fixed, (el) =>
            el.overflow_hidden().on_scroll_wheel((e, cx) => {
              this.scroll = Math.max(0, Math.min(this.scroll - e.delta.y, maxScroll));
              // The selection follows the wheel, so the next frame doesn't scroll back to it.
              while (this.at < pickable.length - 1 && tops[rows.indexOf(pickable[this.at])] < this.scroll) this.at++;
              while (this.at > 0 && tops[rows.indexOf(pickable[this.at])] + hOf(pickable[this.at]) > this.scroll + height) this.at--;
              cx.notify();
            }))
          .children(rows.map((r, i) => (visible(i) ? place(row(r), i) : null)).filter(Boolean)),
      );
  }
}
