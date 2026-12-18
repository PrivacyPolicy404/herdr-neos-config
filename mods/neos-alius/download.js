// Copies files and folders from any machine to this computer, and lists a project's files.
import { appHome, exec, home, settings, window, writeTextFile } from "herdr";
import { SKIP_HOME } from "./repos.js";
import { basename, extension, hash, isDocument, psq } from "./util.js";

const CHUNK = 720000; // Base64 of it fits writeTextFile's 1 MiB.
const MAX = 100 * 1024 * 1024, MAX_FOLDER = 500 * 1024 * 1024;
let serial = 0;

const ok = (r, what) => { if (r.code !== 0) throw new Error(r.stderr.trim().split("\n")[0] || what); return r.stdout; };
// With "This computer" in WSL, local commands run inside it and reach Windows through its .exe programs.
const inWsl = () => window()?.platform === "windows" && Boolean(settings()?.wsl);
const toWindows = async path => ok(await exec("wslpath", ["-w", path]), "Cannot reach this path from Windows").trim();
const powershell = (script, on, timeout = 120000) => exec(!on && inWsl() ? "powershell.exe" : "powershell", ["-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); " + script], { on, timeout });

async function reader(path, on) {
  if (!onWindows(on)) try {
    const size = Number(ok(await exec("sh", ["-c", 'wc -c < "$1"', "size", path], { on }), "Cannot read this file"));
    return { size, read: async at => ok(await exec("sh", ["-c", 'tail -c +"$2" "$1" | head -c "$3" | base64', "read", path, String(at + 1), String(CHUNK)], { on, timeout: 120000 }), "Reading the file failed") };
  } catch (e) {
    if (!String(e).includes("cannot start sh: program not found")) throw e;
  }
  const size = Number(ok(await powershell(`(Get-Item -LiteralPath ${psq(path)} -Force).Length`, on), "Cannot read this file"));
  return { size, read: async at => ok(await powershell(`$f=[IO.File]::OpenRead(${psq(path)}); try { [void]$f.Seek(${at},'Begin'); $b=[byte[]]::new(${CHUNK}); $n=0; while($n -lt $b.Length){ $r=$f.Read($b,$n,$b.Length-$n); if($r -eq 0){break}; $n+=$r }; [Convert]::ToBase64String($b,0,$n) } finally { $f.Dispose() }`, on), "Reading the file failed") };
}

// Windows file names can't hold these; a Linux name may.
const safeName = name => name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/[. ]+$/, "_");

const onWindows = on => !on && window()?.platform === "windows" && !settings()?.wsl;

