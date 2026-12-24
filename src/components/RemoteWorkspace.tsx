import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import TerminalView, { type TerminalProps } from "./TerminalView";
import RemoteFiles from "./RemoteFiles";
import EnvChip from "./EnvChip";
import { askConfirm } from "./confirm";
import { BraceMark } from "./Icon";
import { useLang } from "../i18n";
import "./controls.css";
import "./remote.css";

interface Host {
  host: string;
  user: string;
  port: number;
  keyPath: string;
  fingerprint: string;
  trusted: boolean;
}

export default function RemoteWorkspace(props: TerminalProps & { sidebar: HTMLElement | null }) {
  const { active, args: [sessionId], sidebar } = props;
  const name=props.args[props.args.length-1];
  const env=props.args.length>2 ? props.args[1] : "";
  const { lang } = useLang();
  const zh = lang === "zh";
  const [host, setHost] = useState<Host>();
  const [id, setId] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [verified, setVerified] = useState(false);
  const mounted = useRef(false);
  const [terminalDir,setTerminalDir]=useState("");
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function probe() {
    setBusy(true);
    setError("");
    setVerified(false);
    setHost(undefined);
    try {
      setHost(await invoke<Host>("remote_probe", { sessionId }));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function login(form: HTMLFormElement) {
    if (!host || busy || (!host.trusted && !verified)) return;
    if (document.getElementById("dirty-" + props.sessionId) &&
        !(await askConfirm({
          title: zh ? "重新连接？" : "Reconnect?",
          body: zh ? "有未保存的远程修改，重连后会丢失。" : "Unsaved remote edits will be lost.",
          action: zh ? "丢弃并重连" : "Discard and reconnect",
          danger: true,
        }))) return;
    const input = form.elements.namedItem("secret") as HTMLInputElement;
    const next = crypto.randomUUID();
    setBusy(true);
    setError("");
    try {
      const request = invoke("remote_login", { sessionId, id: next, host, secret: input.value });
      input.value = "";
      await request;
      if (!mounted.current) {
        await invoke("remote_close", { id: next });
        return;
      }
      setOffline(false);
      setTerminalDir("");
      setId(next);
      try {localStorage.setItem("ssh-recent:"+sessionId,String(Date.now()));}catch(e){console.warn(e);}
      props.onRestarted(props.sessionId);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  const hints: Record<string, string> = {
    changedKey: zh ? "服务器指纹已变化，已阻止连接。请向管理员核实主机身份。" : "Host key changed. Connection blocked. Contact the administrator.",
    auth: zh ? "认证失败，请检查用户名、密码或私钥。" : "Check your username, password or private key.",
    key: zh ? "请检查私钥文件和解锁口令。" : "Check the key file and passphrase.",
    network: zh ? "无法建立 SSH 连接，请检查地址、端口、网络和防火墙。" : "Check host, port, network and firewall.",
    timeout: zh ? "连接超时，请检查网络和安全组。" : "Connection timed out. Check your network and firewall.",
    missingUser: zh ? "请在 SSH 设置中填写主机和用户名。" : "Enter host and username in SSH settings.",
    edited: zh ? "会话配置已更改，请重新检测。" : "Session changed. Test again.",
  };
  const hint = hints[error.split(":")[0]];
  // target 同时是部署配置的存储 key（见 ServerPanel），格式不能改；界面上显示用 address
  const target = (env ? "["+env+"] " : "") + (host ? `${host.user}@${host.host}:${host.port}` : name);
  const address = host ? `${host.user}@${host.host}` + (host.port === 22 ? "" : ":" + host.port) : "";
  const title = offline ? (zh ? `${name} 已断开` : `${name} disconnected`) :
    host && !host.trusted ? (zh ? `首次连接 ${name}` : `First connection to ${name}`) :
    (zh ? `连接 ${name}` : `Connect to ${name}`);
  return <div className="remote-ws" style={{display: active ? "flex" : "none"}}>
    {id && host ? <RemoteFiles terminalDir={terminalDir} tabId={props.sessionId} key={"files-" + id} id={id} target={target} address={address} env={env} offline={offline} sidebar={active ? sidebar : null} /> :
      active && sidebar && createPortal(
        <div className="rf">
          <div className="sidebar-head"><span>{zh ? "远程文件" : "Remote files"}</span></div>
          <div className="git-empty">{zh ? "连接后可浏览服务器文件。" : "Connect to browse remote files."}</div>
        </div>, sidebar,
      )}
    {id && !offline && <TerminalView {...props} onCwd={(_,path)=>setTerminalDir(path)} key={id} remoteId={id} onExit={(tab, code) => {
      props.onExit(tab, code);
      setOffline(true);
    }} />}
    {active && (!id || offline) && <section className="rf-login">
      <form onSubmit={e => { e.preventDefault(); void login(e.currentTarget); }}>
        <h1>{title}<EnvChip env={env} /></h1>
        {offline && <p>{zh ? "重新连接前请复制未保存的内容。" : "Copy any unsaved edits before reconnecting."}</p>}
        {!host && !error && <p>{zh ? "先检测连接，这一步只检查网络和主机指纹。" : "Test the connection first. This only checks the network and host key."}</p>}
        {host && <>
          <p>{host.trusted ? (zh ? "主机指纹与之前核对过的一致。" : "The host key matches the one you verified.") :
            (zh ? "请通过云控制台或管理员核对下面的指纹。无法核实时请勿继续。" : "Verify the fingerprint with your provider or administrator before proceeding.")}</p>
          <div className="fingerprint">
            <BraceMark side="left" />
            <div>
              <span>{host.user}@{host.host}:{host.port}</span>
              <code>{host.fingerprint}</code>
            </div>
            <BraceMark side="right" />
          </div>
          {!host.trusted && <label className="check"><input type="checkbox" checked={verified} onChange={e => setVerified(e.target.checked)} />
            {zh ? "已核对指纹，信任此服务器" : "I verified and trust this key"}</label>}
          <label>{host.keyPath ? (zh ? "私钥口令（无口令可留空）" : "Key passphrase (optional)") : (zh ? "登录密码" : "Password")}
            <input type="password" name="secret" autoComplete="off" required={!host.keyPath} disabled={busy} />
          </label>
        </>}
        {error && <div role="alert">{hint ?? error}{hint && error.includes(":") && <details><summary>{zh ? "详情" : "Details"}</summary>{error}</details>}</div>}
        <div className="rf-actions">
          {host && <small>{zh ? "口令只用于这次连接，不会保存" : "Used for this connection only, never saved"}</small>}
          <button type="button" className={host ? "" : "rf-primary"} disabled={busy} onClick={probe}>
            {busy && !host ? (zh ? "检测中…" : "Testing…") : host ? (zh ? "重新检测" : "Test again") : (zh ? "检测连接" : "Test connection")}
          </button>
          {host && <button className="rf-primary" disabled={busy || !(host.trusted || verified)}>
            {busy ? (zh ? "连接中…" : "Connecting…") : (zh ? "连接" : "Connect")}</button>}
        </div>
      </form>
    </section>}
  </div>;
}
