//! 原生 SSH 工作区。每次登录使用独立 ID，终端与 SFTP 共用已验证的连接。
pub(crate) mod ops;
pub(crate) mod transfer;
use russh::{
    client,
    keys::{HashAlg, PrivateKeyWithHashAlg, PublicKeyOrCertificate},
    ChannelMsg,
};
use russh_sftp::client::SftpSession;
use serde::Serialize;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::{
    sync::{mpsc, OnceCell},
    time::timeout,
};

type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

struct Verify {
    expected: Option<String>,
    observed: Arc<Mutex<Option<String>>>,
}

impl client::Handler for Verify {
    type Error = russh::Error;
    async fn check_server_key(
        &mut self,
        key: &PublicKeyOrCertificate,
    ) -> std::result::Result<bool, Self::Error> {
        let fingerprint = key.public_key().fingerprint(HashAlg::Sha256).to_string();
        let valid = self.expected.as_ref() == Some(&fingerprint);
        *self.observed.lock().unwrap() = Some(fingerprint);
        Ok(valid)
    }
}

enum Input {
    Data(String),
    Size(u32, u32),
}
pub(crate) struct Connection {
    /// 对应 SSH 会话列表里的 id，数据库隧道用它找现成的连接
    session: String,
    client: client::Handle<Verify>,
    files: OnceCell<SftpSession>,
    input: OnceCell<mpsc::Sender<Input>>,
    stop: tokio::sync::Notify,
}

impl Connection {
    /// 让服务器代为连接 host:port，地址从服务器一侧解析
    pub(crate) async fn tunnel(
        &self,
        host: &str,
        port: u16,
    ) -> Result<russh::ChannelStream<client::Msg>> {
        self.client
            .channel_open_direct_tcpip(host, port.into(), "127.0.0.1", 0)
            .await
            .map(|c| c.into_stream())
            .map_err(|e| format!("tunnel: {e}"))
    }
    pub(crate) fn serves(&self, session: &str) -> bool {
        self.session == session && !self.client.is_closed()
    }
}

#[derive(Default)]
pub(crate) struct Remotes(Mutex<HashMap<String, Arc<Connection>>>);
impl Remotes {
    fn get(&self, id: &str) -> Result<Arc<Connection>> {
        self.0
            .lock()
            .map_err(err)?
            .get(id)
            .cloned()
            .ok_or("offline".into())
    }
    /// 这个 SSH 会话已经登录好的连接
    pub(crate) fn live(&self, session: &str) -> Option<Arc<Connection>> {
        self.0
            .lock()
            .ok()?
            .values()
            .find(|c| c.serves(session))
            .cloned()
    }
    /// 取走一条专为数据库登录的连接，之后它的生命周期跟着数据库会话走
    pub(crate) fn take(&self, id: &str) -> Option<Arc<Connection>> {
        self.0.lock().ok()?.remove(id)
    }
    fn send(&self, id: &str, msg: Input) -> Result<()> {
        self.get(id)?
            .input
            .get()
            .ok_or("offline")?
            .try_send(msg)
            .map_err(err)
    }
}

#[derive(Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Host {
    host: String,
    port: u16,
    user: String,
    key_path: String,
    fingerprint: String,
    trusted: bool,
}