// Copies a file to `target`, or to a free name in Downloads without one. Resolves with its path.
async function copy(path, on, target, progress, max = MAX) {
  const windows = window()?.platform === "windows";
  const { size, read } = await reader(path, on);
  if (!Number.isFinite(size)) throw new Error("Cannot read this file");
  if (size > max) throw new Error("This file is over 100 MB");
  const stamp = `herdr-${Date.now()}-${++serial}`, parts = [];
  const temp = windows && !inWsl() ? `${home()}/AppData/Local/Temp/${stamp}` : `/tmp/${stamp}`;
  try {
    for (let at = 0; at < size; at += CHUNK) {
      const part = `${temp}/${parts.length}.b64`;
      const data = (await read(at)).replace(/\s+/g, "");
      await writeTextFile(part, data, null);
      parts.push(part);
      progress?.(Math.min(1, (at + CHUNK) / size));
    }
    const name = basename(path);
    if (windows) {
      const from = inWsl() && parts.length ? await toWindows(temp) : temp;
      const place = target
        ? `$to=${psq(target)}; [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($to)); `
        : `$dir=(New-Object -ComObject Shell.Application).NameSpace('shell:Downloads').Self.Path; $name=${psq(safeName(name))}; `
          + `$base=[IO.Path]::GetFileNameWithoutExtension($name); $ext=[IO.Path]::GetExtension($name); $n=0; `
          + `do { $to=Join-Path $dir $(if($n){$base+' ('+$n+')'+$ext}else{$name}); $n++ } while(Test-Path -LiteralPath $to); `;
      return ok(await powershell(place
        + `$out=[IO.File]::Open($to,'${target ? "Create" : "CreateNew"}'); try { for($i=0;$i -lt ${parts.length};$i++){ $b=[Convert]::FromBase64String([IO.File]::ReadAllText((Join-Path ${psq(from)} ($i.ToString()+'.b64')))); $out.Write($b,0,$b.Length) } } finally { $out.Dispose() }; `
        + `if((Get-Item -LiteralPath $to).Length -ne ${size}){ Remove-Item -LiteralPath $to; throw 'The copy is incomplete; try again' }; [Console]::Write($to)`), "Cannot save the file");
    }
    return ok(await exec("sh", ["-c", `set -e
if [ -n "$5" ]; then to=$5; mkdir -p "$(dirname "$to")"; else
  dir=$(xdg-user-dir DOWNLOAD 2>/dev/null || true); [ -n "$dir" ] && [ "$dir" != "$HOME" ] || dir=$HOME/Downloads
  mkdir -p "$dir"; name=$1; stem=\${name%.*}; ext=.\${name##*.}
  case $name in ?*.*) ;; *) stem=$name; ext= ;; esac
  to=$dir/$name; n=0; while [ -e "$to" ]; do n=$((n+1)); to="$dir/$stem ($n)$ext"; done
fi
i=0; : > "$to"; while [ "$i" -lt "$3" ]; do { base64 -d < "$2/$i.b64" 2>/dev/null || base64 -D < "$2/$i.b64"; } >> "$to"; i=$((i+1)); done
[ "$(wc -c < "$to")" -eq "$4" ] || { rm -f "$to"; echo 'The copy is incomplete; try again' >&2; exit 1; }
printf %s "$to"`, "save", name, temp, String(parts.length), String(size), target ?? ""], { timeout: 120000 }), "Cannot save the file");
  } finally {
    if (parts.length) {
      await (windows && !inWsl() ? powershell(`Remove-Item -LiteralPath ${psq(temp)} -Recurse -Force`) : exec("rm", ["-rf", "--", temp])).catch(() => null);
    }
  }
}

export const download = (path, on, progress) => copy(path, on, null, progress);

// Packs a folder's files into a temporary archive. Prints the archive, its size, and a line for each thing
// left out: links, what could not be read, and the folders in SKIP unless the folder itself is one.
const SKIP = [".git", "node_modules", ".venv", "__pycache__"];
const ENTER = `cd "$1" 2>/dev/null || { echo 'Cannot open this folder' >&2; exit 1; }
name=$(basename "$1")
case $name in ${SKIP.join("|")}) set -- -name '' ;; *) set -- ${SKIP.map(s => `-name ${s}`).join(" -o ")} ;; esac`;
const PACK = `set -e
${ENTER}
tmp=$(mktemp "\${TMPDIR:-/tmp}/herdr-folder.XXXXXX"); trap 'rm -f "$tmp" "$tmp.err"' EXIT
{ find . \\( "$@" \\) -prune -o \\( -type f -o -type d \\) -print0 | tar --format=pax --null --no-recursion -czf - -T -; } 2>"$tmp.err" | head -c ${MAX_FOLDER + 1} > "$tmp"
size=$(($(wc -c < "$tmp")))
[ "$size" -gt ${MAX_FOLDER} ] || gzip -t "$tmp" 2>/dev/null || [ $? -eq 2 ] || { head -n 1 "$tmp.err" >&2; exit 1; }
printf '%s\\n%s\\n' "$tmp" "$size"
[ ! -s "$tmp.err" ] || echo 'files that could not be read'
find . \\( "$@" \\) -prune -print -o -type l -print 2>/dev/null | while IFS= read -r p; do if [ -L "$p" ]; then echo links; else basename "$p"; fi; done | sort -u
rm -f "$tmp.err"; trap - EXIT`;

