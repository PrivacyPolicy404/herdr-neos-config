# herdr-neos-config

My [Herdr](https://herdr.dev) config: settings, keys, Catppuccin themes, the `neos` layout and the mods it uses. Names come from Elemental HERO Neos and the Neo-Spacians.

![The neos layout with three spaces, eight agents and two PRs](shots/overview.png)

## Install

```sh
git clone git@github.com:glpecile/herdr-neos-config.git ~/Developer/herdr-neos-config
~/Developer/herdr-neos-config/install.sh
herdr-app do layout.switch --name neos   # once per machine
```

`install.sh` links each file you own into `~/.config/herdr-app/`: `settings.json`, `keys.json`, `themes/*.json`, `layouts/*.json`, `icons/*.svg` and `mods/*/`. Herdr updates its stock layouts, mods and themes and writes its own state there, so the folders stay real. Existing files become `*.bak`. Re-run it after you add a mod, an icon, a theme or a layout.

Some mods read terminal labels that Claude Code sets (`agent.folder`, `agent.session`, `agent.last`, `agent.context`, `agent.ask`, `agent.pr`). Those hooks live in my private dotfiles. Without them, the mods still work and show less.

## Layout

`neos` is a clone of `main` without the sidebar toggle button (`cmd-b` still toggles the sidebar). It has no pane header. Panes you are not in fade (`veil` 0.15).

Corners come from one scale, `SHAPE` in `lib/neos.js`: xs 4, sm 8, md 12 (rows, cards, text fields), lg 16 (panes, panels, menus) and xl 20 (dialogs). Buttons, tabs and labels are pills, and `chip(h)` makes a label pill. A rounded child inside a rounded parent takes `nested(outer, inset)`. Our menus and the picker draw their own frame (`frame: "none"`, `popover()`). Herdr's toast frame and its stock dialogs keep Herdr's corners.

## Mods

Each mod is a clone of a stock Herdr mod. Clones get no Herdr updates.

- `air-hummingbird` (clone of `workspace-chrome`): no sidebar toggle button. The top row is a search field (the Herdr icon, Search and the picker's key, as in Herdr 0.1.19's sidebar) in the card fill. A click opens `aqua-dolphin`.

  ![air-hummingbird](shots/air-hummingbird.png)

- `neo-space` (clone of `spaces`): shows spaces in order and where each tab lives, not agent state. A space groups work, not a folder, so it shows no folder, branch or color. Every space is a rounded surface in the card fill, with no border and 4 px between spaces. Folded, it shows its name and tab count (highlighted when you are in it). Open, its tabs hang under the name from a tree line (├ for each tab, a rounded └ for the last), each with its folder and `@branch`, and the active tab is highlighted. Opening a space only adds its tabs, so nothing above it moves. Tabs and spaces keep their ↑ahead ↓behind. Click a tab to show it. Right-click a tab or a space to rename it or copy its name. While an open space's tabs scroll by, its header sticks to the top of the list in the card's fill, with a quiet line under it, and the next space's header pushes it away, as in Slack.

  ![neo-space](shots/neo-space.png)

- `aqua-dolphin` (clone of `picker`, `cmd-p` and `cmd-k`): opens as a centered Herdr dialog, which dims the window. It lists agents first, in the Agents panel's priority sections, and opens on the most urgent agent you are not in. All spaces fold below. A tab has the same name here as in the tab strip: an unnamed tab shows its agent's title, not its number. Its agent rows use the Agents panel's row parts from `lib/neos.js`, and each agent's line data, which `flare-scarab` puts on `globalThis`. The search also matches an agent's terminal title, which is the session name in Claude Code, and its PR number (`12273` or `#12273`). `cmd-]` and `cmd-[` step through agents in that order. The space tile shows the first letter or digit of the name, so a name that starts with an emoji gets a letter.

  ![aqua-dolphin](shots/aqua-dolphin.png)

- `flare-scarab` (clone of `agents`): the agent count moves from the status bar to the Agents header. The Dock icon shows how many agents are `done` (finished while you were not looking). Under each agent, a second line shows the question it asks you (Needs you) or the last line of its last answer; while it works, and else, its branch or folder. Then come the diff of its folder's branch since `origin/HEAD` (uncommitted work too) and its PR, colored by checks and review (click to open), on one agent per folder (the one that edited there). An agent without one shows the last PR it worked on (`agent.pr`). Last is its context fill as a number (yellow from 60%, red from 80%). Under a Claude Code agent, it lists the shells and monitors that the agent runs, with tree lines and a fold chevron as for sub-agents. These rows start folded, and the chevron shows how many there are. A terminal icon is a shell, a screen icon is a monitor. Hover a row to see the full command. In the priority view, Idle shows 3 agents (and the focused one), with Show more (3 more) and Show all below, plus Show less (`icons/chevron-up.svg`) once more than 3 show. Times and counts use GeistMono NF.

  ![flare-scarab](shots/flare-scarab.png)

- `glow-moss` (clone of `workspace-status`): the status bar shows the computer's name (click it to read the name again), the focused pane's folder, its repo and branch as `owner/name@branch` after a GitHub icon (from the `origin` remote; a click opens the repo, and a folder with no web `origin` shows only the branch), then the PR of each pane in the focused tab, the focused one first and each PR once (a pull-request icon in the PR's color, then its number; a click opens it), and Commands (`icons/command.svg`). When a terminal with `agent.session` shows a shell (after a crash or reboot), it posts one Resume lost agents toast. The toast, or the palette entry of the same name, types `claude --resume <id>` into each such terminal.

  ![glow-moss](shots/glow-moss.png)

- `grand-mole` (clone of `toast`): an x button dismisses a notification without running its action. A sideways swipe (two fingers or a mouse drag) of 80 px dismisses it too.

  ![grand-mole](shots/grand-mole.png)

- `dark-panther` (clone of `menu`): a pane's menu has Rename, a tab's and a space's menu have Copy name, and shortcuts show as `⌘⇧D`.

  ![dark-panther](shots/dark-panther.png)

- `brave-neos` (clone of `tabs`): a space's menu has New tab (as `cmd-t` there). A tab's rename (double-click, its menu or `f2`) starts with the name the tab shows, selected. Herdr's own rename starts empty on a tab it named. The Changes button shows the Changes panel's `+N −N`, shared by `neos-knight` as `changes.lines`.

  ![brave-neos](shots/brave-neos.png)

- `neos-alius` (clone of `files`): files open in tabs, which stay when you move to another space or machine and after a restart. Markdown is rendered, with a Source button, and a link to another file opens in a tab. Search finds files by name in the whole project, and in every repository inside the folder; Enter opens the first one. The pills under it (`.md`, `.ts`, `.json`…, the most common types in the project) keep only those types, as does typing `.ts` or `*.ts`, and the search icon finds text in the open file. Right-click a file to download it to this computer from any machine, open it in a pane or a tab, or copy its contents or path. A folder downloads too, up to 500 MB compressed (a large one asks first), without `.git`, `node_modules`, `.venv`, `__pycache__` and links. A pane already on screen takes the file as another tab, and the × at its right end closes it. Ctrl+wheel (`cmd` on macOS) or − and + zoom documents and images; click the percentage to reset. Ctrl-click (`cmd` on macOS) a file path in a remote terminal to open it here at its line; a path needs a slash to be a link. A local path opens in its default app, as in stock Herdr; turn on Settings → Look → Open local links in Files to open those here too. Each file type has its own icon, in a color of the theme. Names take the color of their Git state: added, modified, deleted or in conflict; a deleted file stays in its folder, struck through, and a folder takes the color of what changed inside. Each repository inside the folder (up to three levels down, 40 at most) shows its branch, commits to push and pull, and number of changed files. Images are drawn, and a PDF, a video or an Office file opens in its default app. A changed file shows a Changes → link above it, which opens its diff in the Changes panel, as a click on a deleted file does. `cmd-shift-b` or `cmd-alt-b` toggles the side panel (Files, Changes, Graph and Timeline).

  ![neos-alius](shots/neos-alius.png)

- `neos-knight` (clone of `changes`): when the focused terminal has an `agent.folder` label, it shows that repo, not the pane's folder, so the panel follows Claude into a worktree. In a folder with several repositories, each one is a row that unfolds to its changed files; a click on a file shows its diff, and the commit field commits to the project named beside it. Projects without changes stay behind one row. Click a diff line while an agent's terminal is focused to write a comment: Enter sends `path:line comment` to that agent with `hc send`, Esc cancels. A plain shell gets no comment field.

  ![neos-knight](shots/neos-knight.png)

- `chaos-neos`: the Graph panel, next to Changes. It draws the commit graph of the same repo as `neos-knight` (the focused agent's `agent.folder`, else the pane's folder): lanes in the theme's colors, branch, remote and tag pills, and a relative date. All branches or Current, and Remotes on or off, are kept. Hover a commit to see its author, short sha and date. Click it to list its files with `+N −N`. It reads again when HEAD or a ref changes. In a folder with several repositories, each one is a row that unfolds to its graph.

  ![chaos-neos](shots/chaos-neos.png)

- `neos-wiseman`: the Timeline panel. It shows the focused Claude Code agent's session (or the last one you focused) from its transcript in `~/.claude/projects`. Each prompt is a card with its time. Under it, the turn's tool calls fold into one row (`5 tool calls  Edit 2 · Bash 2 · 1 failed` and the time they took), then the last reply and the turn's length. Click a row to open it: the full prompt, one line per tool call, or the reply as Markdown. Sessions lists the folder's past sessions. Click one to read it, or Resume to open it in a new tab with `claude --resume`. It reads only the new lines of a transcript and keeps the last 200 turns.

  ![neos-wiseman](shots/neos-wiseman.png)

- `air-neos`: Safari's tab keys. `cmd-1` to `cmd-8` show that tab, and `ctrl-1` to `ctrl-8` that space. A number past the last one does nothing. `cmd-9` and `ctrl-9` show the last tab or space. Settled tabs do not count. It has nothing to show: it is a 0 px block in the `neos` layout, so it gets its keys.

- `dark-neos`: dims the window behind the command palette (`cmd-shift-p`) with a dark full-window layer. The layer closes when `herdr-app status` no longer lists the palette. A palette opened another way does not dim.

  ![dark-neos](shots/dark-neos.png)

## Icons

The clones load their icons from `mods/workspace-chrome/` (`neos-alius` from `mods/files/`), because Herdr does not load icons through a symlinked folder. A linked file in a real folder loads, so `icons/*.svg` are linked one by one. `icons/neos-clock.svg` is the working sign in `flare-scarab`, `aqua-dolphin` and `brave-neos`: a clock hand that turns. `icons/file-*.svg` are the file types in `neos-alius`, from [Lucide](https://lucide.dev) (ISC) and, for the languages and tools, [Simple Icons](https://simpleicons.org) (CC0); `mods/neos-alius/icons.js` maps each extension to an icon and a theme color.

## Demo

The shots come from a demo Herdr with Yu-Gi-Oh data: fake repos under `~/duels`, fake agents (`demo/agent.sh`), a fake `gh` (`demo/bin/gh`) and a fake computer name (`demo/bin/scutil`). It has its own home, core (`HC_SESSION=nd`) and app home, so it never touches your window or terminals.

```sh
demo/demo.sh up      # build it fresh and open the window
eval "$(demo/demo.sh env)"   # then herdr-app and hc talk to the demo
demo/demo.sh shoot   # up, save every shot to shots/, down
demo/demo.sh down    # close the window and stop its core
```

`demo/world.sh` makes the spaces, tabs and agents. `demo/repos.sh` makes the repos. `demo/neos-demo` is a demo-only mod that opens menus without a click (`herdr-app do neos-demo.pane`). The demo copies `flare-scarab` and `neos-alius` with one line changed each (`patch` in `demo/demo.sh`): the Agents panel reads git while the window is in the background, and Files opens `src/fusion.ts`. A `shoot` takes about two minutes, because PRs and the done toast need time.
