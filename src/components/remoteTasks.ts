import { Channel, invoke } from "@tauri-apps/api/core";

export type Progress = { done: number; total: number; name: string };
export type Task = { local: string; remote: string; direction: "download" | "upload" | "release" };
export function formatSize(bytes: number) {
  if (bytes < 1024) return bytes + " B";
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return v.toFixed(1) + " " + units[i];
}
export const pick = (folder: boolean) => invoke<string | null>("pick_source", { folder });
export const cancel = (job: string) => invoke("cancel_transfer", { job });
export function transfer(id: string, job: string, task: Task, onProgress: (p: Progress) => void) {
  const events = new Channel<Progress>();
  events.onmessage = onProgress;
  return invoke<void>("remote_transfer", { id, task: { ...task, job }, events });
}

export async function execute(id: string, script: string, output?: (v: string) => void, long = false) {
  const channel = new Channel<string>();
  let result = "";
  channel.onmessage = (chunk) => { result += chunk; output?.(chunk); };
  const code = await invoke<number>("remote_exec", { id, script, output: channel, long });
  if (code !== 0) throw new Error("Exit " + code + (output ? "" : " " + result.slice(-1000)));
  return result;
}

export function quote(value: string) {
  if (!value || /[\r\n\0]/.test(value)) throw new Error("Invalid argument");
  return "'" + value.split("'").join( "'\\''") + "'";
}
export function absolute(path: string) {
  if (!path.startsWith("/") || path.slice(1).split("/").some(p => !p || p === ".." || p === ".")) throw new Error("Invalid absolute path");
  return quote(path);
}
export function identifier(name: string) {
  if (!/^[a-zA-Z0-9_][a-zA-Z0-9_.@-]*$/.test(name)) throw new Error("Invalid name");
  return quote(name);
}

export const metrics = `set -e
export LC_ALL=C
uname -sr
awk '{print int($1/3600)}' /proc/uptime
awk '/^MemTotal:/{t=$2}/^MemAvailable:/{a=$2}END{printf "%.0f / %.0f MiB\\n",(t-a)/1024,t/1024}' /proc/meminfo
df -Pk / | awk 'NR==2 {print $5}'
sample() {
  awk '/^cpu / {print $2+$3+$4+$5+$6+$7+$8+$9,$5+$6;exit}' /proc/stat
  awk -F'[: ]+' '/:/ && !/lo:/ {rx+=$(NF-15);tx+=$(NF-7)} END{print rx+0,tx+0}' /proc/net/dev
}
set -- $(sample)
t=$1 i=$2 r=$3 w=$4
sleep 1
set -- $(sample)
awk -v t="$1" -v prev="$t" -v idle="$2" -v last="$i" -v r="$r" -v w="$w" -v rx="$3" -v tx="$4" 'BEGIN{if(t>prev) printf "%.1f%%\\n",100*(1-(idle-last)/(t-prev));else print "-";printf "↓ %.1f  ↑ %.1f KiB/s\\n",(rx-r)/1024,(tx-w)/1024}'
(ps -eo pid,comm,%cpu,%mem --sort=-%cpu 2>/dev/null || ps -o pid,comm,rss) | head -12`;

export type Kind = "static" | "vite" | "compose" | "docker" | "fastapi" | "node" | "java";
export interface Project {
  kind: Kind; local: string; root: string; service: string; health: string;
}