/** { size, files } of a folder without what a download leaves out, before compressing; null when that can't be told. */
export async function folderSize(path, on) {
  const count = async () => {
    if (!onWindows(on)) try {
      return await exec("sh", ["-c", `${ENTER}\nfind . \\( "$@" \\) -prune -o -type f -exec ls -ln {} + 2>/dev/null | LC_ALL=C awk '{ s += $5; n++ } END { printf "%.0f %d", s, n }'`, "size", path], { on, timeout: 60000 });
    } catch (e) {
      if (!String(e).includes("cannot start sh: program not found")) throw e;
    }
    const skip = SKIP.includes(basename(path)) ? "" : `| Where-Object { $_.FullName.Substring($d.Length) -notmatch '\\\\(\\.git|node_modules|\\.venv|__pycache__)\\\\' } `;
    return powershell(`$d=(Get-Item -LiteralPath ${psq(path)} -Force).FullName; $m=Get-ChildItem -LiteralPath $d -Recurse -Force -File -ErrorAction SilentlyContinue ${skip}| Measure-Object -Property Length -Sum; [Console]::Write([string][int64]$m.Sum+' '+$m.Count)`, on, 60000);
  };
  const r = await count().catch(() => null), [size, files] = (r?.code === 0 ? r.stdout : "").trim().split(" ").map(Number);
  return files >= 0 && Number.isFinite(size) ? { size, files } : null;
}

async function pack(path, on) {
  if (!onWindows(on)) try {
    return ok(await exec("sh", ["-c", PACK, "pack", path], { on, timeout: 600000 }), "Packing the folder failed");
  } catch (e) {
    if (!String(e).includes("cannot start sh: program not found")) throw e;
  }
  const skip = SKIP.includes(basename(path)) ? [] : SKIP;
  return ok(await powershell(`$d=Get-Item -LiteralPath ${psq(path)} -Force; $tmp=Join-Path ([IO.Path]::GetTempPath()) ('herdr-folder-'+[guid]::NewGuid()+'.tgz'); ${TAR} `
    + `& $tar --format=pax -czf $tmp ${skip.map(s => `--exclude=${s}`).join(" ")} -C $d.FullName .; if($LASTEXITCODE -ne 0){ Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue; throw 'Packing the folder failed' }; `
    + `[Console]::Write($tmp+[char]10+(Get-Item -LiteralPath $tmp).Length+[char]10+(@(${skip.map(psq).join(",")} | Where-Object { Test-Path -LiteralPath (Join-Path $d.FullName $_) }) -join [char]10))`, on, 600000), "Packing the folder failed");
}

// Windows' own tar: another one in PATH may read "C:" as the name of a machine.
const TAR = "$tar=Join-Path $env:SystemRoot 'System32\\tar.exe'; if(-not (Test-Path -LiteralPath $tar)){ throw 'Downloading a folder needs tar.exe, in Windows 10 version 1803 or later' };";

