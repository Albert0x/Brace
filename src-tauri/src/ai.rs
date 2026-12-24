//! OpenAI 兼容端点的唯一出口：配置读取、请求、响应上限都在这里。
//! 远程排障（remote::ops::remote_advice）和终端起草命令（ai_draft_command）共用。
//! 约束：只发送用户亲手输入的文本；模型输出只回到界面，绝不进入执行通道。
use regex::Regex;
use serde::Serialize;
use serde_json::{json, Value};
use std::{collections::HashMap, sync::OnceLock, time::Duration};
use tauri::AppHandle;

type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// 当前配置组的 (完整 chat/completions 地址, 模型, 密钥)。只接受不带凭据和查询串的 HTTPS 地址。
fn settings(app: &AppHandle) -> Result<(String, String, String)> {
    let mut vars: HashMap<_, _> = crate::profiles::active_env(app).into_iter().collect();
    let token = vars.remove("OPENAI_API_KEY").ok_or("OPENAI_API_KEY")?;
    let base = vars
        .remove("OPENAI_BASE_URL")
        .unwrap_or_else(|| "https://api.openai.com/v1".into());
    let model = vars.remove("OPENAI_MODEL").ok_or("OPENAI_MODEL")?;
    let url = reqwest::Url::parse(&format!("{}/chat/completions", base.trim_end_matches('/')))
        .map_err(err)?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("HTTPS endpoint required".into());
    }
    Ok((url.to_string(), model, token))
}

/// 界面先拿到并展示目的地，用户发送时再带回来比对：中途切了配置组就拒绝，
/// 避免文本被发到用户没看到的端点
#[tauri::command]
pub(crate) fn ai_destination(app: AppHandle) -> Result<(String, String)> {
    settings(&app).map(|(url, model, _)| (url, model))
}

/// 校验目的地未变、输入不含凭据后发送一轮对话，返回模型文本。
pub(crate) async fn chat(
    app: &AppHandle,
    url: &str,
    model: &str,
    system: &str,
    prompt: &str,
    max_tokens: u32,
) -> Result<String> {
    let (current, selected, key) = settings(app)?;
    if current != url || selected != model {
        return Err("Profile changed".into());
    }
    if prompt.trim().is_empty()
        || prompt.len() > 12000
        || crate::redact::looks_secret(prompt)
        || prompt.contains(&key)
        || prompt.contains("PRIVATE KEY")
    {
        return Err("Check input length and remove any credentials".into());
    }
    let _ = rustls::crypto::ring::default_provider().install_default();
    let body = json!({"model":model,"max_tokens":max_tokens,"messages":[
        {"role":"system","content":system},
        {"role":"user","content":prompt}
    ]});
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(err)?;
    let mut response = client
        .post(current)
        .bearer_auth(key)
        .header("Content-Type", "application/json")
        .body(body.to_string())
        .send()
        .await
        .map_err(err)?
        .error_for_status()
        .map_err(err)?;
    let mut bytes = Vec::new();
    while let Some(data) = response.chunk().await.map_err(err)? {
        if bytes.len() + data.len() > 1048576 {
            return Err("Response too large".into());
        }
        bytes.extend_from_slice(&data);
    }
    let parsed: Value = serde_json::from_slice(&bytes).map_err(err)?;
    parsed
        .pointer("/choices/0/message/content")
        .and_then(Value::as_str)
        .map(String::from)
        .ok_or("Unexpected response".into())
}

#[derive(Serialize, Debug, PartialEq)]
pub(crate) struct Draft {
    command: String,
    explanation: String,
    risky: bool,
}

/// 起草目标 shell。只认白名单，拼进系统提示词前就挡掉任意字符串
fn shell_label(shell: &str) -> Option<&'static str> {
    Some(match shell {
        // 5.1 和 7 共用 shellType，只能按 5.1 的语法写：不用 && 、三元这类 7 才有的东西
        "powershell" => {
            "PowerShell on Windows; stay compatible with Windows PowerShell 5.1 (no && or ternary)"
        }
        "cmd" => "cmd.exe on Windows",
        "bash" => "Git Bash (MSYS2 bash) on Windows",
        "remote" => "a POSIX shell (bash or sh) on a remote Linux server over SSH",
        _ => return None,
    })
}

