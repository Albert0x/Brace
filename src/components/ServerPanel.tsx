import { askConfirm } from "./confirm";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { absolute, cancel, createService, deployment, execute, identifier, metrics, pick, quote, transfer, type Project, type Kind } from "./remoteTasks";
import { useLang } from "../i18n";
import EnvChip from "./EnvChip";
import { BraceMark } from "./Icon";
import PermissionPicker from "./PermissionPicker";
import { formatSize } from "./remoteTasks";
import { parseMetrics } from "./serverMetrics";

type Panel = "tools" | "monitor" | "deploy" | "docker" | "service" | "nginx" | "ai";
// steps 给人看个大概，preview 是真正要跑的命令，两个都要摆出来
type Plan = { preview: string; title?: string; steps?: string[]; run: () => Promise<void> };
const defaults: Project = { kind:"static", root:"", local:"", service:"", health:"" };

export default function ServerPanel({ id, target, address, env, dir, selected, visible, close }: {
  id:string; target:string; address:string; env:string; dir:string; selected?:string; visible:boolean; close:()=>void;
}) {
  const zh = useLang().lang === "zh";
  const [tab,setTab] = useState<Panel>("monitor");
  const [busy,setBusy] = useState(false);
  const [log,setLog] = useState("");
  const [status,setStatus] = useState("");
  const [snapshot,setSnapshot] = useState("");
  const [plan,setPlan] = useState<Plan>();
  const [items,setItems]=useState<string[]>([]);
  const [item,setItem] = useState("");
  const [account,setAccount]=useState("");
  const [entry,setEntry]=useState("");
  const [mode,setMode]=useState("644");
  const [domain,setDomain] = useState("");
  const [webRoot,setWebRoot] = useState("");
  const [prompt,setPrompt] = useState("");
  const [job,setJob] = useState("");
  const [progress,setProgress] = useState("");
  const [profiles,setProfiles]=useState<Record<string,Project>>(()=>{
    try{return JSON.parse(localStorage.getItem("brace-projects:"+target)??"{}")??{};}catch{return {};}
  });
  const [versions,setVersions] = useState<string[]>([]);
  const [live,setLive] = useState("");
  const [follow,setFollow] = useState(false);
  const key = "brace-project:" + target;
  const [project,setProject] = useState<Project>(() => {
    try { return { ...defaults, ...JSON.parse(localStorage.getItem(key) ?? "{}") }; }
    catch { return defaults; }
  });
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const labels = zh ? { monitor:"监控",tools:"文件工具",deploy:"部署",docker:"容器",service:"服务",nginx:"网站",ai:"AI 排障" } :
    {monitor:"Monitor",tools:"Files",deploy:"Deploy",docker:"Docker",service:"Services",nginx:"Nginx",ai:"AI help"};
  const append = (text:string) => setLog(prev => (prev + text).slice(-100000));
  const exec = (script:string) => execute(id,script,append,true);
  const change = (patch:Partial<Project>) => {setProject(p=>({...p,...patch}));setVersions([]);};
  const run = async (fn:()=>Promise<void>) => {
    if (busy) return;
    setBusy(true);setLog("");setStatus("");setPlan(undefined);
    try { await fn(); setStatus(zh ? "完成" : "Done"); }
    catch(e) { setStatus((zh ? "失败 · " : "Failed · ") + String(e)); }
    finally { setBusy(false);setJob("");setProgress(""); }
  };
  const prepare = (fn:()=>Plan) => {
    try { setPlan(fn());setStatus("");setFollow(false); }
    catch(e){setStatus(String(e));}
  };
  const action = (label:string, command:()=>string, write=false) =>
    <button key={label} onClick={() => {
      if(write) prepare(() => {
        const script = command();
        return {preview:script,run:async()=>{await exec(script);}};
      });
      else void run(async()=>{await exec(command());});
    }}>{label}</button>;

  useEffect(() => {
    if (!visible || busy || plan || (tab !== "monitor" && !follow)) return;
    let stopped=false;
    let timer:number;
    const poll = async () => {
      try {
        const cmd=tab==="monitor" ? metrics : tab==="docker" ?
          "docker logs --tail 150 "+identifier(item)+" 2>&1" : "journalctl --no-pager -n 150 -u "+identifier(item);
        const text=await execute(id,cmd);
        if(stopped) return;
        if(tab==="monitor") setSnapshot(text);
        else setLog(text);
        setStatus("");
      }catch(e){if(!stopped)setStatus(String(e));}
      if(!stopped) timer=window.setTimeout(poll,tab==="monitor"?5000:3000);
    };
    void poll();
    return ()=>{stopped=true;clearTimeout(timer);};
  },[tab,visible,id,busy,plan,follow,item]);

  // 权限勾选框从选中项的实际权限开始，而不是固定 644，免得照着错的勾选去改
  useEffect(() => {
    if (!visible || tab !== "tools" || !selected) return;
    let stopped = false;
    Promise.resolve()
      .then(() => execute(id, "stat -c %a -- " + absolute(selected)))
      .then(text => {
        const m = text.trim().match(/^[0-7]?([0-7]{3})$/);
        if (!stopped && m) setMode(m[1]);
      })
      .catch(e => { if (!stopped) setStatus((zh ? "读取权限失败 · " : "Could not read permissions · ") + String(e)); });
    return () => { stopped = true; };
  }, [visible, tab, selected, id, zh]);

  const publish = (previous?:string) => prepare(() => {
    const version=previous ?? "v"+Date.now();
    const {preflight,activate}=deployment(project,version);
    const build=project.kind==="vite";
    const local=project.local+(build?"/dist":"");
    if(!previous && !project.local) throw new Error(zh?"请选择本地项目目录":"Select a local folder");
    const remote=project.root+"/releases/"+version;
    const steps=[
      ...(previous?[]:[...(build?[zh?"本地执行 pnpm build":"Run pnpm build locally"]:[]),zh?`上传到 ${remote}`:`Upload to ${remote}`]),
      zh?`把 current 指向 ${version}`:`Point current at ${version}`,
      ...(["vite","static"].includes(project.kind)?[]:[zh?`重启 ${project.service}`:`Restart ${project.service}`]),
      ...(project.health?[zh?"做健康检查，失败时尝试恢复上个版本":"Run the health check and try to restore the previous release if it fails"]:[]),
    ];
    return {
      title: previous?(zh?"回滚到选中的版本":"Roll back to the selected release"):(zh?"发布新版本":"Publish a new release"),
      steps,
      preview: [preflight,previous?"":(build?"pnpm build @ "+project.local+"\n":"")+local+" → "+remote,activate].join("\n"),
      run:async()=>{
        await exec(preflight);
        if(!previous){
          if(build) append(await invoke<string>("build_web",{path:project.local}));
          if(!alive.current) return;
          const job=crypto.randomUUID();
          setJob(job);
          await transfer(id,job,{direction:"release",local,remote},p=>setProgress(p.done+" / "+p.total+" B"));
          setJob("");setProgress("");append("\n✓ "+remote+"\n");
        }
        if(alive.current) await exec(activate);
      },
    };
  });

  function site() {
    if (!/^[a-z0-9][a-z0-9.-]*$/i.test(domain)) throw new Error("Invalid domain");
    const proxy=/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(webRoot);
    if(!proxy && !/^\/[a-zA-Z0-9_./-]+$/.test(webRoot)) throw new Error("Invalid web root");
    if(!proxy) absolute(webRoot);
    const body=proxy?"location / { proxy_pass "+webRoot+"; proxy_set_header Host $host; }":
      "root "+webRoot+"; index index.html; location / { try_files $uri $uri/ /index.html; }";
    const conf="server { listen 80; server_name "+domain+"; "+body+" }";
    return "set -e\nset -C\nfile="+quote("/etc/nginx/conf.d/"+domain+".conf")+
      "\nprintf '%s\\n' "+quote(conf)+" > \"$file\"\nif ! nginx -t; then mv \"$file\" \"$file.invalid-$$\"; exit 1; fi\nnginx -s reload";
  }
  const m=parseMetrics(snapshot);
  const gauge=(label:string,{pct,text}:{pct?:number;text:string},detail="")=>
    <div className={"gauge"+(pct!==undefined&&pct>=70?" warn":"")} key={label}>
      <div><span>{label}</span><strong>{pct===undefined?text:pct+"%"}</strong><small>{detail}</small></div>
      {pct!==undefined && <div className="gauge-cells" aria-hidden="true">
        {Array.from({length:40},(_,i)=><i key={i} className={i<Math.max(pct>0?1:0,Math.round(pct*.4))?"on":""}/>)}
      </div>}
    </div>;
  const mem=/^([\d.]+) \/ ([\d.]+) MiB$/.exec(m.memory.text);
  const memText=mem?formatSize(Number(mem[1])*1048576)+" / "+formatSize(Number(mem[2])*1048576):"";
  const kinds:[Kind,string,string][]=[["static",zh?"静态网站":"Static",zh?"静态网站或已构建的产物":"Static files"],["vite","Vite","React / Vue · pnpm build → dist"],
    ["compose","Compose","Docker Compose"],["docker","Docker","Dockerfile"],["node","Node","Node.js"],["fastapi","FastAPI","FastAPI"],["java","Java","Java"]];
  return <section className="rf-editor server-panel" style={{display:visible?"flex":"none"}}>
    <header className="ws-bar">
      <button disabled={busy} onClick={close}>{zh?"返回终端":"Back to terminal"}</button>
      <h1>{zh?"服务器管理":"Manage server"}</h1>
      <span className="ws-gap"/>
      <span className="ws-address" title={target}>{address}</span>
      <EnvChip env={env}/>
    </header>
    <div className="server-body">
    <nav aria-label={zh?"服务器管理":"Manage server"}>{(Object.keys(labels) as Panel[]).map(t=><button key={t} disabled={busy||!!plan} aria-pressed={tab===t} onClick={()=>{
        setTab(t);setItems([]);setLog("");setFollow(false);setStatus("");setItem("");
      }}><BraceMark side="left"/><span>{labels[t]}</span><BraceMark side="right"/></button>)}</nav>
    <div className="server-content">
    <fieldset disabled={busy || !!plan}>
      {tab==="monitor" && <>
        <p>{m.system || (zh?"读取中…":"Loading…")}{m.uptimeHours && (zh?` · 已运行 ${m.uptimeHours} 小时`:` · up ${m.uptimeHours} h`)}</p>
        {gauge("CPU",m.cpu)}
        {gauge(zh?"内存":"Memory",m.memory,memText)}
        {gauge(zh?"根分区":"Disk /",m.disk)}
        <div className="gauge"><div><span>{zh?"网络":"Network"}</span><small className="net">{m.network}</small></div></div>
        {m.processes.length>0 && <table className="server-table">
          <thead><tr>{m.columns.map(c=><th key={c} scope="col">{c}</th>)}</tr></thead>
          <tbody>{m.processes.map(r=><tr key={r[0]}>{r.map((v,i)=><td key={i}>{v}</td>)}</tr>)}</tbody>
        </table>}
      </>}
      {tab==="tools" && <>
        <p>{selected ?? (zh?"先在左侧选中文件或目录，再打开管理面板。":"Select a file or folder before opening this panel.")}</p>
        {selected && <>
          <div className="server-actions">
          {action(zh?"属性":"Properties",()=>"stat -- "+absolute(selected))}
          {action(zh?"占用空间":"Disk usage",()=>"du -sh -- "+absolute(selected))}
          {action("SHA256",()=>"test -f "+absolute(selected)+" && sha256sum -- "+absolute(selected))}
          </div>
          <div className="perm-row"><span>{zh?"权限":"Mode"}</span><PermissionPicker value={mode} onChange={setMode} zh={zh}/></div>
          <div className="server-actions">
          {action(zh?"修改权限":"Change permissions",()=>{
            if(!/^[0-7]{3}$/.test(mode))throw new Error("000–777");
            return "test ! -L "+absolute(selected)+" && chmod "+mode+" -- "+absolute(selected);
          },true)}
          {action(zh?"压缩为 tar.gz":"Archive",()=>{
            const name=selected.slice(selected.lastIndexOf("/")+1);
            return "set -C\ncd "+quote(dir)+" && tar -czf - -- "+quote(name)+" > "+quote(name+".tar.gz");
          },true)}
          {selected.endsWith(".tar.gz") && action(zh?"解压至新目录":"Extract into new folder",()=>{
            // 目标已存在时依次试 .unpacked-2、-3…，绝不解压进已有目录；mkdir 失败即换下一个名字，
            // 避免先 test 再 mkdir 之间被别人抢先创建
            const base=absolute(selected+".unpacked");
            return "dest="+base+"\nn=1\nuntil mkdir -- \"$dest\" 2>/dev/null; do\n"+
              "  [ -e \"$dest\" ] || { mkdir -- \"$dest\"; exit 1; }\n"+
              "  n=$((n+1)); [ $n -le 50 ] || { echo 'no free folder name' >&2; exit 1; }\n"+
              "  dest="+base+"-$n\ndone\n"+
              "tar --no-same-owner --no-same-permissions -xzf "+absolute(selected)+" -C \"$dest\" && echo \"$dest\"";
          },true)}
          </div>
        </>}
      </>}
      {tab==="deploy" && <>
        {Object.keys(profiles).length>0 && <select value={project.root} onChange={e=>{if(profiles[e.target.value]) change(profiles[e.target.value]);}}>
          <option value="">{zh?"切换已保存项目":"Saved projects"}</option>
          {Object.keys(profiles).map(path=><option key={path} value={path}>{path}</option>)}
        </select>}
        <div className="server-field"><span>{zh?"项目类型":"Type"}</span>
          <div className="seg" role="group" aria-label={zh?"项目类型":"Type"}>{kinds.map(([v,label,tip])=>
            <button key={v} title={tip} aria-pressed={project.kind===v} onClick={()=>change({kind:v})}>{label}</button>)}</div>
        </div>
        <div className="server-two">
        <label>{zh?"本地目录":"Local folder"}<button onClick={()=>void run(async()=>{const local=await pick(true);if(local){
          const detected=await invoke<Kind|null>("project_kind",{path:local});
          change({local,kind:detected??project.kind});
        }})}>{project.local || (zh?"选择目录":"Choose folder")}</button></label>
        <label>{zh?"远程项目路径":"Remote project"}<input value={project.root} placeholder="/srv/example" onChange={e=>change({root:e.target.value})}/></label>
        </div>
        {!(["vite","static"].includes(project.kind)) && <label>{zh?"服务 / Compose 项目名":"Unit / project"}<input value={project.service} onChange={e=>change({service:e.target.value})}/></label>}
        {["fastapi","java","node"].includes(project.kind) && <details>
          <summary>{zh?"首次部署 · 创建 systemd 服务":"First deployment · create systemd unit"}</summary>
          <p>{zh?"只创建新服务，需有系统配置写权限。请使用已有普通账户。FastAPI 需在 shared/venv 安装 uvicorn，入口对象为 app，端口 8000。Node 或 Java 运行时需在 /usr/bin。":"Requires write access, an existing unprivileged account and runtime. FastAPI uses shared/venv/bin/uvicorn on port 8000."}</p>
          <label>{zh?"运行用户":"Run as"}<input placeholder="deploy" value={account} onChange={e=>setAccount(e.target.value)}/></label>
          <label>{zh?"入口文件或模块":"Entry"}<input value={entry} placeholder={project.kind==="fastapi"?"main":project.kind==="java"?"app.jar":"server.js"} onChange={e=>setEntry(e.target.value)}/></label>
          {action(zh?"预览新建服务":"Preview new unit",()=>createService(project,account,entry),true)}
        </details>}
        <label>{zh?"健康检查（可选）":"Health URL (optional)"}<input value={project.health} placeholder="http://127.0.0.1:8000/health" onChange={e=>change({health:e.target.value})}/></label>
        <p>{zh?"已按目录特征推荐类型，请确认。使用独立目录。网站根目录或已配置的 systemd 服务应指向 current。后端需预装依赖。只部署可信目录，除常见密钥、.env、.git 和依赖缓存外，其余文件都将上传。回滚不会恢复数据库。":"Use a dedicated folder. Point web root or preconfigured systemd unit at current. Install dependencies first. Review all files for secrets. Rollback excludes databases."}</p>
        <div className="server-actions">
        <button onClick={()=>run(async()=>{deployment(project,"v0000000000000");
          const updated={...profiles,[project.root]:project};
          localStorage.setItem("brace-projects:"+target,JSON.stringify(updated));
          localStorage.setItem(key,JSON.stringify(project));
          setProfiles(updated);})}>{zh?"保存配置":"Save"}</button>
        <button className="rf-primary" onClick={()=>publish()}>{zh?"预览发布":"Preview deployment"}</button>
        <button onClick={()=>run(async()=>{
          const root=absolute(project.root);
          const result=await exec("cd "+root+" && { readlink current; ls -1 releases; }");
          setLive(/^releases\/(v\d{13})$/m.exec(result)?.[1]??"");
          setVersions(result.split("\n").filter(v=>/^v\d{13}$/.test(v)).sort().reverse());
        })}>{zh?"版本列表":"Releases"}</button>
        </div>
        {versions.length>0 && <div className="server-versions">
          <h2>{zh?"历史版本":"Releases"}</h2>
          {versions.map(v=><div key={v}>
            <span title={v}>{new Date(Number(v.slice(1))).toLocaleString()}</span>
            {v===live ? <span className="env-chip staging">{zh?"当前":"Current"}</span> :
              <button onClick={()=>publish(v)}>{zh?"回滚到此版本":"Roll back"}</button>}
          </div>)}
        </div>}
      </>}
      {(tab==="docker"||tab==="service") && <>
        <div className="server-actions">
        <button onClick={()=>{setFollow(false);void run(async()=>{
          const result=await exec(tab==="docker"?"docker ps -a --format '{{.Names}}  {{.Image}}  {{.Status}}  {{.Ports}}'":"systemctl list-units --type=service --all --no-pager --plain --no-legend");
          setItems(result.split("\n").map(line=>line.trim().split(/\s+/)[0]).filter(Boolean));
        });}}>{zh?"刷新列表":"Refresh"}</button>
        {items.length>0 && <select value={item} onChange={e=>{setFollow(false);setItem(e.target.value);}}>
          <option value="">{zh?"选择目标":"Select target"}</option>
          {items.map(v=><option key={v}>{v}</option>)}
        </select>}
        <input value={item} onChange={e=>{setFollow(false);setItem(e.target.value);}} placeholder={tab==="docker"?"container":"example.service"}/>
        </div>
        <div className="server-actions">
        {(tab==="docker"?["start","stop","restart"]:["start","stop","restart","enable","disable"]).map((v,i)=>action(zh?["启动","停止","重启","开机启动","取消自启"][i]:v,()=>(tab==="docker"?"docker ":"systemctl ")+v+" "+identifier(item),true))}
        <button onClick={()=>setFollow(!follow)}>{follow?"■": "▶"} {zh?"日志 · 3 秒":"Logs · 3s"}</button>
        </div>
        {tab==="docker"?<><div className="server-actions">
          {action(zh?"容器资源":"Container stats",()=>"docker stats --no-stream")}
          <button onClick={()=>run(async()=>{
            await invoke("remote_write",{id,data:"docker exec -it "+identifier(item)+" sh"});
            close();
          })}>{zh?"填入容器终端命令":"Insert shell command"}</button>
          {action("Compose · ls",()=>"docker compose ls")}
          </div><p>Compose · {dir}</p><div className="server-actions">
          {["ps","up -d","stop","restart","logs --tail 100"].map(cmd=>action(cmd,()=>"cd "+absolute(dir)+" && docker compose "+cmd,!cmd.startsWith("logs")&&cmd!=="ps"))}
        </div></>:action(zh?"服务配置":"Unit file",()=>"systemctl cat "+identifier(item))}
      </>}
      {tab==="nginx" && <>
        <div className="server-actions">
        {action("nginx -t",()=>"nginx -t")}
        {action(zh?"检查并重载":"Check and reload",()=>"nginx -t && nginx -s reload",true)}
        </div>
        <div className="server-two">
        <label>{zh?"域名":"Domain"}<input placeholder="example.com" value={domain} onChange={e=>setDomain(e.target.value)}/></label>
        <label>{zh?"网站目录或本机代理":"Root / proxy"}<input placeholder="/srv/site/current · http://127.0.0.1:8000" value={webRoot} onChange={e=>setWebRoot(e.target.value)}/></label>
        </div>
        <div className="server-actions">
        {action(zh?"新建站点":"New site",site,true)}
        {action(zh?"申请 HTTPS 证书":"Issue TLS certificate",()=> "certbot --nginx --non-interactive -d "+identifier(domain),true)}
        {action(zh?"证书列表":"Certificates",()=>"certbot certificates")}
        {action(zh?"续期":"Renew",()=>"certbot renew",true)}
        </div>
      </>}
      {tab==="ai" && <>
        <p>{zh?"使用当前配置组 OPENAI_API_KEY、OPENAI_MODEL 和可选的 OPENAI_BASE_URL。只发送下方文本，请先移除敏感信息。建议不会自动执行。":"Uses the active OpenAI-compatible profile. Remove secrets. Only the text below is sent. Suggestions never run automatically."}</p>
        <textarea value={prompt} placeholder={zh?"描述问题，或粘贴脱敏后的日志":"Describe the issue or paste sanitized logs"} onChange={e=>setPrompt(e.target.value)}/>
        <button onClick={()=>run(async()=>{
          const [url,model]=await invoke<[string,string]>("ai_destination");
          if(await askConfirm({
            title:zh?"发送以下内容？":"Send this text?",
            body:model+" · "+url+"\n\n"+prompt,
            action:zh?"发送":"Send",
          }))append(await invoke<string>("remote_advice",{url,model,prompt}));
        })}>{zh?"预览并询问":"Review and ask"}</button>
      </>}
    </fieldset>
    {plan && <div className="server-confirm" role="group" aria-label={zh?"执行前确认":"Confirm"}>
      <h2>{plan.title ?? (zh?"执行以下命令":"Run this command")} · {address}<EnvChip env={env}/></h2>
      {plan.steps && <ol>{plan.steps.map(s=><li key={s}>{s}</li>)}</ol>}
      <pre>{plan.preview}</pre>
      <div className="server-actions end">
        <button onClick={()=>setPlan(undefined)}>{zh?"取消":"Cancel"}</button>
        <button className="rf-primary" onClick={()=>run(plan.run)}>{zh?"确认执行":"Run"}</button>
      </div>
    </div>}
    {busy && <div>{zh?"执行中…":"Running…"} {progress} {job && <button onClick={()=>cancel(job)}>{zh?"取消上传":"Cancel upload"}</button>}</div>}
    {status && <div role="status">{status}</div>}
    {log && <pre>{log}</pre>}
    </div></div>
  </section>;
}
