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

/** Every word must appear in the path; names that match come before folders that do. */
export function rank(paths, query, onlyMarkdown, limit = 300) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean), hits = [];
  for (const path of paths) {
    if (onlyMarkdown && !isMarkdown(path)) continue;
    const lower = path.toLowerCase();
    if (!words.every(w => lower.includes(w))) continue;
    const name = basename(lower);
    hits.push({ path, score: words.reduce((n, w) => n + (name.startsWith(w) ? 0 : name.includes(w) ? 1 : 3), 0) });
  }
  hits.sort((a, b) => a.score - b.score || a.path.length - b.path.length || a.path.localeCompare(b.path));
  return { paths: hits.slice(0, limit).map(h => h.path), more: hits.length > limit };
}

/** The shared key a clicked link is handed over in. */
export const OPEN = "neos-alius.open";
export const isSvg = path => /\.svg$/i.test(path);
export const isImage = path => /\.(png|jpe?g|gif|webp|bmp|tiff?|ico|svg)$/i.test(path);
// Types that only show content. Anything else could run, so it is never started from here.
export const isDocument = path => isImage(path) || /\.(pdf|docx?|xlsx?|pptx?|od[tsp]|csv|txt|md|html?|mp4|mov|mkv|webm|mp3|wav|flac|ogg|m4a)$/i.test(path);

/** The spellings of a clicked path to look up: as written, then without its line suffix. */
export function linkPaths(raw) {
  const uri = raw.match(/^file:\/\/[^/]*(\/.*)$/i);
  if (uri) { try { raw = decodeURIComponent(uri[1]); } catch { raw = uri[1]; } }
  const bare = raw.replace(/(:\d+(?:[:-]\d+)*|#L\d+(?:-L?\d+)?):?$/i, "");
  return bare && bare !== raw ? [raw, bare] : [raw];
}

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