/** Copies a folder to a free name in Downloads. Resolves with { to, skipped }: its path and what was left out. */
export async function downloadFolder(path, on, progress) {
  const windows = window()?.platform === "windows";
  const [archive, size, ...skipped] = (await pack(path, on)).split(/\r?\n/).filter(Boolean);
  const local = `${appHome()}/${CACHE}/folder-${Date.now()}-${++serial}.tgz`;
  try {
    if (Number(size) > MAX_FOLDER) throw new Error("This folder is over 500 MB, compressed");
    await copy(archive, on, local, progress, MAX_FOLDER);
    const name = basename(path.replace(/[\\/]+$/, ""));
    const to = windows
      ? ok(await powershell(`${TAR} $dir=(New-Object -ComObject Shell.Application).NameSpace('shell:Downloads').Self.Path; $name=${psq(safeName(name))}; $n=0; `
        + `do { $to=Join-Path $dir $(if($n){$name+' ('+$n+')'}else{$name}); $n++ } while(Test-Path -LiteralPath $to); [void][IO.Directory]::CreateDirectory($to); `
        + `& $tar -xzf ${psq(local.replace(/\//g, "\\"))} -C $to; if($LASTEXITCODE -ne 0){ throw ('Some files could not be unpacked. The rest is in '+$to) }; [Console]::Write($to)`, null, 600000), "Cannot unpack the folder")
      : ok(await exec("sh", ["-c", `set -e
dir=$(xdg-user-dir DOWNLOAD 2>/dev/null || true); [ -n "$dir" ] && [ "$dir" != "$HOME" ] || dir=$HOME/Downloads
mkdir -p "$dir"; to=$dir/$1; n=0; while [ -e "$to" ]; do n=$((n+1)); to="$dir/$1 ($n)"; done
mkdir "$to"; tar -xzf "$2" -C "$to"; printf %s "$to"`, "unpack", name, local], { timeout: 600000 }), "Cannot unpack the folder");
    return { to, skipped };
  } finally {
    const drop = (file, at) => (onWindows(at) || (!at && file === local && windows) ? powershell(`Remove-Item -LiteralPath ${psq(file)} -Force`, at)
      : exec("rm", ["-f", "--", file], { on: at }).catch(() => powershell(`Remove-Item -LiteralPath ${psq(file)} -Force`, at))).catch(() => null);
    await Promise.all([drop(archive, on), drop(local, null)]);
  }
}

const CACHE = "data/neos-alius";
const IMAGE = 16 * 1024 * 1024; // The most Herdr draws.

/** A copy of an image where image() can read it, named after its content's date and size. */
export async function cacheImage(path, on, known) {
  const r = onWindows(on)
    ? await powershell(`$f=Get-Item -LiteralPath ${psq(path)} -Force; [Console]::Write($f.Length.ToString()+' '+$f.LastWriteTimeUtc.Ticks)`)
    : await exec("sh", ["-c", '[ -f "$1" ] || { echo "This file is no longer available" >&2; exit 1; }; printf "%s %s" "$(($(wc -c < "$1")))" "$(stat -c %Y "$1" 2>/dev/null || stat -f %m "$1")"', "stat", path], { on });
  const stat = ok(r, "Cannot read this file").trim();
  if (Number(stat.split(" ")[0]) > IMAGE) throw new Error("This image is over 16 MB");
  const asset = `${CACHE}/${hash(`${on ?? ""}:${path}:${stat}`)}.${path.split(".").pop().toLowerCase()}`;
  if (asset !== known) await copy(path, on, `${appHome()}/${asset}`);
  return asset;
}

/** Drops cached images that are over a week old. */
export function cleanCache() {
  const dir = `${appHome()}/${CACHE}`;
  return window()?.platform === "windows"
    ? powershell(`if(Test-Path -LiteralPath ${psq(dir)}){ Get-ChildItem -LiteralPath ${psq(dir)} -File | Where-Object LastWriteTime -lt (Get-Date).AddDays(-7) | Remove-Item -Force }`)
    : exec("sh", ["-c", '[ ! -d "$1" ] || find "$1" -type f -mtime +7 -exec rm -f {} +', "clean", dir]);
}

/** Opens a file in the system's app for it; one from another machine is downloaded first. */
export async function openOutside(path, on, progress) {
  if (!isDocument(path)) throw new Error("This type of file is only downloaded, never started");
  const file = on ? await download(path, on, progress) : inWsl() ? await toWindows(path) : path, platform = window()?.platform;
  if (platform === "windows") await exec("rundll32.exe", ["url.dll,FileProtocolHandler", file]);
  else await exec(platform === "macos" ? "open" : "xdg-open", [file]);
  return on ? file : null;
}

/** Shows a downloaded file in the system's file manager. */
export function reveal(path) {
  const platform = window()?.platform;
  if (platform === "windows") return exec("explorer.exe", [`/select,${path}`]);
  if (platform === "macos") return exec("open", ["-R", path]);
  return exec("xdg-open", [path.replace(/\/[^/]*$/, "")]);
}