// 先探测指纹（未信任时握手必须失败），用户核对后再建立真正的连接。
// 使用独立的固定指纹记录，删除会话或修改显示名不会重置主机信任。
async fn handshake(
    app: &AppHandle,
    session_id: &str,
    approved: Option<String>,
) -> Result<(Host, Option<client::Handle<Verify>>)> {
    let s = super::ssh::find_session(app, session_id)?;
    let host = s.host.trim().to_ascii_lowercase();
    let port = if s.port == 0 { 22 } else { s.port };
    let user = s.user.trim().to_owned();
    if user.is_empty() || host.is_empty() {
        return Err("missingUser".into());
    }
    let dir = app.path().app_config_dir().map_err(err)?.join("host-keys");
    std::fs::create_dir_all(&dir).map_err(err)?;
    let path = dir.join(format!(
        "{}-{port}",
        host.as_bytes()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    ));
    let pinned = match std::fs::read_to_string(&path) {
        Ok(v) => Some(v),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(err(e)),
    };
    if let (Some(saved), Some(confirmed)) = (&pinned, &approved) {
        if saved != confirmed {
            return Err("changedKey".into());
        }
    }
    let observed = Arc::new(Mutex::new(None));
    let handler = Verify {
        expected: pinned.clone().or(approved.clone()),
        observed: observed.clone(),
    };
    let config = client::Config {
        keepalive_interval: Some(Duration::from_secs(20)),
        keepalive_max: 3,
        ..Default::default()
    };
    let result = client::connect(Arc::new(config), (host.as_str(), port), handler).await;
    let observed = observed.lock().map_err(err)?.clone();
    let Some(fingerprint) = observed else {
        return Err(format!(
            "network: {}",
            result.err().map(err).unwrap_or_default()
        ));
    };
    if pinned
        .as_ref()
        .or(approved.as_ref())
        .is_some_and(|v| v != &fingerprint)
    {
        return Err("changedKey".into());
    }
    let info = Host {
        host,
        port,
        user,
        key_path: s.key_path.trim().into(),
        fingerprint,
        trusted: pinned.is_some(),
    };
    if approved.is_none() {
        return Ok((info, None));
    }
    let client = result.map_err(err)?;
    if pinned.is_none() {
        use std::io::Write;
        std::fs::File::create_new(path)
            .and_then(|mut f| f.write_all(info.fingerprint.as_bytes()))
            .map_err(err)?;
    }
    Ok((info, Some(client)))
}

#[tauri::command]
pub(crate) async fn remote_probe(app: AppHandle, session_id: String) -> Result<Host> {
    timeout(Duration::from_secs(15), handshake(&app, &session_id, None))
        .await
        .map_err(|_| "timeout")?
        .map(|v| v.0)
}

#[tauri::command]
pub(crate) async fn remote_login(
    app: AppHandle,
    state: State<'_, Remotes>,
    session_id: String,
    id: String,
    host: Host,
    secret: String,
) -> Result<()> {
    let client = timeout(Duration::from_secs(30), async {
        let (actual, client) = handshake(&app, &session_id, Some(host.fingerprint.clone())).await?;
        if (host.host, host.port, host.user, host.key_path)
            != (
                actual.host,
                actual.port,
                actual.user.clone(),
                actual.key_path.clone(),
            )
        {
            return Err("edited".to_string());
        }
        let mut client = client.ok_or("offline")?;
        let auth = if actual.key_path.is_empty() {
            client.authenticate_password(actual.user, secret).await
        } else {
            let key = tokio::task::spawn_blocking(move || {
                russh::keys::load_secret_key(
                    actual.key_path,
                    (!secret.is_empty()).then_some(secret.as_str()),
                )
            })
            .await
            .map_err(err)?
            .map_err(|e| format!("key: {e}"))?;
            let hash = client
                .best_supported_rsa_hash()
                .await
                .map_err(err)?
                .flatten();
            client
                .authenticate_publickey(
                    actual.user,
                    PrivateKeyWithHashAlg::new(Arc::new(key), hash),
                )
                .await
        }
        .map_err(err)?;
        if !auth.success() {
            return Err("auth".into());
        }
        Ok(client)
    })
    .await
    .map_err(|_| "timeout")??;
    state.0.lock().map_err(err)?.insert(
        id,
        Arc::new(Connection {
            session: session_id,
            client,
            files: OnceCell::new(),
            input: OnceCell::new(),
            stop: Default::default(),
        }),
    );
    Ok(())
}

