// The Git marks of the tree. Every path here is relative to the panel's folder.
import { isTop } from "./repos.js";

const MAX_GONE = 300;

export const markColor = (mark, t) => mark === "A" ? t.ansi2 : mark === "M" ? t.ansi3 : t.ansi1;

const RANK = { D: 1, A: 2, M: 3, U: 4 };

/** Marks for the tree. top: changes of the repository around the folder; repos: Map of repository → { info }. */
export function summary(top, repos) {
  const files = new Map(), folders = new Map(), gone = [];
  const add = (path, mark) => {
    if (repos.get(path)?.info) return;
    files.set(path, mark);
    if (mark === "D" && gone.length < MAX_GONE) gone.push(path);
    for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) {
      const folder = path.slice(0, at);
      if ((RANK[folders.get(folder)] ?? 0) < RANK[mark]) folders.set(folder, mark);
    }
  };
  for (const [path, mark] of top) add(path, mark);
  for (const [rel, repo] of repos) if (!isTop(rel)) for (const [path, mark] of repo.info?.changes ?? []) add(`${rel}/${path}`, mark);
  return { files, folders, gone };
}

/** Deleted files to list in the folder `prefix`; a folder that is gone whole gives one row with its count. */
export function goneIn(gone, prefix, names) {
  const out = new Map(), start = prefix ? `${prefix}/` : "";
  for (const path of gone) {
    if (!path.startsWith(start)) continue;
    const [name, ...rest] = path.slice(start.length).split("/");
    if (!names.has(name)) out.set(name, (out.get(name) ?? 0) + (rest.length ? 1 : 0));
  }
  return [...out].map(([name, count]) => ({ name, count }));
}