// Prints every file of the folder and of the repositories given as arguments.
const LIST = `walk=1; git ls-files -z --cached --others --exclude-standard >/dev/null 2>&1 && walk=
list() { printf '\\001%s\\000' "$1"; git -C "./$1" ls-files -z --cached --others --exclude-standard 2>/dev/null | head -c 2000000; }
{ [ -z "$walk" ] && list .
for d; do [ -e "./$d/.git" ] && list "$d"; done
if [ -n "$walk" ]; then
  n=$#; for d; do set -- "$@" -path "./$d" -o; done; shift "$n"
  ${SKIP_HOME}
  printf '\\001-\\000'
  find . -maxdepth 7 \\( "$@" -name .git -o -name node_modules -o -name .venv -o -name .cache -o -name __pycache__ \\) -prune -o -type f -print0 2>/dev/null | head -c 2000000
fi; printf '\\001+\\000'; } | head -c 7000000`;

/** The files under a folder, relative to it: Git's list for it and for the repositories inside, else a bounded walk.
 *  `pause` runs between the folders of a long list and ends it when it gives false. */
export async function listFiles(cwd, on, repos = [], pause = async () => true) {
  if (!onWindows(on)) {
    // A "\x01" starts each list, with its folder; "-" is the walk, which leaves the repositories out.
    try {
      const r = await exec("sh", ["-c", `${LIST}; :`, "list", ...repos], { cwd, on, timeout: 60000 }), out = new Set();
      let short = false, cut = true; // Until the "+" that ends a whole list.
      for (const part of r.stdout.split("\x01").slice(1)) {
        const [folder, ...files] = part.split("\0"), prefix = folder === "." || folder === "-" ? "" : `${folder}/`;
        if (folder === "+") { cut = false; break; }
        if (files.pop()) short = true; // What follows the last \0: nothing, or a name cut by a limit.
        for (let i = 0; i < files.length; i++) {
          const f = files[i];
          if (f && !f.endsWith("/")) out.add(prefix + (folder === "-" ? f.replace(/^\.\//, "") : f));
          if (i % 2000 === 1999 && !(await pause())) return [];
        }
      }
      return Object.assign([...out], { cut: cut || short });
    } catch (e) {
      if (!on || !String(e).includes("cannot start sh: program not found")) throw e;
    }
  }
  const git = await exec("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd, on }).catch(() => null);
  if (git?.code === 0) return [...new Set(git.stdout.split("\0").filter(Boolean))];
  const walk = () => powershell(`$root=(Get-Item -LiteralPath ${psq(cwd)}).FullName.TrimEnd('\\'); Get-ChildItem -LiteralPath $root -Recurse -Depth 6 -File -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notmatch '\\\\(node_modules|\\.git|\\.venv)\\\\' } | Select-Object -First 20000 | ForEach-Object { $_.FullName.Substring($root.Length+1).Replace('\\','/') }`, on);
  const r = await walk();
  return ok(r, "Cannot list this folder").split(/\r?\n/).filter(Boolean).map(p => p.replace(/^\.\//, ""));
}

/** The most common extensions, counted where the files are; [] without a shell, where the list itself is counted. */
export async function fileTypes(cwd, on, repos = []) {
  if (onWindows(on)) return [];
  const count = `| LC_ALL=C tr '\\000\\001' '\\n/' | LC_ALL=C sed -n -e '/^\\//d' -e 's|.*/||' -e 's/^.*[^.]\\.\\([A-Za-z0-9]\\{1,8\\}\\)$/\\1/p' | tr A-Z a-z | sort | uniq -c | sort -rn | head -n 12`;
  const r = await exec("sh", ["-c", `${LIST} ${count}`, "types", ...repos], { cwd, on, timeout: 60000 }).catch(() => null);
  return (r?.stdout ?? "").split("\n").map(line => line.trim().split(/\s+/)).filter(([n, ext]) => n && ext).map(([n, ext]) => [extension(`x.${ext}`), Number(n)]);
}