#[tauri::command]
pub(crate) async fn remote_start(
    app: AppHandle,
    state: State<'_, Remotes>,
    id: String,
    rows: u32,
    cols: u32,
) -> Result<()> {
    let conn = state.get(&id)?;
    let mut channel = timeout(Duration::from_secs(15), conn.client.channel_open_session())
        .await
        .map_err(|_| "timeout")?
        .map_err(err)?;
    channel
        .request_pty(true, "xterm-256color", cols, rows, 0, 0, &[])
        .await
        .map_err(err)?;
    channel.request_shell(true).await.map_err(err)?;
    let (tx, mut rx) = mpsc::channel(512);
    conn.input.set(tx).map_err(|_| "already started")?;
    tauri::async_runtime::spawn(async move {
        let mut code = None;
        loop {
            tokio::select! {
                _ = conn.stop.notified() => break,
                msg = rx.recv() => {
                    let sent = match msg {
                        Some(Input::Data(data)) => channel.data_bytes(data.into_bytes()).await,
                        Some(Input::Size(w, h)) => channel.window_change(w, h, 0, 0).await,
                        None => break,
                    };
                    if sent.is_err() { break; }
                },
                msg = channel.wait() => match msg {
                    Some(ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. }) => {
                        // 以字节交给 xterm 增量解码，避免中文跨包时出现替换字符。
                        let event = json!({"id": id, "data": data.as_ref()});
                        if app.emit("pty-output", event).is_err() { break; }
                    },
                    Some(ChannelMsg::ExitStatus { exit_status }) => code = Some(exit_status),
                    None | Some(ChannelMsg::Close | ChannelMsg::Failure) => break,
                    _ => {}
                }
            }
        }
        if let Ok(mut map) = app.state::<Remotes>().0.lock() {
            map.remove(&id);
        }
        let _ = app.emit("pty-exit", serde_json::json!({"id":id,"code":code}));
    });
    Ok(())
}

#[tauri::command]
pub(crate) fn remote_write(state: State<Remotes>, id: String, data: String) -> Result<()> {
    state.send(&id, Input::Data(data))
}
#[tauri::command]
pub(crate) fn remote_resize(state: State<Remotes>, id: String, rows: u32, cols: u32) -> Result<()> {
    let conn = state.get(&id)?;
    if conn.input.get().is_some() {
        state.send(&id, Input::Size(cols, rows))?
    }
    Ok(())
}
#[tauri::command]
pub(crate) fn remote_close(state: State<Remotes>, id: String) -> Result<()> {
    if let Some(conn) = state.0.lock().map_err(err)?.remove(&id) {
        conn.stop.notify_one();
    }
    Ok(())
}

use russh_sftp::protocol::{FileAttributes, OpenFlags};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const MAX_TEXT: u64 = 1024 * 1024;

#[tauri::command]
pub(crate) async fn remote_pick_key() -> Option<String> {
    rfd::AsyncFileDialog::new()
        .pick_file()
        .await
        .map(|f| f.path().to_string_lossy().into_owned())
}

fn valid_name(name: &str) -> bool {
    !matches!(name, "" | "." | "..") && !name.contains('/') && !name.chars().any(char::is_control)
}
fn valid_path(path: &str) -> bool {
    path.starts_with('/') && path[1..].split('/').all(valid_name)
}

async fn read_text(fs: &SftpSession, path: &str) -> Result<String> {
    let meta = fs.symlink_metadata(path).await.map_err(err)?;
    if !meta.file_type().is_file() || meta.len() > MAX_TEXT {
        return Err("textOnly".into());
    }
    let mut data = Vec::new();
    fs.open(path)
        .await
        .map_err(err)?
        .take(MAX_TEXT + 1)
        .read_to_end(&mut data)
        .await
        .map_err(err)?;
    if data.len() as u64 > MAX_TEXT || data.contains(&0) {
        return Err("textOnly".into());
    }
    String::from_utf8(data).map_err(|_| "textOnly".into())
}

// 新文件排他创建。上传与编辑先写同目录临时文件，传输失败时保留原件。
async fn stage(
    fs: &SftpSession,
    path: &str,
    source: impl tokio::io::AsyncRead + Unpin,
    original: Option<&str>,
) -> Result<()> {
    let (parent, _) = path.rsplit_once('/').ok_or("path")?;
    let tmp = format!("{parent}/.brace-{}.tmp", super::history::new_nonce());
    let mut attrs = FileAttributes::empty();
    attrs.permissions = Some(0o600);
    let mut file = fs
        .open_with_flags_and_attributes(
            tmp.as_str(),
            OpenFlags::CREATE | OpenFlags::WRITE | OpenFlags::EXCLUDE,
            attrs,
        )
        .await
        .map_err(err)?;
    let mut source = source;
    let result = async {
        tokio::io::copy(&mut source, &mut file).await.map_err(err)?;
        file.flush().await.map_err(err)?;
        if let Some(expected) = original {
            let old = fs.symlink_metadata(path).await.map_err(err)?;
            let new = file.metadata().await.map_err(err)?;
            if old.uid.is_none()
                || old.gid.is_none()
                || old.uid != new.uid
                || old.gid != new.gid
                || old
                    .permissions
                    .is_none_or(|p| p & 0o7000 != 0 || p & 0o200 == 0)
            {
                return Err("permissions".to_string());
            }
            let mut mode = FileAttributes::empty();
            mode.permissions = old.permissions.map(|p| p & 0o777);
            file.set_metadata(mode).await.map_err(err)?;
            file.close().await.map_err(err)?;
            if read_text(fs, path).await? != expected {
                return Err("conflict".into());
            }
            if !fs.posix_rename(tmp.as_str(), path).await.map_err(err)? {
                return Err("atomic".into());
            }
        } else {
            file.close().await.map_err(err)?;
            fs.rename(tmp.as_str(), path).await.map_err(err)?;
        }
        Ok(())
    }
    .await;
    if result.is_err() {
        let _ = fs.remove_file(tmp).await;
    }
    result
}

