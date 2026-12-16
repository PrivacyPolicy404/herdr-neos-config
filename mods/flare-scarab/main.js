// Agents in grouped or priority views; parents take their most urgent sub-agent's place.
// A viewed done agent stays in Done until left.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { find, narrow, chevron, button, treeLine, tabNames, icon, RANK, SECTION, withShell, duration, statusMark, agentHead, infoLine, SHAPE, nested, popover } from "./neos.js";
import { agents, terminals, panes, focused, run, theme, shared, setShared, setAgentOrder, openOverlay, closeOverlay, props, window, layout, setBadge, home, readTextFile, watchFolder, checking, exec } from "herdr";

// Claude Code reports done when its turn ends, also while a monitor or a background
// command still runs. Its session file (~/.claude/sessions/<pid>.json) then says
// "shell". Those agents go in shared "agents.shell"; the picker reads it too.
// ponytail: a run_in_background dev server counts as working too; Claude Code doesn't tell them apart.
// ponytail: this computer only; agents on other machines keep Herdr's word.
const SESSIONS = () => `${home()}/.claude/sessions`;
async function readShell() {
  const pid = new Map(terminals().map((t) => [t.address, t.foreground?.pid]));
  const shell = [];
  for (const a of agents()) {
    if (a.app !== "claude-code" || !pid.get(a.address)) continue;
    try {
      if (JSON.parse((await readTextFile(`${SESSIONS()}/${pid.get(a.address)}.json`)) ?? "{}").status === "shell") shell.push(a.address);
    } catch {}
  }
  if (JSON.stringify(shell) !== JSON.stringify(shared("agents.shell") ?? [])) setShared("agents.shell", shell);
}
// What a Claude Code agent runs: its child shells, or the command itself when it
// ran with `exec`. A Monitor writes to a socket, a Bash command to a file.
// ponytail: polls ps and lsof every 3s, a hook-written file if that ever costs.
const age = (e) => {
  const [d, hms] = e.includes("-") ? e.split("-") : [0, e];
  return (hms.split(":").reverse().reduce((s, v, i) => s + v * [1, 60, 3600][i], 0) + d * 86400) * 1000;
};
async function readJobs() {
  const owner = new Map(terminals().map((t) => [String(t.foreground?.pid), t.address]));
  const claude = new Set(agents().filter((a) => a.app === "claude-code").map((a) => a.address));
  const now = Date.now();
  const found = [];
  const ps = await exec("ps", ["-axwwo", "pid=,ppid=,etime=,command="]);
  for (const line of ps.stdout.split("\n")) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/);
    const address = m && owner.get(m[2]);
    if (!address || !claude.has(address) || /^(caffeinate |\S*claude (daemon|bg-spare) )/.test(m[4])) continue;
    const wrapped = m[4].match(/eval '(.*)' < \/dev\/null/)?.[1];
    found.push({ pid: m[1], address, since: now - age(m[3]), cmd: (wrapped ?? m[4]).replaceAll("'\\''", "'").replaceAll("\\012", "\n"), wrapped: wrapped !== undefined });
  }
  const jobs = [];
  if (found.length) {
    const out = await exec("lsof", ["-a", "-d", "0,1", "-Ffnt", "-p", found.map((j) => j.pid).join(",")]);
    let j = null, fd = null, type = null;
    for (const line of out.stdout.split("\n")) {
      if (line[0] === "p") j = found.find((f) => f.pid === line.slice(1));
      else if (line[0] === "f") fd = line.slice(1);
      else if (line[0] === "t") type = line.slice(1);
      else if (line[0] === "n" && j && fd === "0") j.quiet = line === "n/dev/null";
      else if (line[0] === "n" && j && fd === "1") j.kind = type === "unix" || type === "PIPE" || type === "FIFO" ? "monitor" : "shell";
    }
    for (const { wrapped, quiet, ...job } of found) if (wrapped || quiet) jobs.push({ kind: "shell", ...job });
  }
  const by = new Map();
  for (const j of jobs) by.set(j.address, [...(by.get(j.address) ?? []), j]);
  return by;
}

// The folder an agent works in: the repo Claude last edited (claude/hooks/herdr-folder.sh), else its own.
const folderOf = (term) => term?.labels?.["agent.folder"] || term?.foreground?.cwd || term?.cwd || null;

