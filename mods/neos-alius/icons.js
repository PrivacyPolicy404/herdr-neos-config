// The icon of a file in the tree, the search results and the tabs.
import { svg } from "gpui-kit";
import { basename } from "./util.js";

const own = name => `icons/file-${name}.svg`, stock = name => `mods/workspace-chrome/${name}.svg`;

// Each row: an icon, its color in theme(), the extensions it stands for.
const TYPES = [
  [own("markdown"), "ansi4", "md mdx markdown mdown"],
  [own("json"), "ansi3", "json jsonc json5 jsonl ndjson"],
  [stock("file-text"), "muted", "txt text log rst adoc"],
  [stock("file-text"), "ansi1", "pdf"],
  [stock("file-text"), "ansi4", "doc docx odt rtf"],
  [own("javascript"), "ansi3", "js mjs cjs"],
  [own("typescript"), "ansi4", "ts mts cts"],
  [own("react"), "ansi6", "jsx tsx"],
  [own("vue"), "ansi2", "vue"],
  [own("svelte"), "ansi1", "svelte"],
  [own("html"), "ansi1", "html htm xhtml"],
  [own("css"), "ansi5", "css scss sass less"],
  [own("python"), "ansi4", "py pyi pyw"],
  [own("notebook"), "ansi3", "ipynb"],
  [own("rust"), "ansi1", "rs"],
  [own("go"), "ansi6", "go"],
  [own("java"), "ansi1", "java jar"],
  [own("c"), "ansi4", "c h"],
  [own("cpp"), "ansi4", "cpp cc cxx hpp hh hxx"],
  [own("ruby"), "ansi1", "rb"],
  [own("php"), "ansi5", "php"],
  [own("swift"), "ansi1", "swift"],
  [own("code"), "muted", "lua kt kts cs zig dart ex exs erl hs scala clj r jl pl nim sol asm wgsl glsl xml"],
  [own("config"), "ansi6", "yaml yml toml ini conf cfg env properties service"],
  [stock("terminal"), "ansi2", "sh bash zsh fish ps1 psm1 bat cmd"],
  [own("image"), "ansi5", "png jpg jpeg gif webp bmp svg ico avif tif tiff heic"],
  [own("video"), "ansi5", "mp4 mov mkv webm avi m4v"],
  [own("audio"), "ansi5", "mp3 wav ogg flac m4a opus aac"],
  [own("table"), "ansi2", "csv tsv xls xlsx ods parquet"],
  [own("database"), "ansi6", "sql db sqlite sqlite3"],
  [stock("archive"), "ansi3", "zip tar gz tgz bz2 xz zst 7z rar"],
  [own("lock"), "muted", "lock"],
  [own("key"), "ansi3", "pem key crt cer pub"],
  [own("font"), "muted", "ttf otf woff woff2"],
];
const BY_EXT = new Map(TYPES.flatMap(([icon, color, exts]) => exts.split(" ").map(ext => [ext, [icon, color]])));

// Whole names, tested before the extension.
const BY_NAME = [
  [/^(dockerfile|containerfile)(\.|$)|\.dockerfile$|^\.dockerignore$|^(docker-)?compose(\.[\w-]+)*\.ya?ml$/, own("docker"), "ansi4"],
  [/^\.git(ignore|attributes|modules|keep)$/, stock("git-branch"), "ansi1"],
  [/^(licen[cs]e|copying|notice)(\.(md|txt))?$/, own("license"), "ansi3"],
  [/^(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|go\.sum|bun\.lockb)$/, own("lock"), "muted"],
  [/^\.env(\.|$)|^(makefile|justfile|\.editorconfig|\.npmrc)$/, own("config"), "ansi6"],
  [/^\.?(bashrc|bash_profile|bash_aliases|zshrc|zprofile|profile)$/, stock("terminal"), "ansi2"],
];

/** [icon path, theme color name] for a path or a file name. */
export function fileType(path) {
  const name = basename(path).toLowerCase(), known = BY_NAME.find(([re]) => re.test(name));
  if (known) return [known[1], known[2]];
  return (name.includes(".") && BY_EXT.get(name.split(".").pop())) || ["mods/files/file.svg", "muted"];
}

export function fileIcon(path, t) {
  const [icon, color] = fileType(path);
  return svg(icon).size(14).flex_none().text_color(t[color] ?? t.muted);
}