#[derive(serde::Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub(crate) enum Action {
    List,
    Read,
    Create,
    Mkdir,
    Delete,
    Rename { target: String },
    Save { original: String, text: String },
}

#[tauri::command]
pub(crate) async fn remote_files(
    state: State<'_, Remotes>,
    id: String,
    path: String,
    action: Action,
) -> Result<Value> {
    use Action::*;
    let directory = matches!(action, List);
    if !valid_path(&path) && !(directory && path == "/") && !(matches!(action, List) && path == ".")
    {
        return Err("path".into());
    }
    let conn = state.get(&id)?;
    operate(files(&conn).await?, &path, action).await
}

async fn files(conn: &Connection) -> Result<&SftpSession> {
    let fs = conn.files.get_or_try_init(|| async {
        let ch = conn.client.channel_open_session().await.map_err(err)?;
        ch.request_subsystem(true, "sftp").await.map_err(err)?;
        let s = SftpSession::new(ch.into_stream())
            .await
            .map_err(|e| format!("sftp: {e}"))?;
        s.set_timeout(20);
        Ok::<_, String>(s)
    });
    let fs = timeout(Duration::from_secs(20), fs)
        .await
        .map_err(|_| "timeout")??;
    Ok(fs)
}

async fn operate(fs: &SftpSession, p: &str, action: Action) -> Result<Value> {
    use Action::*;
    match action {
        List => {
            let dir = fs.canonicalize(p).await.map_err(err)?;
            if dir != "/" && !valid_path(&dir) {
                return Err("path".into());
            }
            let entries = fs
                .read_dir(dir.as_str())
                .await
                .map_err(err)?
                .filter_map(|e| {
                    let name = e.file_name();
                    valid_name(&name).then(|| {
                        json!({
                            "name": name, "dir": e.file_type().is_dir(),
                            "file": e.file_type().is_file(), "size": e.metadata().size
                        })
                    })
                })
                .collect::<Vec<_>>();
            return Ok(json!({"dir":dir,"entries":entries}));
        }
        Create => fs
            .open_with_flags(p, OpenFlags::CREATE | OpenFlags::WRITE | OpenFlags::EXCLUDE)
            .await
            .map_err(err)?
            .close()
            .await
            .map_err(err)?,
        Mkdir => fs.create_dir(p).await.map_err(err)?,
        Delete => {
            if fs
                .symlink_metadata(p)
                .await
                .map_err(err)?
                .file_type()
                .is_dir()
            {
                fs.remove_dir(p).await.map_err(err)?
            } else {
                fs.remove_file(p).await.map_err(err)?
            }
        }
        Rename { target } => {
            if !valid_path(&target) {
                return Err("path".into());
            }
            fs.rename(p, target).await.map_err(err)?;
        }
        Read => return Ok(json!(read_text(fs, p).await?)),
        Save { original, text } => {
            if text.len() as u64 > MAX_TEXT || text.contains('\0') {
                return Err("textOnly".into());
            }
            stage(fs, p, text.as_bytes(), Some(&original)).await?;
        }
    }
    Ok(Value::Bool(true))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn excludes_root_and_traversal() {
        for path in [
            "", "/", "../x", "/a/../b", "//a", "/a/.", "/a/", "/a\0b", "/a\nb",
        ] {
            assert!(!valid_path(path));
        }
        assert!(valid_path("/home/普通用户/it's a file.txt"));
    }
}

