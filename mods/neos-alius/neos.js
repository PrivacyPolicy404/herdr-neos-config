// UI parts and helpers shared by the neos mods. Edit it here, then run
// lib/sync.sh: it copies this file into each mod that imports "./neos.js".

import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { home, keys, layout, openOverlay, panes, shared, spaces, window } from "herdr";

// Corner radii for every mod, as CSS variables would hold them. The pane radius in
// layouts/neos.json is SHAPE.lg. Pills use .rounded_full().
//   xs: checkboxes, tiles   sm: tree corners, icon tiles   md: rows, cards, text fields
//   lg: panels, space cards, menus, toasts   xl: dialogs
export const SHAPE = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20 };

// The radius of a rounded child `inset` px inside a parent of radius `outer`.
export const nested = (outer, inset) => Math.max(SHAPE.xs, outer - inset);

// A pill label `h` px high. Its side padding grows with the height, so the text clears the curve.
export const chip = (h) => h_flex().flex_none().h(h).px(Math.round(h * 0.4)).items_center().rounded_full();

// The surface of an overlay opened with frame "none": popover fill, a hairline border, SHAPE.lg corners.
export const popover = (t, radius = SHAPE.lg) => v_flex().w_full().min_h(0).rounded(radius).border_1().border_color(t.border).bg(t.popover).overflow_hidden();

// Numbers in the terminal's font: same-width digits, so a count or time does not shift as it changes.
export const MONO = "GeistMono NF";

export function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
export const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// The global key bound to `action` (or `action:value`), as "⌘⇧D"; null without one.
export function keyLabel(action, value) {
  const b = keys().find((k) => k.section === "global" && (k.action === action || (value != null && k.action === `${action}:${value}`)));
  if (!b) return null;
  const mac = window()?.platform === "macos";
  const mod = { cmd: mac ? "⌘" : "Ctrl+", ctrl: mac ? "⌃" : "Ctrl+", shift: mac ? "⇧" : "Shift+", alt: mac ? "⌥" : "Alt+", option: mac ? "⌥" : "Alt+" };
  const parts = b.keys.endsWith("--") ? [...b.keys.slice(0, -2).split("-"), "-"] : b.keys.split("-");
  return parts.map((p) => mod[p.toLowerCase()] ?? p.toUpperCase()).join("");
}

export const tilde = (path) => {
  const h = home();
  return h && path && (path === h || path.startsWith(h + "/")) ? "~" + path.slice(h.length) : path ?? "";
};

export const chevron = (open, size = 11) => svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(size).flex_none();

// A quiet button that brightens on hover. variant: "icon" a 26 px square, "small" a
// 22 px square, "text" a 22 px high label. `content`: an element, a string or a list.
export function button(t, id, onClick, content, { variant = "icon", tone = t.muted } = {}) {
  const el = h_flex().id(id).flex_none().items_center().rounded_full().text_color(tone).cursor_pointer()
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click(onClick)
    .children([content].flat().filter((c) => c != null && c !== false));
  return variant === "text" ? el.h(22).px(6).gap(4).text_size(11) : el.size(variant === "small" ? 22 : 26).justify_center();
}

// One column of a tree line, as tall as its row: "│" a stem, "├" a stem with a branch,
// "└" the last branch as a rounded elbow, "" nothing. at: the stem's x in the column;
// mid: the branch's y; rise: how far the stem reaches up into the row above.
export function treeLine(t, kind, { at = 0, width = at + 12, mid = 12, rise = 0 } = {}) {
  const cell = div().relative().w(width).h_full().flex_none();
  if (kind === "└") return cell.child(div().absolute().left(at).top(-rise).w(9).h(mid + rise + 0.75).border_l(1.5).border_b(1.5).rounded_bl(SHAPE.sm).border_color(t.input));
  if (kind !== "│" && kind !== "├") return cell;
  return cell.child(div().absolute().left(at).top(-rise).bottom(0).w(1.5).bg(t.input))
    .when(kind === "├", (el) => el.child(div().absolute().left(at).top(mid - 0.75).w(9).h(1.5).bg(t.input)));
}

// Tabs

// Drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

// The pane a tab is named after: its agent, else its first pane.
// `ps`: panes(), when the caller already read them (each read copies every pane).
export const leadOf = (id, ps = panes()) => ps.find((p) => p.tab === id && p.program?.agent) ?? ps.find((p) => p.tab === id);

// What a tab shows. A tab Herdr named (unnamed, or after its program) follows its
// agent's live title; a name the person gave stays.
export function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

// What each tab shows, by tab id. Use it for an agent's tab too: names.get(agent.tab).
export const tabNames = (ps = panes()) => new Map(spaces().flatMap((s) => s.tabs).map((tab) => [tab.id, label(tab, leadOf(tab.id, ps))]));

// Opens the rename prompt for `tab`, filled with the name it shows, selected.
export function renameTab(tab) {
  if (!tab) return;
  openOverlay({ mod: "prompt", kind: "dialog", width: 380, height: 216,
    props: { title: "rename tab", value: label(tab, leadOf(tab.id)), hint: "empty: its number", command: { name: "tab.rename", args: { id: tab.id } } } });
}

// A program's icon from the app's program table: a one-color glyph or a picture.
export function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

// Agents

export const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
export const SECTION = { 4: "Needs you", 3: "Done", 2: "Working", 1: "Idle" };

// A Claude agent whose turn ended while a monitor or background command runs is
// still working. The Agents panel (flare-scarab) keeps that list in "agents.shell".
export const withShell = (list) => {
  const shell = new Set(shared("agents.shell") ?? []);
  return list.map((a) => (shell.has(a.address) && (a.status === "done" || a.status === "idle") ? { ...a, status: "working", shell: true } : a));
};

