use super::*;
use std::{
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};
use tauri::ipc::Channel;
use tokio::fs;

#[derive(Default)]
pub(crate) struct Jobs(Mutex<HashMap<String, Arc<AtomicBool>>>);

#[tauri::command]
pub(crate) fn cancel_transfer(jobs: State<Jobs>, job: String) -> Result<()> {
    if let Some(flag) = jobs.0.lock().map_err(err)?.get(&job) {
        flag.store(true, Ordering::Relaxed)
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn pick_source(folder: bool) -> Option<String> {
    let picker = rfd::AsyncFileDialog::new();
    let item = if folder {
        picker.pick_folder().await
    } else {
        picker.pick_file().await
    };
    item.and_then(|f| f.path().to_str().map(String::from))
}

struct Progress {
    cancel: Arc<AtomicBool>,
    events: Channel<Value>,
    total: u64,
    done: u64,
    last: std::time::Instant,
}

impl Progress {
    fn check(&self) -> Result<()> {
        if self.cancel.load(Ordering::Relaxed) {
            Err("cancelled".into())
        } else {
            Ok(())
        }
    }

    async fn copy(
        &mut self,
        name: &str,
        mut from: impl tokio::io::AsyncRead + Unpin,
        mut to: impl tokio::io::AsyncWrite + Unpin,
    ) -> Result<()> {
        let mut buf = vec![0; 65536];
        loop {
            self.check()?;
            let n = from.read(&mut buf).await.map_err(err)?;
            if n == 0 {
                break;
            }
            to.write_all(&buf[..n]).await.map_err(err)?;
            self.done += n as u64;
            if self.last.elapsed() >= Duration::from_millis(120) || self.done >= self.total {
                self.events
                    .send(json!({"done":self.done,"total":self.total,"name":name}))
                    .map_err(err)?;
                self.last = std::time::Instant::now();
            }
        }
        to.flush().await.map_err(err)?;
        self.check()
    }
}

fn safe_local(s: &str) -> bool {
    let stem = s
        .split('.')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_uppercase();
    let reserved_number = (stem.starts_with("COM") || stem.starts_with("LPT"))
        && matches!(
            &stem[3..],
            "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
        );
    valid_name(s)
        && !s.contains(['\\', ':', '*', '?', '"', '<', '>', '|'])
        && !s.ends_with([' ', '.'])
        && !matches!(
            stem.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        )
        && !reserved_number
}

fn excluded(name: &str) -> bool {
    matches!(
        name,
        ".git"
            | ".ssh"
            | "node_modules"
            | ".venv"
            | "__pycache__"
            | ".npmrc"
            | ".pypirc"
            | "id_rsa"
            | "id_ed25519"
    ) || name.starts_with(".env")
        || name.ends_with(".pem")
        || name.ends_with(".key")
}

async fn upload(
    s: &SftpSession,
    local: PathBuf,
    dest: &str,
    release: bool,
    progress: &mut Progress,
) -> Result<()> {
    if s.try_exists(dest).await.map_err(err)? {
        return Err(format!("exists: {dest}"));
    }
    let mut pending = vec![(local, String::new())];
    let mut dirs = Vec::new();
    let mut files = Vec::new();
    while let Some((path, rel)) = pending.pop() {
        progress.check()?;
        let meta = fs::symlink_metadata(&path).await.map_err(err)?;
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return Err(format!("link: {rel}"));
            }
        }
        if meta.is_dir() {
            dirs.push(rel.clone());
            let mut read = fs::read_dir(path).await.map_err(err)?;
            while let Some(entry) = read.next_entry().await.map_err(err)? {
                let name = entry.file_name().into_string().map_err(|_| "path")?;
                if !valid_name(&name) {
                    return Err("path".into());
                }
                if release && excluded(&name.to_ascii_lowercase()) {
                    continue;
                }
                pending.push((entry.path(), format!("{rel}/{name}")));
            }
        } else if meta.is_file() {
            progress.total += meta.len();
            files.push((path, rel, meta.len()));
        } else {
            return Err(format!("link: {rel}"));
        }
    }
    if release && (dirs.is_empty() || files.is_empty()) {
        return Err("empty release".into());
    }
    let parent = dest.rsplit_once('/').ok_or("path")?.0;
    let staging = format!("{parent}/.brace-{}.part", crate::history::new_nonce());
    let mut created = Vec::new();
    let mut made = Vec::new();
    let result = async {
        for rel in dirs {
            progress.check()?;
            let path = format!("{staging}{rel}");
            s.create_dir(path.as_str()).await.map_err(err)?;
            made.push(path);
        }
        for (from, rel, len) in files {
            progress.check()?;
            let path = format!("{staging}{rel}");
            let input = fs::File::open(&from).await.map_err(err)?;
            // 普通上传不指定权限，交给服务器 umask（通常得到 644），和 scp/sftp 一致；
            // 以前写死 0600，上传的网站文件 Nginx 读不到。发布要保证服务账号可读，固定 644
            let mut attrs = FileAttributes::empty();
            attrs.permissions = release.then_some(0o644);
            let mut out = s
                .open_with_flags_and_attributes(
                    path.clone(),
                    OpenFlags::CREATE | OpenFlags::EXCLUDE | OpenFlags::WRITE,
                    attrs,
                )
                .await
                .map_err(err)?;
            created.push(path);
            let before = progress.done;
            progress
                .copy(&format!("{dest}{rel}"), input, &mut out)
                .await?;
            out.close().await.map_err(err)?;
            if progress.done - before != len {
                return Err("source changed".into());
            }
        }
        progress.check()?;
        s.rename(staging.as_str(), dest).await.map_err(err)
    }
    .await;
    if result.is_err() {
        // 只清理由本任务排他创建的临时条目，不遍历删除目标路径。
        for f in created {
            let _ = s.remove_file(f).await;
        }
        for d in made.into_iter().rev() {
            let _ = s.remove_dir(d).await;
        }
    }
    result
}