#[cfg(test)]
pub(crate) mod protocol_tests {
    use super::*;
    use russh::{
        keys::{Algorithm, PrivateKey},
        server,
    };

    struct TestServer;
    impl server::Handler for TestServer {
        type Error = russh::Error;
        async fn auth_password(
            &mut self,
            _: &str,
            _: &str,
        ) -> std::result::Result<server::Auth, Self::Error> {
            Ok(server::Auth::Accept)
        }
        // 和真实 sshd 一样替客户端去连目标地址，数据库隧道的测试用
        async fn channel_open_direct_tcpip(
            &mut self,
            channel: russh::Channel<server::Msg>,
            host: &str,
            port: u32,
            _: &str,
            _: u32,
            reply: server::ChannelOpenHandle,
            _: &mut server::Session,
        ) -> std::result::Result<(), Self::Error> {
            if let Ok(mut to) = tokio::net::TcpStream::connect((host, port as u16)).await {
                reply.accept().await;
                tokio::spawn(async move {
                    let _ =
                        tokio::io::copy_bidirectional(&mut channel.into_stream(), &mut to).await;
                });
            }
            Ok(())
        }
    }

    /// 一条连到进程内测试服务器、已登录的连接
    pub(crate) async fn connected(session: &str) -> Arc<Connection> {
        let key = PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap();
        let expected = Some(key.public_key().fingerprint(HashAlg::Sha256).to_string());
        let config = server::Config {
            keys: vec![key],
            ..Default::default()
        };
        let (a, b) = tokio::io::duplex(65536);
        tokio::spawn(async move {
            if let Ok(session) = server::run_stream(Arc::new(config), b, TestServer).await {
                let _ = session.await;
            }
        });
        let verify = Verify {
            expected,
            observed: Default::default(),
        };
        let mut client = client::connect_stream(Default::default(), a, verify)
            .await
            .unwrap();
        assert!(client
            .authenticate_password("test", "")
            .await
            .unwrap()
            .success());
        Arc::new(Connection {
            session: session.into(),
            client,
            files: OnceCell::new(),
            input: OnceCell::new(),
            stop: Default::default(),
        })
    }

    #[tokio::test]
    async fn verifies_host_before_authentication() {
        let key = PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap();
        let fingerprint = key.public_key().fingerprint(HashAlg::Sha256).to_string();
        for expected in [None, Some("other".into()), Some(fingerprint.clone())] {
            let config = server::Config {
                keys: vec![key.clone()],
                ..Default::default()
            };
            let (a, b) = tokio::io::duplex(65536);
            tokio::spawn(async move {
                if let Ok(session) = server::run_stream(Arc::new(config), b, TestServer).await {
                    let _ = session.await;
                }
            });
            let observed = Arc::new(Mutex::new(None));
            let verify = Verify {
                expected: expected.clone(),
                observed: observed.clone(),
            };
            let result = client::connect_stream(Default::default(), a, verify).await;
            assert_eq!(*observed.lock().unwrap(), Some(fingerprint.clone()));
            if expected.as_ref() == Some(&fingerprint) {
                let mut client = result.unwrap();
                assert!(client
                    .authenticate_password("test", super::super::history::new_nonce())
                    .await
                    .unwrap()
                    .success());
            } else {
                assert!(result.is_err())
            }
        }
    }

