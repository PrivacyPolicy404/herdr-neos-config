// Copies one file, from any machine, byte for byte into this computer's Downloads folder.
import { exec, home, settings, window, writeTextFile } from "herdr";
import { basename, psq, under } from "./util.js";

const CHUNK = 720000; // Base64 of it fits writeTextFile's 1 MiB.
const MAX = 100 * 1024 * 1024;
let serial = 0;

const ok = (r, what) => { if (r.code !== 0) throw new Error(r.stderr.trim().split("\n")[0] || what); return r.stdout; };
const powershell = (script, on) => exec("powershell", ["-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); " + script], { on, timeout: 120000 });

async function reader(path, on) {
  try {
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

export async function download(path, on, progress) {
  if (settings()?.wsl && !on) throw new Error("Downloads from WSL are not supported");
  const windows = window()?.platform === "windows";
  const { size, read } = await reader(path, on);
  if (!Number.isFinite(size)) throw new Error("Cannot read this file");
  if (size > MAX) throw new Error("This file is over 100 MB");
  const stamp = `herdr-${Date.now()}-${++serial}`, parts = [];
  const temp = windows ? `${home()}/AppData/Local/Temp/${stamp}` : `/tmp/${stamp}`;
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
      return ok(await powershell(`$dir=(New-Object -ComObject Shell.Application).NameSpace('shell:Downloads').Self.Path; $name=${psq(safeName(name))}; `
        + `$base=[IO.Path]::GetFileNameWithoutExtension($name); $ext=[IO.Path]::GetExtension($name); $n=0; `
        + `do { $to=Join-Path $dir $(if($n){$base+' ('+$n+')'+$ext}else{$name}); $n++ } while(Test-Path -LiteralPath $to); `
        + `$out=[IO.File]::Open($to,'CreateNew'); try { for($i=0;$i -lt ${parts.length};$i++){ $b=[Convert]::FromBase64String([IO.File]::ReadAllText((Join-Path ${psq(temp)} ($i.ToString()+'.b64')))); $out.Write($b,0,$b.Length) } } finally { $out.Dispose() }; `
        + `if((Get-Item -LiteralPath $to).Length -ne ${size}){ Remove-Item -LiteralPath $to; throw 'The copy is incomplete; try again' }; [Console]::Write($to)`), "Cannot save the file");
    }
    return ok(await exec("sh", ["-c", `set -e
dir=$(xdg-user-dir DOWNLOAD 2>/dev/null || true); [ -n "$dir" ] && [ "$dir" != "$HOME" ] || dir=$HOME/Downloads
mkdir -p "$dir"; name=$1; stem=\${name%.*}; ext=.\${name##*.}
case $name in ?*.*) ;; *) stem=$name; ext= ;; esac
to=$dir/$name; n=0; while [ -e "$to" ]; do n=$((n+1)); to="$dir/$stem ($n)$ext"; done
i=0; : > "$to"; while [ "$i" -lt "$3" ]; do { base64 -d < "$2/$i.b64" 2>/dev/null || base64 -D < "$2/$i.b64"; } >> "$to"; i=$((i+1)); done
[ "$(wc -c < "$to")" -eq "$4" ] || { rm -f "$to"; echo 'The copy is incomplete; try again' >&2; exit 1; }
printf %s "$to"`, "save", name, temp, String(parts.length), String(size)], { timeout: 120000 }), "Cannot save the file");
  } finally {
    if (parts.length) {
      await (windows ? powershell(`Remove-Item -LiteralPath ${psq(temp)} -Recurse -Force`) : exec("rm", ["-rf", "--", temp])).catch(() => null);
    }
  }
}

/** Shows a downloaded file in the system's file manager. */
export function reveal(path) {
  const platform = window()?.platform;
  if (platform === "windows") return exec("explorer.exe", [`/select,${path}`]);
  if (platform === "macos") return exec("open", ["-R", path]);
  return exec("xdg-open", [path.replace(/\/[^/]*$/, "")]);
}

/** Every file of a project, relative to its folder: Git's list, else a bounded walk. */
export async function listFiles(cwd, on) {
  const git = await exec("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd, on }).catch(() => null);
  if (git?.code === 0) return [...new Set(git.stdout.split("\0").filter(Boolean))];
  const walk = () => powershell(`$root=(Get-Item -LiteralPath ${psq(cwd)}).FullName.TrimEnd('\\'); Get-ChildItem -LiteralPath $root -Recurse -Depth 6 -File -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notmatch '\\\\(node_modules|\\.git|\\.venv)\\\\' } | Select-Object -First 20000 | ForEach-Object { $_.FullName.Substring($root.Length+1).Replace('\\','/') }`, on);
  let r;
  if (!on && window()?.platform === "windows" && !settings()?.wsl) r = await walk();
  else {
    try {
      r = await exec("sh", ["-c", "find . -maxdepth 7 \\( -name .git -o -name node_modules -o -name .venv -o -name .cache -o -name __pycache__ \\) -prune -o -type f -print 2>/dev/null | head -n 20000"], { cwd, on });
    } catch (e) {
      if (!on || !String(e).includes("cannot start sh: program not found")) throw e;
      r = await walk();
    }
  }
  return ok(r, "Cannot list this folder").split(/\r?\n/).filter(Boolean).map(p => p.replace(/^\.\//, ""));
}
