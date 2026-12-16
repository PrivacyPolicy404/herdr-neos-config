// The right-click menu. It only records the choice: closing this popup cancels
// its own tasks, so the panel that opened it does the work (see ask()).
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { popover, nested, SHAPE } from "./neos.js";
import { closeOverlay, openOverlay, props, theme } from "herdr";

const asked = globalThis[Symbol.for("neos-alius.menus")] ??= new Map();
let serial = 0;
const TITLE = 48;

/** Opens the menu at the pointer, under an optional title; resolves with the chosen action, or null. */
export async function ask(items, cx, title = null) {
  const token = `${Date.now()}-${++serial}`, request = {};
  asked.set(token, request);
  try {
    const id = openOverlay({ mod: "neos-alius", kind: "popup", frame: "none", width: 250, height: 12 + items.length * 31 + (title ? TITLE : 0), props: { menu: token, items, title } });
    for (let n = 0; n < 2400 && !request.done; n++) await cx.sleep(50);
    if (!request.done) closeOverlay(id);
    return request.action ?? null;
  } finally { asked.delete(token); }
}

export class Menu {
  constructor(cx) {
    this.at = 0;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }
  finish(action) {
    const request = asked.get(props()?.menu);
    if (request && !request.done) { request.action = action; request.done = true; }
  }
  choose(action) { this.finish(action); closeOverlay(props().overlay); }
  render() {
    const t = theme(), items = props().items ?? [], title = props().title ?? null;
    return popover(t).id("files-menu").track_focus(this.handle).p(5).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % items.length;
        else if (e.key === "up") this.at = (this.at + items.length - 1) % items.length;
        else if (e.key === "enter") return this.choose(items[this.at].action);
        else if (e.key === "escape") return this.choose(null);
        else return;
        cx.notify();
      })
      .when(title !== null, el => el.child(div().h(TITLE).flex_none().px(8).py(6).text_size(12).text_color(t.muted).child(title)))
      .children(items.map((item, i) => h_flex().id(`files-mi-${i}`).h(31).px(8).gap(9).rounded(nested(SHAPE.lg, 5)).items_center().cursor_pointer()
        .text_color(t.foreground).when(i === this.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
        .on_click(() => this.choose(item.action))
        .child(svg(`mods/${item.icon}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().child(item.label))));
  }
}