async fn download(
    s: &SftpSession,
    remote: &str,
    base: &Path,
    progress: &mut Progress,
) -> Result<()> {
    let name = remote.rsplit('/').next().ok_or("path")?;
    if !safe_local(name) {
        return Err("path".into());
    }
    let dest = base.join(name);
    if fs::try_exists(&dest).await.map_err(err)? {
        return Err("exists".into());
    }
    let tmp = tempfile::tempdir_in(base).map_err(err)?;
    let root = tmp.path().join(name);
    let mut pending = vec![(remote.to_string(), root.clone())];
    let mut items = Vec::new();
    while let Some((path, local)) = pending.pop() {
        progress.check()?;
        let meta = s.symlink_metadata(path.as_str()).await.map_err(err)?;
        if meta.file_type().is_dir() {
            fs::create_dir(&local).await.map_err(err)?;
            for entry in s.read_dir(path.as_str()).await.map_err(err)? {
                let name = entry.file_name();
                if !safe_local(&name) {
                    return Err(format!("path: {name}"));
                }
                pending.push((format!("{path}/{name}"), local.join(&name)));
            }
        } else if meta.file_type().is_file() {
            progress.total += meta.len();
            items.push((path, local, meta.len()));
        } else {
            return Err(format!("link: {path}"));
        }
    }
    for (path, local, len) in items {
        let file = s.open(path.as_str()).await.map_err(err)?;
        let out = fs::File::create_new(&local).await.map_err(err)?;
        let before = progress.done;
        progress.copy(&path, file, out).await?;
        if progress.done - before != len {
            return Err("source changed".into());
        }
    }
    progress.check()?;
    if root.is_file() {
        fs::hard_link(&root, &dest).await.map_err(err)?;
    } else {
        if fs::try_exists(&dest).await.map_err(err)? {
            return Err("exists".into());
        }
        fs::rename(root, dest).await.map_err(err)?;
    }
    Ok(())
}

#[derive(serde::Deserialize)]
pub(crate) struct Transfer {
    pub job: String,
    pub remote: String,
    pub local: String,
    pub direction: String,
}

#[tauri::command]
pub(crate) async fn remote_transfer(
    state: State<'_, Remotes>,
    jobs: State<'_, Jobs>,
    id: String,
    task: Transfer,
    events: Channel<Value>,
) -> Result<()> {
    let Transfer {
        job,
        remote,
        local,
        direction,
    } = task;
    let conn = state.get(&id)?;
    let s = files(&conn).await?;
    let local = PathBuf::from(local);
    if !local.is_absolute() || !valid_path(&remote) {
        return Err("path".into());
    }
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut map = jobs.0.lock().map_err(err)?;
        if map.contains_key(&job) {
            return Err("busy".into());
        }
        map.insert(job.clone(), cancel.clone());
    }
    let mut progress = Progress {
        cancel,
        events,
        total: 0,
        done: 0,
        last: std::time::Instant::now(),
    };
    let result = match direction.as_str() {
        "upload" | "release" => {
            upload(s, local, &remote, direction == "release", &mut progress).await
        }
        "download" => download(s, &remote, &local, &mut progress).await,
        _ => Err("direction".into()),
    };
    jobs.0.lock().map_err(err)?.remove(&job);
    result
}

#[cfg(test)]
pub(super) async fn roundtrip(s: &SftpSession, dir: &str) {
    let src = tempfile::tempdir().unwrap();
    let out = tempfile::tempdir().unwrap();
    let dest = format!("{dir}/bundle");
    let mut progress = Progress {
        events: Channel::new(|_| Ok(())),
        cancel: Arc::new(AtomicBool::new(false)),
        done: 0,
        total: 0,
        last: std::time::Instant::now(),
    };
    let data = vec![42u8; 156000];
    fs::create_dir(src.path().join("sub")).await.unwrap();
    fs::write(src.path().join("sub/a.bin"), &data)
        .await
        .unwrap();
    upload(s, src.path().into(), &dest, false, &mut progress)
        .await
        .unwrap();
    download(s, &dest, out.path(), &mut progress).await.unwrap();
    assert_eq!(
        fs::read(out.path().join("bundle/sub/a.bin")).await.unwrap(),
        data
    );
    assert_eq!(progress.done, progress.total);
    s.remove_file(format!("{dest}/sub/a.bin")).await.unwrap();
    s.remove_dir(format!("{dest}/sub")).await.unwrap();
    s.remove_dir(dest).await.unwrap();
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn windows_names() {
        for bad in ["..", "C:evil", r"a\b", "nul.txt", "com1.txt", "a."] {
            assert!(!safe_local(bad))
        }
        for name in ["company", "中文.txt", "log"] {
            assert!(safe_local(name))
        }
        assert!(excluded(".env.production"));
    }
}
