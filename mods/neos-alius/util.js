// Pure helpers: paths, search, Markdown splitting. No host calls here.
export const isMarkdown = path => /\.(md|mdx|markdown|mdown)$/i.test(path);
export const basename = path => path.split(/[\\/]/).pop() || path;
export const dirname = path => path.replace(/[\\/][^\\/]*$/, "") || "/";
export const under = (root, path) => `${/[\\/]$/.test(root) ? root : root + "/"}${path}`;
// Single quotes for PowerShell, which reads curly single quotes as quotes too.
export const psq = text => "'" + String(text).replace(/['‘’‚‛]/g, "$&$&") + "'";

/** A link in a document: { url } for the browser, { path } for a file, null for an anchor. */
export function resolveLink(link, from) {
  if (/^file:\/\//i.test(link)) link = link.replace(/^file:\/\/(localhost)?/i, "").replace(/^\/([a-z]:)/i, "$1");
  else if (/^[a-z][a-z0-9+.-]+:/i.test(link)) return { url: link };
  link = link.replace(/[?#].*$/, "");
  if (!link) return null;
  try { link = decodeURIComponent(link); } catch {}
  const full = /^([a-z]:)?[\\/]/i.test(link) ? link : under(dirname(from), link);
  const drive = full.match(/^[a-z]:/i)?.[0] ?? "", out = [];
  for (const part of full.slice(drive.length).split(/[\\/]/)) {
    if (part === "..") out.pop();
    else if (part && part !== ".") out.push(part);
  }
  return { path: `${drive}/${out.join("/")}` };
}

/** Front matter is not Markdown: shown as a YAML block instead of a broken heading. */
export function frontMatter(text) {
  text = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const m = text.match(/^---\n([\s\S]*?)\n---(\n|$)/);
  return m ? "```yaml\n" + m[1] + "\n```\n" + text.slice(m[0].length) : text;
}

export function matches(text, query, limit = 1000) {
  const out = [];
  if (!query) return out;
  const re = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
  for (let m; out.length < limit && (m = re.exec(text));) out.push({ start: m.index, end: m.index + m[0].length });
  return out;
}

/** Pieces that render on their own, so a search can scroll to one. Never cuts a code fence. */
export function sections(text) {
  const out = [];
  let start = 0, at = 0, fence = null, blank = false;
  for (const line of text.split("\n")) {
    const mark = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
    if (!fence && at > start && (/^#{1,6}\s/.test(line) || (blank && at - start > 1500 && /^[A-Za-zÀ-ÿ*_`[]/.test(line) && !/^[*]\s/.test(line)))) {
      out.push({ start, text: text.slice(start, at) });
      start = at;
    }
    if (mark && !fence) fence = mark;
    else if (mark && mark[0] === fence[0] && mark.length >= fence.length && !line.trim().slice(mark.length)) fence = null;
    blank = !line.trim();
    at += line.length + 1;
  }
  if (start < text.length) out.push({ start, text: text.slice(start) });
  return out;
}

export const extension = path => isMarkdown(path) ? "md" : basename(path).match(/[^.]\.([a-z0-9]{1,8})$/i)?.[1].toLowerCase() ?? "";

/**
 * Searches `paths` a slice at a time; `pause` runs between slices and ends the search when it gives
 * false. Every word must appear in the path. ".ts" or "*.ts" finds an extension or a name that
 * starts so. types: a Set of extensions. keep: a last test of each path. Names that match come before folders that do.
 */
export async function rank(paths, query, types, keep, pause, limit = 1000) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean).map(w => w.replace(/^\*(?=\.)/, "")), hits = [];
  for (let from = 0; from < paths.length; from += 2000) {
    if (from && !(await pause())) return null;
    for (const path of paths.slice(from, from + 2000)) {
      if (types.size && !types.has(extension(path))) continue;
      const lower = path.toLowerCase(), name = lower.slice(lower.lastIndexOf("/") + 1);
      let score = 0;
      for (const w of words) {
        const at = w[0] === "." ? (lower.endsWith(w) || name.startsWith(w) ? 0 : -1) : name.startsWith(w) ? 0 : name.includes(w) ? 1 : lower.includes(w) ? 3 : -1;
        if (at < 0) { score = -1; break; }
        score += at;
      }
      if (score >= 0 && keep(path)) hits.push({ path, score });
    }
  }
  if (hits.length > 5000 && !(await pause())) return null;
  hits.sort((a, b) => a.score - b.score || a.path.length - b.path.length || (a.path < b.path ? -1 : 1));
  return { paths: hits.slice(0, limit).map(h => h.path), more: hits.length > limit };
}

/** The most common extensions, "md" first: [extension, count]. */
export async function commonTypes(paths, pause, limit = 12) {
  const count = new Map();
  for (let from = 0; from < paths.length; from += 2000) {
    if (from && !(await pause())) return [];
    for (const path of paths.slice(from, from + 2000)) {
      const ext = extension(path);
      if (ext) count.set(ext, (count.get(ext) ?? 0) + 1);
    }
  }
  return [...count].sort(([a, x], [b, y]) => Number(b === "md") - Number(a === "md") || y - x || (a < b ? -1 : 1)).slice(0, limit);
}

/** The shared key a clicked link is handed over in. */
export const OPEN = "neos-alius.open";
export const isSvg = path => /\.svg$/i.test(path);
export const isImage = path => /\.(png|jpe?g|gif|webp|bmp|tiff?|ico|svg)$/i.test(path);
// Types that only show content. Anything else could run, so it is never started from here.
export const isDocument = path => isImage(path) || /\.(pdf|docx?|xlsx?|pptx?|od[tsp]|csv|txt|md|html?|mp4|mov|mkv|webm|mp3|wav|flac|ogg|m4a)$/i.test(path);

/**
 * The spellings of a clicked path to look up, longest first: as written, without the punctuation
 * of the sentence around it, without its line suffix, and then without its last words, because
 * Herdr's detector lets a path run on over spaces.
 */
export function linkPaths(raw) {
  const uri = raw.match(/^file:\/\/[^/]*(\/.*)$/i), out = new Set();
  if (uri) { try { raw = decodeURIComponent(uri[1]); } catch { raw = uri[1]; } }
  for (let text = raw, n = 0; text && n < 20 && (!n || (!uri && text.includes("/"))); n++) {
    const plain = text.replace(/[\s.,;:!?*…)\]}'"»]+$/, "");
    for (const p of [text, plain, plain.replace(/(:\d+(?:[:-]\d+)*|#L\d+(?:-L?\d+)?)$/i, "")]) if (p) out.add(p);
    text = text.slice(0, Math.max(0, text.lastIndexOf(" ")));
  }
  return [...out];
}

/** "340 MB" or "1.2 GB". */
export const sizeLabel = bytes => bytes < 1024 ** 3 ? `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB` : `${(bytes / 1024 ** 3).toFixed(1)} GB`;

/** The offset range of a 1-based line. */
export function lineRange(text, line) {
  let start = 0;
  for (let n = 1; n < line; n++) {
    const next = text.indexOf("\n", start);
    if (next < 0) break;
    start = next + 1;
  }
  const end = text.indexOf("\n", start);
  return { start, end: end < 0 ? text.length : end };
}

export function hash(text) {
  let a = 0x811c9dc5, b = 0x1b873593;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 0x01000193);
    b = Math.imul(b ^ text.charCodeAt(i), 0x5bd1e995);
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}
