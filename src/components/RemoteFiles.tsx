import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import ServerPanel from "./ServerPanel";
import { useTransfer } from "./useTransfer";
import { formatSize, quote } from "./remoteTasks";
import EnvChip from "./EnvChip";
import Icon, { BraceMark, type IconName } from "./Icon";
import { useLang } from "../i18n";

interface Entry { name: string; dir: boolean; file: boolean; size: number | null }
interface Listing { dir: string; entries: Entry[] }
interface Props { terminalDir?: string; tabId: string; id: string; target: string; address: string; env: string; offline: boolean; sidebar: HTMLElement | null }
type Operation = "create" | "mkdir" | "rename" | "delete";
type Action = {op: "read" | "list" | Operation; target?: string}
  | {op: "save"; original: string; text: string};

function child(dir: string, name: string) {
  return (dir === "/" ? "" : dir) + "/" + name;
}

export default function RemoteFiles({ terminalDir, tabId, id, target, address, env, offline, sidebar }: Props) {
  const zh = useLang().lang === "zh";
  const [listing, setListing] = useState<Listing>({ dir: ".", entries: [] });
  const { dir, entries } = listing;
  const [selected, select] = useState<Entry>();
  const path = child(dir, selected?.name ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [op, setOp] = useState<Operation>();
  const [edit, setEdit] = useState<{ path: string; original: string; text: string }>();
  const [discard, setDiscard] = useState(false);
  const [goto, setGoto] = useState(".");
  const [manage,setManage] = useState(false);
  const [filter,setFilter] = useState("");
  const request = useCallback(<T,>(path: string, action: Action) =>
    invoke<T>("remote_files", { id, path, action }), [id]);

  const run = useCallback(async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setDone("");
    try { await fn(); }
    catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }, []);

  const load = useCallback(async (to: string) => {
    const next = await request<Listing>(to, {op: "list"});
    next.entries.sort((a,b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
    setListing(next);
    setFilter("");
    setGoto(next.dir);
    select(undefined);
  }, [request]);

  useEffect(() => {
    void Promise.resolve().then(() => run(() => load(".")));
  }, [load, run]);

  const refresh = useCallback(() => run(() => load(dir)),[run,load,dir]);
  const transfers = useTransfer(id,target,dir,!!sidebar && !busy && !offline && !op && !edit && !manage && dir!== "." && dir===goto,zh,refresh);
  const locked = busy || offline || !!transfers.progress;
  // 路径栏改了还没回车时，这些操作会落在旧目录上，先禁用
  const unready = locked || dir === "." || dir !== goto || !!edit || !!op;
  const show = (item: Entry) => run(async () => {
    const file = child(dir, item.name);
    if (item.dir) return load(file);
    if (!item.file) return;
    const text = await request<string>(file, {op:"read"});
    setEdit({path:file, text, original:text});
    setDiscard(false);
  });

  function save() {
    if (!edit || locked || edit.original === edit.text) return;
    void run(async () => {
      // textarea 会规整换行，保留原有 CRLF 文件的行尾。
      const text = edit.original.includes("\r\n") ? edit.text.replace(/\r?\n/g,"\r\n") : edit.text;
      await request(edit.path,{op:"save",original:edit.original,text});
      setEdit(undefined);
      setDone(zh ? "保存成功" : "Saved");
      await load(dir);
    });
  }

  const labels = zh ? {create:"新建文件", mkdir:"新建目录", rename:"移动 / 重命名", delete:"永久删除"} :
    {create:"New file", mkdir:"New folder", rename:"Move / rename", delete:"Delete permanently"};

  function submit(operation: Operation, value: string) {
    void run(async () => {
      if (operation !== "delete" && (!value || (operation !== "rename" && value.includes("/")))) throw "path";
      const dest = value.startsWith("/") ? value : child(dir,value);
      if (operation === "rename") await request(path,{op:operation,target:dest});
      else await request(operation === "delete" ? path : dest, {op:operation});
      setOp(undefined);
      setDone(zh ? "操作成功" : "Done");
      await load(dir);
    });
  }

  const hints: Record<string,string> = {
    path: zh ? "请使用有效文件名或绝对路径，不能含 .. 路径段。" : "Use a valid name or absolute path without .. segments.",
    conflict: zh ? "远程内容已变化，未覆盖。请复制修改内容，再重新打开文件。" : "Remote content changed. Copy your edits before reopening.",
    permissions: zh ? "无法安全保留所有者、用户组或权限，已取消保存。" : "Cannot preserve ownership or permissions safely.",
    atomic: zh ? "服务器不支持原子替换，原文件未改动。" : "Atomic replacement unavailable. Original unchanged.",
    textOnly: zh ? "仅可编辑 1 MiB 以内的 UTF-8 文本。其他文件请下载。" : "Only UTF-8 text up to 1 MiB can be edited. Download other files.",
    offline: zh ? "已断开连接。" : "Disconnected.",
    timeout: zh ? "请求超时，请检查连接。" : "Request timed out. Check your connection.",
  };
  const message = hints[error] ?? (/permission|denied/i.test(error) ? (zh ? "权限不足，请检查当前用户权限。" : "Check access permissions.") :
    (zh ? "操作失败，请检查权限、同名文件、目录是否为空或 SFTP 服务状态。" : "Check permissions, name conflicts, non-empty folders or SFTP availability."));
  const feedback = error ? <div role="alert">{message}{!hints[error] && <details><summary>{zh ? "详情" : "Details"}</summary>{error}</details>}</div> :
    <span role="status">{busy ? (zh ? "处理中…" : "Working…") : done}</span>;
  const marker = edit && edit.text !== edit.original ? <span hidden id={"dirty-" + tabId} /> : null;
  // 面板里可能解压、压缩或发布出新条目，关闭时刷新列表，否则看起来像没生效
  const panel = manage && <ServerPanel selected={selected ? path : undefined} id={id} dir={dir} target={target} address={address} env={env} visible={!!sidebar && !offline} close={()=>{setManage(false);void refresh();}}/>;
  if (!sidebar) return <>{marker}{panel}</>;
  const tool = (icon: IconName, label: string, disabled: boolean, onClick: () => void) =>
    <button className="sidebar-actions" title={label} aria-label={label} disabled={disabled} onClick={onClick}><Icon name={icon} size={14} /></button>;
  return <>{marker}{panel}
    {!offline && <div className="ws-bar" inert={!!edit || !!op || manage}>
      <span className="ws-address" title={target}>{address}</span>
      <EnvChip env={env} />
      <span className="ws-gap" />
      <button className="ghost" disabled={unready} title={dir}
        onClick={()=>run(async()=>{await invoke("remote_write",{id,data:"cd -- "+quote(dir)});})}>{zh?"填入 cd":"Insert cd"}</button>
      {terminalDir && <button className="ghost" disabled={unready} title={terminalDir} onClick={()=>run(()=>load(terminalDir))}>{zh?"前往终端目录":"Go to shell folder"}</button>}
      <button disabled={locked} onClick={()=>setManage(true)}>{zh?"服务器管理":"Manage server"}</button>
      <button onClick={()=>void invoke("remote_close",{id}).catch(e=>setError(String(e)))}>{zh?"断开":"Disconnect"}</button>
    </div>}
    {createPortal(<section className="rf" inert={!!edit || !!op || manage && !offline}>
      <div className="sidebar-head">
        <span title={target}>{zh ? "远程文件" : "Remote files"}</span>
        {tool("file", labels.create, unready, () => setOp("create"))}
        {tool("folderPlus", labels.mkdir, unready, () => setOp("mkdir"))}
        {tool("upload", zh ? "上传文件" : "Upload files", unready, () => transfers.choose(false))}
        {tool("folderUp", zh ? "上传目录" : "Upload folder", unready, () => transfers.choose(true))}
        {tool("refresh", zh ? "刷新" : "Refresh", locked, () => run(() => load(dir)))}
      </div>
      <form onSubmit={e => { e.preventDefault(); void run(() => load(goto)); }}>
        <input className="rf-path" aria-label={zh ? "远程路径" : "Remote path"} title={zh ? "按回车前往" : "Press Enter to go"}
          value={goto} disabled={locked} onChange={e => setGoto(e.target.value)} />
      </form>
      {dir !== goto && <small>{zh ? "按回车前往该路径" : "Press Enter to navigate"}</small>}
      <label className="search-box">
        <Icon name="search" size={14} />
        <input placeholder={zh?"筛选 · 可拖入文件上传":"Filter · drop files to upload"} aria-label={zh?"筛选":"Filter"}
          value={filter} onChange={e=>{select(undefined);setFilter(e.target.value);}}/>
      </label>
      <div className="rf-list">
        {dir !== "/" && dir !== "." && <button className="tree-item" disabled={locked} title={zh ? "上级目录" : "Parent folder"}
          onClick={() => run(() => load(dir.slice(0,dir.lastIndexOf("/")) || "/"))}>
          <Icon name="folder" size={15} className="tree-icon rf-dir" /><span className="tree-name">..</span>
        </button>}
        {entries.filter(e=>e.name.toLowerCase().includes(filter.toLowerCase())).map(item => {
          const on = selected?.name === item.name;
          return <button key={item.name} className={"tree-item" + (on ? " selected" : "")} disabled={locked || dir !== goto} title={item.name}
            aria-pressed={on} onClick={() => select(item)} onDoubleClick={() => show(item)}>
            {on && <BraceMark side="left" />}
            <Icon name={item.dir ? "folder" : item.file ? "file" : "link"} size={15} className={"tree-icon" + (item.dir ? " rf-dir" : "")} />
            <span className="tree-name">{item.name}</span>
            {item.file && item.size !== null && <span className="rf-size">{formatSize(item.size)}</span>}
            {on && <BraceMark side="right" />}
          </button>;
        })}
        {dir !== "." && !entries.length && <p>{zh ? "空目录" : "Empty folder"}</p>}
      </div>
      {selected && <div className="rf-box">
        <div className="rf-name"><strong>{selected.name}</strong> {selected.file && selected.size !== null && <small title={selected.size.toLocaleString() + " B"}>{formatSize(selected.size)}</small>}</div>
        <fieldset className="rf-grid" disabled={locked || dir !== goto}>
          {(selected.file || selected.dir) && <button onClick={() => show(selected)}>{zh ? "打开" : "Open"}</button>}
          {(selected.file || selected.dir) && <button title={zh?"下载到目录":"Download to folder"} onClick={()=>transfers.choose(true,path)}>{zh?"下载":"Download"}</button>}
          <button onClick={() => setOp("rename")}>{labels.rename}</button>
          <button className="rf-danger" onClick={() => setOp("delete")}>{labels.delete}</button>
        </fieldset>
      </div>}
      {(transfers.progress || transfers.message || transfers.retry) && <div className="rf-box">
        {transfers.progress && <>
          <div className="rf-progress">
            <span title={transfers.progress.name}>{transfers.progress.name.split(/[\\/]/).pop()}</span>
            <small>{formatSize(transfers.progress.done)} / {formatSize(transfers.progress.total)}</small>
            <button onClick={transfers.stop}>{zh?"取消":"Cancel"}</button>
          </div>
          <progress aria-label={zh?"传输进度":"Transfer progress"} value={transfers.progress.done} max={transfers.progress.total || 1}/>
        </>}
        {transfers.message && <div className="rf-name">{transfers.message}</div>}
        {transfers.retry && <button disabled={locked} onClick={transfers.retry}>{zh?"重试未完成项":"Retry remaining"}</button>}
      </div>}
      {!edit && !op && feedback}
    </section>, sidebar)}
    {op && <section className="rf-login rf-modal">
      <form onSubmit={e => {e.preventDefault(); submit(op,String(new FormData(e.currentTarget).get("value") ?? ""));}}>
        <small title={target}>{address}<EnvChip env={env} /></small>
        <h1>{labels[op]}</h1>
        <code>{op === "delete" || op === "rename" ? path : dir}</code>
        {op === "delete" ? <p>{zh ? "远程删除无法撤销。目录必须为空。" : "Cannot be undone. Folders must be empty."}</p> :
          <label>{op === "rename" ? (zh ? "新名称或完整目标路径" : "New name or absolute path") : (zh ? "名称" : "Name")}
            <input autoFocus required name="value" defaultValue={op === "rename" ? selected?.name : ""} />
          </label>}
        {feedback}
        <div className="rf-actions">
          <button type="button" disabled={busy} onClick={() => {setOp(undefined);setError("");}}>{zh ? "取消" : "Cancel"}</button>
          <button className={op === "delete" ? "rf-danger" : "rf-primary"} disabled={locked}>{labels[op]}</button>
        </div>
      </form>
    </section>}
    {edit && <section className="rf-editor" onKeyDown={e => {
      if (e.ctrlKey && e.code === "KeyS") {e.preventDefault();save();}
    }}>
      <div className="rf-title"><Icon name="file" size={15} /><strong>{edit.path}</strong><small>{address}</small><EnvChip env={env} /></div>
      <textarea spellCheck={false} autoFocus readOnly={locked} value={edit.text} onChange={e => {
        setDiscard(false);
        setEdit({...edit,text:e.target.value});
      }} />
      {feedback}
      <div className="rf-actions">
        <button disabled={busy} onClick={() => {
          if (edit.original !== edit.text && !discard) setDiscard(true);
          else {setEdit(undefined);setError("");}
        }}>{discard ? (zh ? "确认丢弃修改" : "Discard edits?") : (zh ? "关闭" : "Close")}</button>
        <button className="rf-primary" disabled={locked || edit.original === edit.text} onClick={save}>{zh ? "保存" : "Save"} Ctrl+S</button>
      </div>
    </section>}
  </>;
}