    // 可选协议集成测试：只在临时目录与本机 OpenSSH 子进程通讯。
    #[tokio::test]
    #[ignore = "set BRACE_SFTP_SERVER to the local sftp-server executable"]
    async fn openssh_file_roundtrip() {
        use std::process::Stdio;
        let tmp = tempfile::tempdir().unwrap();
        let mut child =
            tokio::process::Command::new(std::env::var_os("BRACE_SFTP_SERVER").unwrap())
                .current_dir(tmp.path())
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .kill_on_drop(true)
                .spawn()
                .unwrap();
        let stream = tokio::io::join(child.stdout.take().unwrap(), child.stdin.take().unwrap());
        let fs = SftpSession::new(stream).await.unwrap();
        let root = operate(&fs, ".", Action::List).await.unwrap();
        let dir = format!("{}/test", root["dir"].as_str().unwrap());
        operate(&fs, &dir, Action::Mkdir).await.unwrap();
        transfer::roundtrip(&fs, &dir).await;
        let path = format!("{dir}/a b.txt");
        operate(&fs, &path, Action::Create).await.unwrap();
        assert!(operate(&fs, &path, Action::Create).await.is_err());
        assert!(operate(&fs, &dir, Action::Delete).await.is_err());
        let save = || Action::Save {
            original: String::new(),
            text: "中文\n".into(),
        };
        operate(&fs, &path, save()).await.unwrap();
        assert_eq!(operate(&fs, &path, save()).await.unwrap_err(), "conflict");
        assert!(stage(&fs, &path, &b"overwrite"[..], None).await.is_err());
        let target = format!("{dir}/moved.txt");
        operate(
            &fs,
            &path,
            Action::Rename {
                target: target.clone(),
            },
        )
        .await
        .unwrap();
        assert_eq!(operate(&fs, &target, Action::Read).await.unwrap(), "中文\n");
        operate(&fs, &target, Action::Delete).await.unwrap();
        operate(&fs, &dir, Action::Delete).await.unwrap();
        fs.close().await.unwrap();
        let _ = child.kill().await;
    }
}

#[cfg(test)]
mod loopback {
    use super::*;

    // 仅用于隔离的本机测试服务器，不读取用户的会话和 known_hosts。
    #[tokio::test]
    #[ignore = "requires a loopback OpenSSH server and BRACE_LAB_PORT, BRACE_LAB_KEY, BRACE_LAB_SHA256"]
    async fn terminal_and_files_share_one_login() {
        timeout(Duration::from_secs(45), run()).await.unwrap();
    }

    async fn run() {
        let port = std::env::var("BRACE_LAB_PORT")
            .unwrap()
            .parse::<u16>()
            .unwrap();
        let verifier = Verify {
            expected: Some(std::env::var("BRACE_LAB_SHA256").unwrap()),
            observed: Default::default(),
        };
        let mut client = client::connect(Default::default(), ("127.0.0.1", port), verifier)
            .await
            .unwrap();
        let key =
            russh::keys::load_secret_key(std::env::var("BRACE_LAB_KEY").unwrap(), None).unwrap();
        let hash = client.best_supported_rsa_hash().await.unwrap().flatten();
        let auth = client
            .authenticate_publickey("deploy", PrivateKeyWithHashAlg::new(Arc::new(key), hash))
            .await
            .unwrap();
        assert!(auth.success());
        let conn = Connection {
            session: String::new(),
            client,
            files: OnceCell::new(),
            input: OnceCell::new(),
            stop: Default::default(),
        };
        let mut term = conn.client.channel_open_session().await.unwrap();
        term.request_pty(true, "xterm-256color", 80, 24, 0, 0, &[])
            .await
            .unwrap();
        term.request_shell(true).await.unwrap();
        let fs = files(&conn).await.unwrap();
        let home = fs.canonicalize(".").await.unwrap();
        assert_eq!(home, "/home/deploy");
        let dir = format!("{home}/brace-test-{}", crate::history::new_nonce());
        operate(fs, &dir, Action::Mkdir).await.unwrap();
        transfer::roundtrip(fs, &dir).await;
        let path = format!("{dir}/note.txt");
        stage(fs, &path, &b"first"[..], None).await.unwrap();
        operate(
            fs,
            &path,
            Action::Save {
                original: "first".into(),
                text: "跨通道验证".into(),
            },
        )
        .await
        .unwrap();
        let cmd = format!("cat '{path}'; exit\r");
        term.data(cmd.as_bytes()).await.unwrap();
        let mut bytes = Vec::new();
        while let Some(msg) = term.wait().await {
            match msg {
                ChannelMsg::Data { data } => bytes.extend_from_slice(&data),
                ChannelMsg::Close => break,
                ChannelMsg::Failure => panic!("SSH PTY request failed"),
                _ => {}
            }
        }
        assert!(String::from_utf8_lossy(&bytes).contains("跨通道验证"));
        operate(fs, &path, Action::Delete).await.unwrap();
        operate(fs, &dir, Action::Delete).await.unwrap();
    }
}