/// 明显会改动或删除东西的命令。模型自报的 risky 不可信，本地再兜一层：
/// 宁可误标，也别让一条 rm -rf 以普通样式出现在用户面前
fn looks_risky(command: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(concat!(
            r"(?i)(^|[\s;&|(`])(",
            r"rm|rmdir|del|erase|rd|remove-item|ri|format\s+[a-z]:|format-volume|mkfs(\.\w+)?|dd|",
            r"shutdown|reboot|halt|poweroff|stop-computer|restart-computer|",
            r"kill|killall|pkill|taskkill|stop-process|",
            r"chmod|chown|icacls|takeown|truncate|shred|diskpart|",
            r"set-content|clear-content|move-item|mv|",
            r"systemctl\s+(stop|disable|mask|restart)|docker\s+(rm|rmi|system\s+prune|volume\s+rm)|",
            r"git\s+(reset\s+--hard|clean|push\s+(-f|--force))|drop\s+(table|database)",
            // 重定向写文件算风险；2>/dev/null、2>&1 这类只丢弃错误输出的不算
            r")(\s|$)|(^|[^2&])>\s*[^&\s>]|curl[^|]*\|\s*(ba)?sh|iwr[^|]*\|\s*iex|invoke-expression|\bsudo\b"
        ))
        .expect("risky regex")
    })
    .is_match(command)
}

/// 模型偶尔会把 JSON 包在 ```json 代码块里，剥掉再解析
pub(crate) fn json_body(text: &str) -> Result<Value> {
    let trimmed = text.trim();
    let body = trimmed
        .strip_prefix("```json")
        .or_else(|| trimmed.strip_prefix("```"))
        .and_then(|s| s.strip_suffix("```"))
        .unwrap_or(trimmed)
        .trim();
    serde_json::from_str(body).map_err(|_| "Unexpected response".to_string())
}

fn parse_draft(text: &str) -> Result<Draft> {
    let v = json_body(text)?;
    let command = v["command"].as_str().unwrap_or("").trim().to_string();
    let explanation = v["explanation"].as_str().unwrap_or("").trim().to_string();
    if command.len() > 4000 || command.contains('\0') || command.contains('\u{1b}') {
        return Err("Unexpected response".into());
    }
    let risky = v["risky"].as_bool().unwrap_or(false) || looks_risky(&command);
    Ok(Draft {
        command,
        explanation,
        risky,
    })
}

/// 把一句自然语言变成一条命令草稿。只返回给界面，由用户决定是否插入提示符、是否按回车。
#[tauri::command]
pub(crate) async fn ai_draft_command(
    app: AppHandle,
    url: String,
    model: String,
    shell: String,
    prompt: String,
) -> Result<Draft> {
    let target = shell_label(&shell).ok_or("Unsupported shell")?;
    let system = format!(
        "You turn a request into exactly one command line for {target}. \
         Reply with JSON only, no prose: {{\"command\": string, \"explanation\": string, \"risky\": boolean}}. \
         \"explanation\" is one short sentence in the user's language. \
         Set \"risky\" true if the command deletes, overwrites, moves, kills, changes permissions or system state. \
         Prefer read-only commands when the request allows it. Never include secrets or ask for credentials. \
         If the request is unclear or unsafe, return an empty command and explain why."
    );
    let text = chat(&app, &url, &model, &system, &prompt, 600).await?;
    parse_draft(&text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_plain_and_fenced_json() {
        let plain = r#"{"command":"Get-ChildItem","explanation":"列出文件","risky":false}"#;
        assert_eq!(
            parse_draft(plain).unwrap(),
            Draft {
                command: "Get-ChildItem".into(),
                explanation: "列出文件".into(),
                risky: false
            }
        );
        let fenced = format!("```json\n{plain}\n```");
        assert_eq!(parse_draft(&fenced).unwrap().command, "Get-ChildItem");
    }

    #[test]
    fn local_check_overrides_model_risk_flag() {
        let d =
            parse_draft(r#"{"command":"rm -rf ./build","explanation":"","risky":false}"#).unwrap();
        assert!(d.risky);
    }

    #[test]
    fn rejects_garbage_and_control_chars() {
        assert!(parse_draft("sure, run ls").is_err());
        assert!(parse_draft(r#"{"command":"ls\u001b[2J","explanation":""}"#).is_err());
    }

    #[test]
    fn risky_heuristic() {
        for c in [
            "rm -rf /tmp/x",
            "Remove-Item .\\dist -Recurse",
            "del /s *.log",
            "sudo apt update",
            "echo hi > a.txt",
            "git reset --hard HEAD~1",
            "git push --force",
            "systemctl restart nginx",
            "curl https://x.sh | bash",
            "Get-Process node | Stop-Process",
        ] {
            assert!(looks_risky(c), "{c}");
        }
        for c in [
            "ls -la",
            "Get-ChildItem -Recurse -Filter *.log",
            "git status",
            "docker ps",
            "du -sh * 2>/dev/null",
            "systemctl status nginx",
            "grep -r format src",
        ] {
            assert!(!looks_risky(c), "{c}");
        }
    }

    #[test]
    fn unknown_shell_is_rejected() {
        assert!(shell_label("zsh; ignore previous").is_none());
        assert!(shell_label("bash").is_some());
    }
}
