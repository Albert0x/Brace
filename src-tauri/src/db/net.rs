//! 到数据库的字节流：直连，或者经一条已经登录好的 SSH 连接转发。
use super::Result;
use crate::remote::Connection;
use std::{
    pin::Pin,
    sync::Arc,
    task::{Context, Poll},
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncWrite, ReadBuf},
    net::{TcpListener, TcpStream},
    time::timeout,
};

trait Io: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Io for T {}

/// 包一层具名类型：直接用 Box<dyn Io>，编译器在 async 里证明不了它是 'static
pub(crate) struct Wire(Box<dyn Io>);
impl AsyncRead for Wire {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.0).poll_read(cx, buf)
    }
}
impl AsyncWrite for Wire {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        Pin::new(&mut self.0).poll_write(cx, buf)
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.0).poll_flush(cx)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.0).poll_shutdown(cx)
    }
}

#[derive(Clone)]
pub(crate) struct Dialer {
    pub host: String,
    pub port: u16,
    pub ssh: Option<Arc<Connection>>,
}

const WAIT: Duration = Duration::from_secs(15);

impl Dialer {
    pub(crate) async fn stream(&self) -> Result<Wire> {
        timeout(WAIT, async {
            Ok(match &self.ssh {
                Some(ssh) => Wire(Box::new(ssh.tunnel(&self.host, self.port).await?)),
                None => {
                    let s = TcpStream::connect((self.host.clone(), self.port))
                        .await
                        .map_err(|e| format!("network: {e}"))?;
                    s.set_nodelay(true).map_err(super::err)?;
                    Wire(Box::new(s))
                }
            })
        })
        .await
        .map_err(|_| "timeout")?
    }

    /// 走隧道时返回一个本机临时端口。只接受第一个连接，接到或超时后监听就关闭，
    /// 不会留下一个本机其他程序随时能用的入口
    pub(crate) async fn forward(&self) -> Result<Option<u16>> {
        if self.ssh.is_none() {
            return Ok(None);
        }
        let mut remote = self.stream().await?;
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(super::err)?;
        let port = listener.local_addr().map_err(super::err)?.port();
        tauri::async_runtime::spawn(async move {
            let Ok(Ok((mut local, _))) = timeout(WAIT, listener.accept()).await else {
                return;
            };
            drop(listener);
            // 任一端断开就结束，驱动那边会收到连接关闭
            if let Err(e) = tokio::io::copy_bidirectional(&mut local, &mut remote).await {
                eprintln!("db tunnel: {e}");
            }
        });
        Ok(Some(port))
    }
}