// What the folder's branch changed since it left the default branch, uncommitted work included.
// ponytail: untracked files don't count; git diff sees tracked ones only.
async function readDiff(cwd) {
  const r = await exec("sh", ["-c", 'git --no-optional-locks diff --shortstat "$(git merge-base HEAD origin/HEAD 2>/dev/null || echo HEAD)"'], { cwd });
  if (r.code !== 0) return {};
  return { add: +(r.stdout.match(/(\d+) insertion/)?.[1] ?? 0), del: +(r.stdout.match(/(\d+) deletion/)?.[1] ?? 0) };
}

// The PR of the folder's branch, or PR `number` of `repo` (else the folder's repo): state, checks and review.
const FAILED = new Set(["FAILURE", "ERROR", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"]);
async function readPr(cwd, number = null, repo = null) {
  const which = [...(number ? [number] : []), ...(repo ? ["-R", repo] : [])];
  const r = await exec("gh", ["pr", "view", ...which, "--json", "number,state,url,isDraft,reviewDecision,statusCheckRollup"], { cwd, timeout: 15000 });
  if (r.code !== 0) return null;
  const p = JSON.parse(r.stdout);
  const checks = p.statusCheckRollup ?? [];
  const ci = checks.some((c) => FAILED.has(c.conclusion || c.state)) ? "failing"
    : checks.some((c) => (c.status && c.status !== "COMPLETED") || c.state === "PENDING" || c.state === "EXPECTED") ? "running"
    : checks.length ? "passing" : null;
  return { number: p.number, url: p.url, state: p.isDraft && p.state === "OPEN" ? "DRAFT" : p.state, review: p.reviewDecision || null, ci };
}
// The PR the agent last worked on through gh or a PR link: its agent.pr label
// ("owner/repo#123", or "#123" for the repo it runs in), from claude/mods/usage-meter/hooks/herdr.ts.
const workedOn = (term) => {
  const cwd = term?.foreground?.cwd || term?.cwd;
  const m = cwd && (term.labels?.["agent.pr"] ?? "").match(/^([\w.-]+\/[\w.-]+)?#(\d+)$/);
  return m ? { cwd, repo: m[1] ?? null, number: m[2] } : null;
};

// To the rail (on macOS wide enough for the traffic lights), or back to the width it had.
function toggleSidebar() {
  const width = find(layout(), "sidebar")?.size?.px;
  if (!narrow()) setShared("sidebar.width", width);
  // Mods edited before the rail went by width still read the flag.
  setShared("sidebar.collapsed", !narrow());
  run("layout.resize", { id: "sidebar", px: narrow() ? (shared("sidebar.width") ?? 268) : window()?.platform === "macos" ? 76 : 44 });
}

// A sub-agent without a pane isn't in agents(): its raw word, error counting as
// blocked. It's never done: it reports to its parent, and the parent's done is the news.
const kidStatus = (k, listed) => {
  const s = listed.get(k.address) ?? k.status;
  return s === "error" ? "blocked" : s === "done" ? "idle" : s;
};
const SORTS = [
  { id: "priority", label: "Priority", icon: "clock" },
  { id: "grouped", label: "Grouped by space", icon: "layers" },
];
const sortOf = () => SORTS.find((s) => s.id === shared("agents.sort")) ?? SORTS[0];
const IDLE = 3;
const SECTION_STATUS = { 4: "blocked", 3: "done", 2: "working" };

// The picker (aqua-dolphin) and the status bar (glow-moss) read each agent's line data from here,
// and the status bar the folder → { add, del, pr } map this panel polls.
const LINES = Symbol.for("neos.agentLines");

export default class Agents extends View {
  init(_props, cx) {
    if (props()?.sortMenu) return;
    this.folded = new Set(); // groups shut by hand
    this.opened = new Set(); // agents whose shells, monitors and sub-agents show
    this.pendingPins = JSON.parse(localStorage.getItem("pins") ?? "[]");
    if (!this.pendingPins.length) localStorage.removeItem("pins");
    this.migratingPins = new Set();
    this.jobs = new Map();
    this.git = new Map(); // folder -> { add, del, pr, prAt }
    globalThis[Symbol.for("neos.folderGit")] = this.git;
    this.workedPr = new Map(); // agent -> the PR it last worked on (agent.pr)
    this.workedCache = new Map(); // "cwd|repo#number" -> { pr, at }
    this.idleLimit = IDLE;
    cx.timer.every(30000, (cx) => cx.notify());
    if (checking()) return;
    this.readGit(cx);
    cx.timer.every(20000, (cx) => this.readGit(cx));
    cx.spawn(async () => {
      for (;;) {
        await readShell();
        await watchFolder(SESSIONS());
      }
    });
    cx.timer.every(3000, (cx) => {
      // The git poll pauses while the window is in the background: back in front, run it now.
      const active = window()?.active !== false;
      if (active && this.wasActive === false) this.readGit(cx);
      this.wasActive = active;
      if (this.reading) return;
      this.reading = true;
      cx.spawn(async (cx) => {
        try {
          const jobs = await readJobs();
          const key = (m) => JSON.stringify([...m].map(([a, js]) => [a, js.map((j) => [j.pid, j.kind])]));
          if (key(jobs) !== key(this.jobs)) (this.jobs = jobs), cx.notify();
        } catch {}
        this.reading = false;
      });
    });
  }

  // Diff size every 20s and PR state every 2 min, for each folder an agent is in.
  readGit(cx) {
    if (this.readingGit || window()?.active === false) return;
    this.readingGit = true;
    const mine = new Set(agents().map((a) => a.address));
    const folders = new Set(terminals().filter((t) => mine.has(t.address)).map(folderOf).filter(Boolean));
    cx.spawn(async (cx) => {
      try {
        for (const f of folders) {
          const old = this.git.get(f) ?? { prAt: 0 };
          const next = { ...old, ...(await readDiff(f).catch(() => ({}))) };
          if (Date.now() - old.prAt > 120000) Object.assign(next, { pr: await readPr(f).catch(() => old.pr), prAt: Date.now() });
          this.git.set(f, next);
          if (next.add !== old.add || next.del !== old.del || JSON.stringify(next.pr) !== JSON.stringify(old.pr)) cx.notify();
        }
        // The PR each agent last worked on, for agents whose folder's branch has none (a
        // stack split from a checkout on develop): each one every 2 min, like the others.
        for (const term of terminals().filter((x) => mine.has(x.address))) {
          const ref = workedOn(term);
          const key = ref && `${ref.cwd}|${ref.repo ?? ""}#${ref.number}`;
          const old = key && (this.workedCache.get(key) ?? { at: 0 });
          if (key && Date.now() - old.at > 120000) this.workedCache.set(key, { pr: await readPr(ref.cwd, ref.number, ref.repo).catch(() => old.pr), at: Date.now() });
          const pr = (key && this.workedCache.get(key).pr) ?? null;
          if (JSON.stringify(pr) !== JSON.stringify(this.workedPr.get(term.address) ?? null)) {
            this.workedPr.set(term.address, pr);
            cx.notify();
          }
        }
      } finally {
        this.readingGit = false;
      }
    });
  }

  // Keep offline pins until their terminal returns, and keep each pending until
  // core echoes the label so a failed write doesn't erase the old pin.
  migratePins(all) {
    const listed = new Map(all.filter((t) => t.state === "live").map((t) => [t.address, t]));
    const pending = this.pendingPins.filter((address) => {
      const terminal = listed.get(address);
      if (!terminal) return true;
      if (terminal.labels?.["herdr.pinned"]) return false;
      if (!this.migratingPins.has(address)) {
        this.migratingPins.add(address);
        run("terminal.pin", { terminal: address, pinned: true });
      }
      return true;
    });
    if (pending.length === this.pendingPins.length) return;
    this.pendingPins = pending;
    if (pending.length) localStorage.setItem("pins", JSON.stringify(pending));
    else localStorage.removeItem("pins");
  }

  since(a) {
    return a.since ?? 0;
  }

  // Looking at a done agent makes it idle; it stays with Done until you leave
  // it rather than drop away under you. Any other change moves it at once.
  hold(list) {
    const cur = list.find((a) => a.focused);
    const same = cur && cur.address === this.held?.address;
    // Arriving, or any change but done turning idle, sets what it was.
    if (!same || cur.status !== "idle") this.held = cur ? { address: cur.address, rank: RANK[cur.status] ?? 0 } : null;
  }

  rank(a) {
    const sawDone = a.address === this.held?.address && this.held.rank === RANK.done && a.status === "idle";
    return sawDone ? RANK.done : RANK[a.status] ?? 0;
  }

  sortMenu(t) {
    const on = sortOf().id;
    return popover(t)
      .p(6)
      .text_size(12.8)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("Sort agents"))
      .children(SORTS.map((s) => h_flex()
        .id(`sort-${s.id}`)
        .h(31)
        .px(8)
        .gap(9)
        .rounded(nested(SHAPE.lg, 6))
        .items_center()
        .text_color(t.foreground)
        .hover((el) => el.bg(t.hover))
        .on_click(() => {
          setShared("agents.sort", s.id);
          closeOverlay(props().overlay);
        })
        .child(svg(`mods/workspace-chrome/${s.icon}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().child(s.label))
        .when(s.id === on, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(14).flex_none().text_color(t.foreground)))));
  }

  // Under Idle, centered: IDLE more rows, all of them, or back to the first IDLE.
  more(t, total) {
    const more = (id, label, icon, limit) => button(t, id, (_e, cx) => { this.idleLimit = limit; cx.notify(); },
      [icon && svg(icon).size(11).flex_none(), label], { variant: "text", tone: t.dim });
    return h_flex()
      .h(28)
      .px(2)
      .gap(2)
      .flex_none()
      .items_center()
      .justify_center()
      .children([
        ...(this.idleLimit < total ? [
          more("idle-more", "Show more", "mods/workspace-chrome/chevron-down.svg", this.idleLimit + IDLE),
          more("idle-all", `Show all ${total}`, null, Infinity),
        ] : []),
        ...(this.idleLimit > IDLE ? [more("idle-less", "Show less", "icons/chevron-up.svg", IDLE)] : []),
      ]);
  }

  peek(addr) {
    run("terminal.peek", { terminal: addr });
  }

  // Live sub-agents of `addr`, depth first, each with the tree lines in front of it.
  // `more`: rows follow the last one (its jobs), so it isn't last.
  tree(all, addr, lead = [], more = false) {
    const kids = all.filter((k) => k.parent === addr && k.state === "live");
    return kids.flatMap((k, i) => {
      const last = i === kids.length - 1 && !more;
      return [
        { t: k, lines: [...lead, last ? "└" : "├"], first: i === 0 },
        ...this.tree(all, k.address, [...lead, last ? "" : "│"]),
      ];
    });
  }

  subRow(t, s, shown, compact) {
    const k = s.t;
    const st = kidStatus(k, this.listed);
    const pic = icon(k.program, 14, t.foreground);
    const on = k.address === shown;
    return h_flex()
      .id(`sub-${k.address}`)
      .pl(39)
      .pr(8)
      .rounded(SHAPE.md)
      .h(26)
      .flex_none()
      .gap(0)
      .items_center()
      .text_size(12.5)
      .when(on, (el) => el.bg(t.raised))
      .hover((s) => s.bg(t.hover))
      .on_click(() => this.peek(k.address))
      .children(this.lines(t, s))
      .when(Boolean(pic), el => el.child(div().mr(8).child(pic)))
      .child(div().flex_1().truncate().text_color(on ? t.foreground : t.muted).child(k.name || k.template || k.program?.name || k.address))
      .child(this.status(t, { status: st }, compact));
  }

  // A first row's own column reaches up under the row above.
  lines(t, s) {
    return s.lines.map((l, i) => treeLine(t, l, { width: 13, mid: 13, rise: s.first && i === s.lines.length - 1 ? 4 : 0 }));
  }

  // A shell or monitor the agent runs: its command and how long it has run.
  jobRow(t, s, now) {
    const j = s.job;
    const monitor = j.kind === "monitor";
    return h_flex()
      .id(`job-${j.pid}`)
      .pl(39)
      .pr(8)
      .rounded(SHAPE.md)
      .h(26)
      .flex_none()
      .items_center()
      .text_size(12.5)
      .hover((el) => el.bg(t.hover))
      .tooltip(`${monitor ? "Monitor" : "Shell"}: ${j.cmd}`)
      .on_click(() => run("pane.focus", { pane: j.pane }))
      .children(this.lines(t, s))
      .child(svg(`mods/workspace-chrome/${monitor ? "monitor" : "terminal"}.svg`).size(14).mr(8).flex_none().text_color(t.muted))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(j.cmd.split("\n")[0].replace(/^cd \S+ && /, "")))
      .child(div().flex_none().ml(6).text_size(11).text_color(t.dim).child(duration(now - j.since)));
  }

  status(t, a, compact = false) {
    return statusMark(t, a.status, compact);
  }

  render(cx) {
    const t = theme();
    if (props()?.sortMenu) return this.sortMenu(t);
    const collapsed = narrow();
    const sort = sortOf();
    let list = withShell(agents());
    this.listed = new Map(list.map((a) => [a.address, a.status]));
    // Dock badge: how many agents finished while you weren't looking.
    const done = list.filter((a) => a.status === "done").length;
    if (done !== this.badge) setBadge(done ? String(done) : null), (this.badge = done);
    const all = terminals();
    this.migratePins(all);
    const shown = focused()?.agent;
    const now = Date.now();
    this.hold(list);
    const byPriority = sort.id === "priority";
    const urgency = new Map(list.map((a) => [a.address, Math.max(this.rank(a), ...this.tree(all, a.address).map((s) => RANK[kidStatus(s.t, this.listed)] ?? 0))]));
    const rankOf = (a) => urgency.get(a.address);
    if (byPriority) list = [...list].sort((x, y) => rankOf(y) - rankOf(x) || this.since(y) - this.since(x) || y.seq - x.seq);
    const pinned = list.filter((a) => a.pinned);
    const rest = list.filter((a) => !a.pinned);
    list = [...pinned, ...rest];
    setAgentOrder(list.map((a) => a.address));

    const withKids = (a, i) => {
      const jobs = collapsed ? [] : this.jobs.get(a.address) ?? [];
      const kids = collapsed ? [] : this.tree(all, a.address, [], jobs.length > 0);
      const subs = [
        ...kids,
        ...jobs.map((j, n) => ({ job: { ...j, pane: a.pane }, lines: [n === jobs.length - 1 ? "└" : "├"], first: n === 0 && !kids.length })),
      ];
      const r = row(a, i, subs);
      if (!this.opened.has(a.address)) return [r];
      return [r, ...subs.map((s) => (s.job ? this.jobRow(t, s, now) : this.subRow(t, s, shown, byPriority)))];
    };

    // The fold chevron; folded, the count too, colored by the most urgent one (shells and monitors only while the agent works).
    const fold = (a, subs) => {
      const sts = subs.map((s) => (s.job ? (a.status === "working" ? "working" : null) : kidStatus(s.t, this.listed)));
      const top = sts.reduce((m, s) => ((RANK[s] ?? 0) > (RANK[m] ?? 0) ? s : m), null);
      const open = this.opened.has(a.address);
      return div()
        .id(`fold-${a.address}`)
        .h(18)
        .px(3)
        .gap(3)
        .flex()
        .items_center()
        .rounded_full()
        .text_size(11)
        .text_color(open ? t.dim : (t[top] ?? t.dim))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          open ? this.opened.delete(a.address) : this.opened.add(a.address);
          cx.notify();
        })
        .child(chevron(open))
        .when(!open, (el) => el.child(String(subs.length)));
    };

    // A row reads "space \u00b7 detail": the detail is a tab someone named or the
    // agent's own title, never an automatic tab number unless two rows would
    // otherwise read the same.
    // Read the pane snapshot once: every host read copies the whole list into JS.
    const paneList = panes();
    const tabLabels = tabNames(paneList);
    const labels = new Map(list.map(a => [a.address, tabLabels.get(a.tab) ?? (a.title || a.program?.name || "")]));
    const label = (a) => labels.get(a.address);
    const detail = new Map(list.map(a => [a.address, /^\d+$/.test(label(a)) ? null : label(a)]));
    const seen = {};
    for (const a of list) { const k = `${a.space_name}\u0000${detail.get(a.address) ?? ""}`; seen[k] = (seen[k] ?? 0) + 1; }
    for (const a of list) {
      if (detail.get(a.address) == null && seen[`${a.space_name}\u0000`] > 1) detail.set(a.address, label(a));
    }

    // A row's second line: what the agent does now or said last, its folder's diff and PR, its context fill.
    // The message and the fill come from claude/mods/usage-meter/hooks/herdr.ts.
    const byAddr = new Map(all.map((term) => [term.address, term]));
    const branchOf = new Map(paneList.map((p) => [p.pane, p.branch]));
    // A folder's diff and PR show on one row: the agent that edited there (agent.folder), else the latest one in it.
    const owner = new Map();
    for (const a of [...list].sort((x, y) => this.since(y) - this.since(x))) {
      const term = byAddr.get(a.address);
      const f = folderOf(term);
      const edited = Boolean(term?.labels?.["agent.folder"]);
      if (f && (!owner.has(f) || (edited && !owner.get(f).edited))) owner.set(f, { address: a.address, edited });
    }
    const lineOf = (a) => {
      const term = byAddr.get(a.address);
      // Needs you: the question it asks (agent.ask), else Herdr's word without its "answer:".
      // Working: nothing, the line shows where it works. Else: the last line it said.
      // An absolute path reads as its last part: "Reading main.js", not the whole folder chain.
      const said = a.status === "blocked" ? term?.labels?.["agent.ask"] || term?.report?.msg?.replace(/^answer:\s*/i, "")
        : a.status === "working" ? null
        : term?.labels?.["agent.last"] || term?.report?.msg;
      const msg = said?.replace(/(?<![^\s("'`])(?:[~.]*\/|[^\s/]+\/[^\s/]+\/)(?:[^\s/]+\/)*([^\s/]+)/g, "$1");
      const branch = branchOf.get(a.pane);
      const f = folderOf(term);
      const g = owner.get(f)?.address === a.address ? this.git.get(f) : null;
      return {
        msg, place: branch || f?.split("/").pop(), branch: Boolean(branch),
        add: g?.add ?? 0, del: g?.del ?? 0, pr: g?.pr ?? this.workedPr.get(a.address) ?? null,
        ctx: Number(term?.labels?.["agent.context"]) || 0, idle: a.status === "idle", since: this.since(a),
      };
    };
    const lines = new Map(list.map((a) => [a.address, lineOf(a)]));
    globalThis[LINES] = lines;
    const info = (a) => infoLine(t, a.address, lines.get(a.address));

    const row = (a, i, subs = []) => {
      const pic = icon(a.program, 16, t.foreground);
      const more = detail.get(a.address);
      // An agent on another machine (`vps/t7`) says which.
      const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
      if (collapsed) {
        return h_flex()
          .id(`ag-${a.address}`)
          .h(26)
          .px(8)
          .flex_none()
          .items_center()
          .gap(4)
          .hover((s) => s.bg(t.hover))
          .on_click(() => run("pane.focus", { pane: a.pane }))
          .child(div().flex_1().min_w(0).whitespace_nowrap().text_right().text_color(t.muted).child(String(i + 1)))
          .child(h_flex().w(14).flex_none().items_center().justify_center().child(this.status(t, a, true)));
      }
      const when = this.since(a);
      const idle = a.status === "idle" && !a.focused;
      const isPinned = a.pinned;
      const pin = div()
        .id(`pin-${a.address}`)
        .flex_none()
        .p(2)
        .rounded_full()
        .text_color(t.dim)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(isPinned ? "Unpin" : "Pin to the top")
        .on_click((_e, cx) => {
          cx.stop_propagation();
          run("terminal.pin", { terminal: a.address, pinned: !isPinned });
          // The row moves away from under the pointer, and no hover-out comes.
          this.hovered = null;
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/${isPinned ? "pin-off" : "pin"}.svg`).size(13));
      // Under a space header the space goes without saying; an automatic tab number says nothing.
      // Without a space header above (priority, pinned) the row names its space.
      const full = byPriority || isPinned;
      const name = full ? a.space_name || label(a) : more ?? (/^\d+$/.test(label(a)) ? a.program?.name || label(a) : label(a));
      const line2 = info(a);
      const hovered = this.hovered === a.address;
      return v_flex()
        .id(`ag-${a.address}`)
        .px(8)
        .py(line2 ? 5 : 0)
        .min_h(30)
        .flex_none()
        .gap(1)
        .justify_center()
        .rounded(SHAPE.md)
        .when(a.focused, (el) => el.bg(t.selected))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_hover((on, cx) => {
          if (on) this.hovered = a.address;
          else if (this.hovered === a.address) this.hovered = null;
          cx.notify();
        })
        .on_click(() => run("pane.focus", { pane: a.pane }))
        .child(agentHead(t, a, {
          name,
          detail: full ? more : null,
          since: hovered ? null : when,
          max: full && more ? 120 : 200,
          muted: idle,
          compact: byPriority && !isPinned,
          pic: pic && div().id(`agent-fold-${a.address}`)
            .when(subs.length > 0, el => el.on_click((_e, cx) => {
              cx.stop_propagation();
              this.opened.has(a.address) ? this.opened.delete(a.address) : this.opened.add(a.address);
              cx.notify();
            })).child(pic),
          extras: [
            machine && div().text_size(10).text_color(t.dim).child(machine),
            subs.length > 0 && fold(a, subs),
            hovered && pin,
          ].filter(Boolean),
        }))
        .when(Boolean(line2), (el) => el.child(line2));
    };

    // Groups in list order: spaces (grouped) or priority sections. Agents of a
    // space are next to each other in agents(), so neighbours make a group.
    const groups = pinned.length ? [{ id: "pinned", label: "Pinned", status: null, members: pinned }] : [];
    for (const a of rest) {
      const r = rankOf(a) || RANK.idle;
      const id = byPriority ? `sec-${r}` : `sp-${a.space}`;
      if (groups.at(-1)?.id === id) groups.at(-1).members.push(a);
      else groups.push({ id, label: byPriority ? SECTION[r] : a.space_name || "", status: byPriority ? SECTION_STATUS[r] : null, members: [a] });
    }

    // A group's header; it folds the group. Folded, it says how many and the most urgent state.
    const header = (g) => {
      const open = !this.folded.has(g.id);
      const top = g.members.reduce((m, a) => ((RANK[a.status] ?? 0) > (RANK[m] ?? 0) ? a.status : m), null);
      return h_flex()
        .id(g.id)
        .px(8)
        .pt(4)
        .h(26)
        .flex_none()
        .gap(6)
        .items_center()
        .text_size(11)
        .font_medium()
        .cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => {
          open ? this.folded.add(g.id) : this.folded.delete(g.id);
          cx.notify();
        })
        .child(div().truncate().text_color(t[g.status] ?? t.dim).child(g.label))
        .when(byPriority || !open, (el) => el.child(div().text_color(t[g.status] ?? t.dim).child(String(g.members.length))))
        .child(div().flex_1())
        .when(!open, (el) => el
          .when(!byPriority && top && top !== "idle", (el) => el.child(this.status(t, { status: top }, true)))
          .child(svg("mods/workspace-chrome/chevron-right.svg").size(11).flex_none().text_color(t[g.status] ?? t.dim)));
    };
    // Idle (priority view) shows IDLE rows at first; the focused agent always shows.
    const rows = collapsed
      ? list.flatMap(withKids)
      : groups.flatMap((g) => {
        if (this.folded.has(g.id)) return [header(g)];
        const capped = byPriority && g.id === `sec-${RANK.idle}` && g.members.length > IDLE;
        const shown = capped ? g.members.filter((a, i) => i < this.idleLimit || a.focused) : g.members;
        return [header(g), ...shown.flatMap(withKids), ...(capped ? [this.more(t, g.members.length)] : [])];
      });

    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(13)
      .when(!collapsed, (el) =>
        el.child(
          h_flex()
            .pl(16)
            .pr(12)
            .h(30)
            .pt(8)
            .flex_none()
            .items_center()
            .justify_between()
            .child(h_flex().gap(6).items_center().text_size(11.5).font_medium().text_color(t.dim)
              .child("Agents")
              .when(agents().length > 0, (el) => el.child(div().opacity(0.7).child(String(agents().length)))))
            .child(
              div()
                .id("ag-sort")
                .size(22)
                .flex_none()
                .flex()
                .items_center()
                .justify_center()
                .rounded_full()
                .text_color(t.dim)
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_click(() => openOverlay({ mod: "flare-scarab", kind: "popup", frame: "none", width: 200, height: 140, props: { sortMenu: true } }))
                .tooltip(`Sort agents: ${sort.label}`)
                .child(svg(`mods/workspace-chrome/${sort.icon}.svg`).size(14)),
            ),
        ),
      )
      .when(list.length === 0 && !collapsed, (el) =>
        el.child(div().px(12).text_size(12).text_color(t.dim).child("No agent status yet. Agents show up here when they report their status. Older versions and agents inside tmux may not.")),
      )
      .child(v_flex().id("ag-list").flex_1().min_h(0).px(collapsed ? 0 : 8).overflow_y_scrollbar().mode("scrolling").children(rows).when(!collapsed, (el) => el.child(div().h(8).flex_none())))
      .when(collapsed, (el) =>
        el.child(
          h_flex()
            .h(28)
            .items_center()
            .justify_center()
            .child(
              div()
                .id("collapse")
                .text_size(13)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click(toggleSidebar)
                .child("»"),
            ),
        ),
      );
  }
}
