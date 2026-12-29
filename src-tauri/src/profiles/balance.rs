//! 余额查询只接受当前配置组的 ID，地址和密钥都由后端确定。
use super::{read_store, unseal, StoredProfile, StoredStore, StoredVar};
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tauri::AppHandle;

const ENDPOINT: &str = "https://api.deepseek.com/user/balance";

// 只配对同一套变量，不借用另一个服务商的 token。重复配置时拒绝猜测。
pub(super) fn credential(profile: &StoredProfile) -> Option<&StoredVar> {
    let unique = |key: &str| {
        let mut vars = profile.vars.iter().filter(|v| v.key.trim() == key);
        let first = vars.next()?;
        vars.next().is_none().then_some(first)
    };
    for (base, key) in [
        ("OPENAI_BASE_URL", "OPENAI_API_KEY"),
        ("ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN"),
        ("ANTHROPIC_BASE_URL", "ANTHROPIC_API_KEY"),
    ] {
        let Some(url) = unique(base).and_then(|v| reqwest::Url::parse(&v.value).ok()) else {
            continue;
        };
        if url.scheme() == "https"
            && url.host_str() == Some("api.deepseek.com")
            && url.port().is_none()
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none()
        {
            if let Some(v) = unique(key).filter(|v| v.secret && !v.value.is_empty()) {
                return Some(v);
            }
        }
    }
    None
}

#[derive(Deserialize, Serialize)]
pub(crate) struct Balance {
    is_available: bool,
    balance_infos: Vec<Amount>,
}

#[derive(Deserialize, Serialize)]
struct Amount {
    currency: String,
    total_balance: String,
}

fn parse(bytes: &[u8]) -> Result<Balance, &'static str> {
    let result: Balance = serde_json::from_slice(bytes).map_err(|_| "invalid")?;
    let mut seen = std::collections::HashSet::new();
    for item in &result.balance_infos {
        let value = item
            .total_balance
            .strip_prefix('-')
            .unwrap_or(&item.total_balance);
        let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
        let valid = match value.split_once('.') {
            Some((whole, decimal)) => digits(whole) && digits(decimal),
            None => digits(value),
        };
        if !valid
            || value.len() > 32
            || !matches!(item.currency.as_str(), "CNY" | "USD")
            || !seen.insert(&item.currency)
        {
            return Err("invalid");
        }
    }
    if seen.is_empty() {
        return Err("invalid");
    }
    Ok(result)
}

fn token(store: &StoredStore, id: &str) -> Result<String, &'static str> {
    if id.is_empty() || store.active_id != id {
        return Err("changed");
    }
    let var = store
        .profiles
        .iter()
        .find(|p| p.id == id)
        .and_then(credential)
        .ok_or("changed")?;
    unseal(&var.value)
        .filter(|s| !s.trim().is_empty())
        .ok_or("auth")
}

fn status(code: u16) -> Result<(), &'static str> {
    match code {
        200 => Ok(()),
        401 | 403 => Err("auth"),
        429 => Err("rate"),
        500..=599 => Err("network"),
        _ => Err("invalid"),
    }
}

async fn request(client: &reqwest::Client, key: &str) -> Result<Balance, &'static str> {
    let mut response = client
        .get(ENDPOINT)
        .bearer_auth(key)
        .send()
        .await
        .map_err(|e| if e.is_builder() { "auth" } else { "network" })?;
    status(response.status().as_u16())?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "network")? {
        if bytes.len() + chunk.len() > 16384 {
            return Err("invalid");
        }
        bytes.extend_from_slice(&chunk);
    }
    parse(&bytes)
}

fn client() -> Result<reqwest::Client, &'static str> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "network")
}