export function deployment(p: Project, version: string) {
  if (!/^v[0-9]{13}$/.test(version)) throw new Error("Invalid release");
  if (!["static","vite","node","java","fastapi","compose","docker"].includes(p.kind)) throw new Error("Invalid project");
  const base = absolute(p.root);
  if (p.root.split("/").length < 3) throw new Error("Use a dedicated project directory");
  const compose = p.kind === "compose";
  const docker = p.kind === "docker";
  const managed = ["fastapi","java","node"].includes(p.kind);
  const service = managed || compose || docker ? identifier(p.service) : "";
  if (p.health.includes("?") || p.health.includes("#")) throw new Error("Use a health URL without query strings or fragments");
  if (p.health && !/^https?:\/\/[a-zA-Z0-9.:[\]-]+(\/[^\s]*)?$/.test(p.health)) throw new Error("Invalid HTTP health URL");
  const check = p.health ? "curl -fsS --max-time 8 --retry 3 --retry-connrefused -o /dev/null " + quote(p.health) : "true";
  const setup = compose || docker ? "docker compose version" :
    managed ? "systemctl cat " + service + " >/dev/null" : "true";
  const start = compose ? "docker compose -p " + service + " up -d --build --wait" :
    managed ? "systemctl restart " + service + " && systemctl is-active --quiet " + service :
    docker ? "printf '%s\\n' 'services:' '  app:' '    build: .' | docker compose -p " + service + " -f - up -d --build --wait" : "true";
  const verify = compose ? "docker compose -p " + service + " config -q" : docker ? "test -f Dockerfile" :
    managed ? "test -n \"$(ls -A)\"" : "test -f index.html";
  return {
    preflight: `set -eu
base=${base}
${setup}
${p.health ? "command -v curl" : "true"}
test ! -L "$base"
test ! -L "$base/releases"
mkdir -p "$base/releases"
test -w "$base/releases"
test ! -e "$base/current" || test -L "$base/current"
df -h "$base"`,
    activate: `set -eu
cd ${base}
mkdir .brace-lock || { echo "Deployment locked"; exit 1; }
trap 'rmdir .brace-lock' EXIT
next=releases/${version}
prev=$(readlink current || true)
if test -n "$prev"; then printf '%s\\n' "$prev" | grep -Eq '^releases/v[0-9]{13}$' || exit 1; fi
test -d "$next" && test ! -L "$next" || exit 1
test ! -e current || test -L current
(cd "$next" && ${verify})
switch() { ln -s "$1" ".next-$$" && mv -Tf ".next-$$" current; }
restart() { (cd current && ${start}); }
switch "$next"
if restart && ${check}; then echo "Active: $next"
else
  echo "Health / restart failed"
  if test -n "$prev"; then switch "$prev" && restart && echo "Restored: $prev"
  else test "$(readlink current)" = "$next" && unlink current; echo "No previous release"; fi
  exit 1
fi`,
  };
}

export function createService(p: Project, user: string, entry: string) {
  if (!["node","java","fastapi"].includes(p.kind)) throw new Error("Unsupported service");
  if (!/^[a-z_][a-z0-9_-]*$/.test(user) || user==="root") throw new Error("Select a non-root service account");
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(p.service)) throw new Error("Use a simple unit name without .service");
  absolute(p.root);
  if (!/^\/[a-zA-Z0-9_./-]+$/.test(p.root)) throw new Error("Use a simple absolute directory");
  if (!/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(entry)) throw new Error("Invalid entry");
  const command=p.kind==="node"?"/usr/bin/node "+entry:
    p.kind==="java"?"/usr/bin/java -jar "+entry:p.root+"/shared/venv/bin/uvicorn "+entry+":app --host 127.0.0.1 --port 8000";
  const unit=[
    "[Unit]","After=network.target","[Service]","Type=simple","User="+user,
    "WorkingDirectory="+p.root+"/current","ExecStart="+command,
    "EnvironmentFile=-"+p.root+"/shared/.env","Restart=on-failure",
    "NoNewPrivileges=true","PrivateTmp=true","[Install]","WantedBy=multi-user.target",
  ].join("\n");
  return "set -eu\nset -C\ntest \"$(id -u "+user+")\" -ne 0\ntest -x "+command.split(" ")[0]+
    "\nfile=/etc/systemd/system/"+p.service+".service\ntest ! -e \"$file\"\ncat > \"$file\" <<'BRACE_UNIT'\n"+
    unit+"\nBRACE_UNIT\nsystemctl daemon-reload";
}