export function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// compact: a ! for blocked where a header already says "Needs you".
export function statusMark(t, status, compact = false) {
  if (status === "working") return svg("icons/neos-clock.svg").size(12).flex_none().text_color(t.working).spin(1600).mx(1);
  if (status === "blocked" && compact) return div().size(14).flex_none().rounded_full().bg(t.blocked + "26").text_size(10.5).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!");
  if (status === "blocked") return chip(18).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you");
  // Idle: a ring; done: a dot.
  if (status === "idle") return div().size(7).mx(3).flex_none().rounded_full().border(1.5).border_color(t.idle ?? t.dim);
  return div().size(7).mx(3).flex_none().rounded_full().bg(status === "done" ? t.done : t.dim + "00");
}

export const prTip = (pr) => [`PR #${pr.number}`, pr.state.toLowerCase(), pr.ci && `checks ${pr.ci}`, pr.review?.toLowerCase().replaceAll("_", " ")].filter(Boolean).join(" · ");

// A PR's color by its state, checks and review: merged purple, closed or draft dim,
// checks failing red, running yellow, approved green, else muted.
export const prColor = (t, pr) => (pr.state === "MERGED" ? t.ansi5
  : pr.state !== "OPEN" ? t.dim
  : pr.ci === "failing" ? t.ansi1
  : pr.ci === "running" ? t.working
  : pr.review === "APPROVED" ? t.ansi2
  : t.muted);

// A PR as a pill in its color; a click opens it.
// size: 10 in a row's second line, larger where the text around it is.
export function prPill(t, id, pr, size = 10) {
  const color = prColor(t, pr);
  return chip(size + 5)
    .id(`pr-${id}`)
    .border(1)
    .border_color(color + "4d")
    .bg(color + "1a")
    .font_family(MONO)
    .text_size(size)
    .text_color(color)
    .cursor_pointer()
    .hover((s) => s.bg(color + "33"))
    .tooltip(prTip(pr))
    .on_click((_e, cx) => {
      cx.stop_propagation();
      cx.open_url(pr.url);
    })
    .child(`#${pr.number}`);
}

// An agent row's first line: icon, "name · detail", time since `since`, status.
// `extras`: elements between the text and the time. `max`: the name's widest, in px.
export function agentHead(t, a, { name, detail, since, max, pic = icon(a.program, 16, t.foreground), muted = false, strong = false, compact = true, extras = [] }) {
  return h_flex()
    .h(20)
    .gap(9)
    .items_center()
    .when(Boolean(pic), (el) => el.child(pic))
    .child(h_flex().flex_1().min_w(0).gap(5).items_center()
      .child(div().min_w(0).max_w(max).truncate().text_color(muted ? t.muted : t.foreground).when(strong, (el) => el.font_semibold()).child(name))
      .when(Boolean(detail), (el) => el.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(`· ${detail}`))))
    .children(extras)
    .when(Boolean(since), (el) => el.child(div().flex_none().font_family(MONO).text_size(10.5).text_color(a.status === "idle" ? t.dim : t[a.status] ?? t.dim).child(duration(Date.now() - since))))
    .child(statusMark(t, a.status, compact));
}

// Each agent's second-line data, by address, as the Agents panel last built it.
// Empty while the panel has not drawn.
export const agentLine = (address) => globalThis[Symbol.for("neos.agentLines")]?.get(address);
export const hasLine = (d) => Boolean(d && (d.msg || d.place || d.add || d.del || d.pr || d.ctx));

// A row's second line: what the agent does now or said last (else its branch or folder),
// its folder's diff and PR, its context fill. `d` comes from agentLine; `id` keeps ids unique.
// The message and the fill come from claude/mods/usage-meter/hooks/herdr.ts.
export function infoLine(t, id, d) {
  if (!hasLine(d)) return null;
  const pr = d.pr;
  const diff = (d.add > 0 || d.del > 0) && h_flex()
    .flex_none()
    .gap(4)
    .font_family(MONO)
    .text_size(10.5)
    .opacity(0.75)
    .when(d.add > 0, (el) => el.child(div().text_color(t.ansi2).child(`+${d.add}`)))
    .when(d.del > 0, (el) => el.child(div().text_color(t.ansi1).child(`−${d.del}`)));
  const pill = pr && prPill(t, id, pr);
  // The context fill as a number at the line's end: muted, yellow from 60%, red from 80%.
  const meter = d.ctx > 0 && div()
    .id(`ctx-${id}`)
    .flex_none()
    .font_family(MONO)
    .text_size(10.5)
    .text_color(d.ctx >= 80 ? t.ansi1 : d.ctx >= 60 ? t.working : t.muted)
    .tooltip(`Context ${d.ctx}% full`)
    .child(`${d.ctx}%`);
  return h_flex()
    .pl(25)
    .h(16)
    .gap(8)
    .items_center()
    .text_size(11)
    .text_color(d.idle ? t.dim : t.muted)
    .child(d.msg
      ? div().id(`msg-${id}`).flex_1().min_w(0).truncate().tooltip(d.msg).child(d.msg)
      : h_flex().flex_1().min_w(0).gap(4).items_center().text_color(t.dim)
        .when(Boolean(d.place), (el) => el
          .child(svg(`mods/workspace-chrome/${d.branch ? "git-branch" : "folder"}.svg`).size(11).flex_none())
          .child(div().min_w(0).truncate().font_family(MONO).text_size(10.5).child(d.place))))
    .child(h_flex().flex_none().gap(8).items_center().children([diff, pill, meter].filter(Boolean)));
}