#[tauri::command]
pub(crate) async fn profile_balance(
    app: AppHandle,
    profile_id: String,
) -> Result<Balance, &'static str> {
    let client = client()?;
    let key = token(&read_store(&app), &profile_id)?;
    let mut result = request(&client, &key).await;
    if matches!(result, Err("network")) {
        tokio::time::sleep(Duration::from_millis(500)).await;
        if token(&read_store(&app), &profile_id)? != key {
            return Err("changed");
        }
        result = request(&client, &key).await;
    }
    if token(&read_store(&app), &profile_id)? != key {
        return Err("changed");
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[ignore = "需要本机回环网络，模拟代理接收 CONNECT 后无响应"]
    async fn stalled_proxy_times_out() {
        use tokio::io::AsyncReadExt;
        use tokio::time::{timeout, Instant};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let _ = rustls::crypto::ring::default_provider().install_default();
        let limit = Duration::from_secs(1);
        let client = reqwest::Client::builder()
            .proxy(reqwest::Proxy::all(format!("http://{address}")).unwrap())
            .timeout(limit)
            .build()
            .unwrap();
        let accept = async {
            let (mut socket, peer) = listener.accept().await.unwrap();
            assert!(peer.ip().is_loopback());
            let mut prefix = [0; 8];
            socket.read_exact(&mut prefix).await.unwrap();
            assert_eq!(&prefix, b"CONNECT ");
            socket
        };
        let start = Instant::now();
        // 保持连接打开，避免把代理主动断开误判为超时。
        let (result, _socket) = timeout(Duration::from_secs(5), async {
            tokio::join!(request(&client, "fixture"), accept)
        })
        .await
        .expect("请求未在超时后退出");
        assert!(matches!(result, Err("network")));
        assert!(start.elapsed() >= limit);
    }

    #[tokio::test]
    #[ignore = "需要明确指定已授权的 Brace 配置文件，只读查询当前 DeepSeek 余额"]
    async fn deepseek_contract() {
        let path = std::env::var("BRACE_TEST_DEEPSEEK_PROFILES").unwrap();
        let store: StoredStore = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        let key = token(&store, &store.active_id).unwrap();
        let result = request(&client().unwrap(), &key).await.unwrap();
        assert!(!result.balance_infos.is_empty());
    }

    #[test]
    fn only_matching_credentials_on_official_https_host() {
        let mut p = StoredProfile {
            vars: vec![
                StoredVar {
                    key: "OPENAI_BASE_URL".into(),
                    value: "https://api.deepseek.com/v1".into(),
                    secret: false,
                },
                StoredVar {
                    key: "OPENAI_API_KEY".into(),
                    value: "fixture".into(),
                    secret: true,
                },
            ],
            ..Default::default()
        };
        assert!(credential(&p).is_some());
        for bad in [
            "https://api.deepseek.com.example.org",
            "https://api.deepseek.com:123",
            "http://api.deepseek.com",
            "https://user@api.deepseek.com",
            "https://api.deepseek.com/?a=1",
        ] {
            p.vars[0].value = bad.into();
            assert!(credential(&p).is_none());
        }
        p.vars[0].key = "ANTHROPIC_BASE_URL".into();
        p.vars[0].value = "https://api.deepseek.com/anthropic".into();
        assert!(credential(&p).is_none());
        p.vars[1].key = "ANTHROPIC_AUTH_TOKEN".into();
        assert!(credential(&p).is_some());
        p.vars.push(p.vars[1].clone());
        assert!(credential(&p).is_none());
    }

    #[test]
    fn preserves_zero_and_currency_precision() {
        let b = parse(br#"{"is_available":false,"balance_infos":[{"currency":"CNY","total_balance":"0.00","granted_balance":"1"},{"currency":"USD","total_balance":"0.0010"}]}"#).unwrap();
        assert!(!b.is_available);
        assert_eq!(b.balance_infos[1].total_balance, "0.0010");
        assert!(!serde_json::to_string(&b).unwrap().contains("granted"));
        for value in ["NaN", "1e3", "", ".", "1.2.3"] {
            let fixture = serde_json::json!({"is_available":true,"balance_infos":[{"currency":"CNY","total_balance":value}]});
            assert!(parse(fixture.to_string().as_bytes()).is_err());
        }
        assert!(parse(br#"{"is_available":true,"balance_infos":[]}"#).is_err());
        assert!(parse(b"not json").is_err());
    }

    #[test]
    fn failures_are_distinct() {
        assert_eq!(token(&StoredStore::default(), "old"), Err("changed"));
        assert_eq!(status(401), Err("auth"));
        assert_eq!(status(302), Err("invalid"));
        assert_eq!(status(429), Err("rate"));
        assert_eq!(status(503), Err("network"));
    }
}
