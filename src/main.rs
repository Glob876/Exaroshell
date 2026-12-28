use anyhow::{Context, Result, anyhow, bail, ensure};
use reqwest::{
    Method, StatusCode, Url,
    blocking::{Body, Client, Response},
    redirect::Policy,
};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha512};
use std::{
    fs::File,
    io::{self, Read},
    path::Path,
    time::Duration,
};

const EXAROTON: &str = "https://api.exaroton.com/v1";
const MODRINTH: &str = "https://api.modrinth.com/v2";
const MAX_BUFFER: u64 = 64 * 1024 * 1024;
const MAX_DOWNLOAD: u64 = 2 * 1024 * 1024 * 1024;
const MAX_REQUEST: u64 = 8 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Request {
    Api {
        token: String,
        method: String,
        path: String,
        body: Option<Value>,
        mode: Option<String>,
    },
    Modrinth {
        path: String,
    },
    Upload {
        token: String,
        path: String,
        local: String,
    },
    Download {
        token: String,
        path: String,
        local: String,
    },
    Install {
        token: String,
        server: String,
        directory: String,
        file: ModFile,
    },
}

#[derive(Deserialize)]
struct ModFile {
    url: String,
    filename: String,
    hashes: Hashes,
    size: u64,
}

#[derive(Deserialize)]
struct Hashes {
    sha512: String,
}

fn endpoint(base: &str, path: &str) -> Result<Url> {
    ensure!(
        path.starts_with('/') && !path.starts_with("//"),
        "Неверный путь API"
    );
    let url = Url::parse(&format!("{base}{path}"))?;
    ensure!(
        url.as_str().starts_with(&format!("{base}/")),
        "Неверный путь API"
    );
    Ok(url)
}

fn bytes(response: Response, limit: u64) -> Result<Vec<u8>> {
    let mut data = Vec::new();
    response.take(limit + 1).read_to_end(&mut data)?;
    ensure!(data.len() as u64 <= limit, "Ответ превышает лимит размера");
    Ok(data)
}

fn check(response: Response) -> Result<Response> {
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    let detail = bytes(response, 65536)
        .ok()
        .and_then(|data| serde_json::from_slice::<Value>(&data).ok())
        .and_then(|value| {
            value["error"]
                .as_str()
                .or(value["description"].as_str())
                .map(str::to_owned)
        });
    bail!(
        "HTTP {}{}",
        status.as_u16(),
        detail.map_or(String::new(), |s| format!(": {s}"))
    )
}

fn exa_json(response: Response) -> Result<Value> {
    let response = check(response)?;
    if response.status() == StatusCode::NO_CONTENT {
        return Ok(Value::Null);
    }
    let value: Value = serde_json::from_slice(&bytes(response, MAX_BUFFER)?)
        .context("exaroton вернул некорректный JSON")?;
    ensure!(
        value["success"] == true,
        "{}",
        value["error"].as_str().unwrap_or("Ошибка API exaroton")
    );
    Ok(value["data"].clone())
}

fn transfer_path(path: &str) -> Result<Url> {
    ensure!(
        path.starts_with("/servers/") && path.contains("/files/data/"),
        "Ожидался путь к файлу сервера"
    );
    endpoint(EXAROTON, path)
}

fn install(
    client: &Client,
    token: &str,
    server: &str,
    directory: &str,
    file: ModFile,
) -> Result<Value> {
    ensure!(
        !server.is_empty() && server.bytes().all(|c| c.is_ascii_alphanumeric()),
        "Неверный ID сервера"
    );
    ensure!(matches!(directory, "mods" | "plugins"), "Неверный каталог");
    ensure!(
        file.filename.to_ascii_lowercase().ends_with(".jar")
            && !file.filename.contains(['/', '\\'])
            && !file.filename.chars().any(char::is_control),
        "Неверное имя JAR"
    );
    let cdn_url = Url::parse(&file.url)?;
    ensure!(
        cdn_url.scheme() == "https"
            && cdn_url.host_str() == Some("cdn.modrinth.com")
            && cdn_url.port().is_none()
            && cdn_url.username().is_empty()
            && cdn_url.password().is_none(),
        "Ожидалась ссылка на CDN Modrinth"
    );
    ensure!(
        file.size > 0 && file.size <= MAX_BUFFER,
        "JAR превышает лимит 64 МиБ"
    );
    let folder_url = format!("{EXAROTON}/servers/{server}/files/info/{directory}/");
    let folder = exa_json(client.get(folder_url).bearer_auth(token).send()?)?;
    let children = folder["children"]
        .as_array()
        .context("Не удалось прочитать каталог сервера")?;
    let mut url = Url::parse(&format!(
        "{EXAROTON}/servers/{server}/files/data/{directory}/"
    ))?;
    url.path_segments_mut()
        .map_err(|_| anyhow!("Неверный путь API"))?
        .pop_if_empty()
        .push(&file.filename)
        .push("");
    if let Some(entry) = children.iter().find(|entry| entry["name"] == file.filename) {
        ensure!(
            entry["isDirectory"] != true && entry["size"].as_u64() == Some(file.size),
            "На сервере уже есть другой файл с именем {}",
            file.filename
        );
        let response = client.get(url.clone()).bearer_auth(token).send()?;
        let data = bytes(check(response)?, file.size)?;
        ensure!(
            format!("{:x}", Sha512::digest(&data)).eq_ignore_ascii_case(&file.hashes.sha512),
            "На сервере уже есть другой файл с именем {}",
            file.filename
        );
        return Ok(json!({"unchanged": true}));
    }
    let data = bytes(check(client.get(cdn_url).send()?)?, file.size)?;
    ensure!(
        data.len() as u64 == file.size,
        "Размер JAR отличается от указанного в Modrinth"
    );
    ensure!(
        format!("{:x}", Sha512::digest(&data)).eq_ignore_ascii_case(&file.hashes.sha512),
        "SHA-512 JAR не совпал"
    );
    exa_json(
        client
            .put(url)
            .bearer_auth(token)
            .header("Content-Type", "application/octet-stream")
            .body(data)
            .send()?,
    )
}

fn execute(request: Request) -> Result<Value> {
    let client = Client::builder()
        .connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(180))
        .redirect(Policy::none())
        .user_agent("Exaroshell/0.1.0 (desktop Minecraft server manager)")
        .build()?;
    match request {
        Request::Api {
            token,
            method,
            path,
            body,
            mode,
        } => {
            let mut req = client
                .request(
                    Method::from_bytes(method.as_bytes())?,
                    endpoint(EXAROTON, &path)?,
                )
                .bearer_auth(token);
            if mode.as_deref() == Some("directory") {
                req = req.header("Content-Type", "inode/directory").body("");
            } else if mode.as_deref() == Some("text_write") {
                req = req.header("Content-Type", "application/octet-stream").body(
                    body.as_ref()
                        .and_then(Value::as_str)
                        .context("Ожидался текст")?
                        .to_owned(),
                );
            } else if let Some(body) = body {
                req = req.json(&body);
            }
            let response = req.send()?;
            if mode.as_deref() == Some("text_read") {
                return Ok(json!(
                    String::from_utf8(bytes(check(response)?, 2 * 1024 * 1024)?)
                        .context("Файл не в кодировке UTF-8")?
                ));
            }
            exa_json(response)
        }
        Request::Modrinth { path } => {
            let data = bytes(
                check(client.get(endpoint(MODRINTH, &path)?).send()?)?,
                MAX_BUFFER,
            )?;
            Ok(serde_json::from_slice(&data)?)
        }
        Request::Upload { token, path, local } => {
            let file = File::open(local)?;
            let metadata = file.metadata()?;
            ensure!(metadata.is_file(), "Ожидался обычный файл");
            ensure!(
                metadata.len() <= MAX_DOWNLOAD,
                "Файл превышает лимит размера"
            );
            exa_json(
                client
                    .put(transfer_path(&path)?)
                    .bearer_auth(token)
                    .header("Content-Type", "application/octet-stream")
                    .body(Body::from(file))
                    .send()?,
            )
        }
        Request::Download { token, path, local } => {
            let mut response = check(
                client
                    .get(transfer_path(&path)?)
                    .bearer_auth(token)
                    .send()?,
            )?;
            let target = Path::new(&local);
            let temporary = target.with_extension(format!("part-{}", std::process::id()));
            let result = (|| -> Result<()> {
                let mut output = File::options()
                    .write(true)
                    .create_new(true)
                    .open(&temporary)?;
                let copied = io::copy(&mut (&mut response).take(MAX_DOWNLOAD + 1), &mut output)?;
                ensure!(copied <= MAX_DOWNLOAD, "Файл превышает лимит размера");
                drop(output);
                std::fs::rename(&temporary, target)?;
                Ok(())
            })();
            if result.is_err() {
                let _ = std::fs::remove_file(temporary);
            }
            result?;
            Ok(Value::Null)
        }
        Request::Install {
            token,
            server,
            directory,
            file,
        } => install(&client, &token, &server, &directory, file),
    }
}

fn main() {
    let result = (|| -> Result<Value> {
        let mut input = Vec::new();
        io::stdin()
            .lock()
            .take(MAX_REQUEST + 1)
            .read_to_end(&mut input)
            .context("Некорректный запрос")?;
        ensure!(
            input.len() as u64 <= MAX_REQUEST,
            "Запрос превышает лимит размера"
        );
        let request = serde_json::from_slice(&input).context("Некорректный запрос")?;
        execute(request)
    })();
    let response = match result {
        Ok(data) => json!({"ok": true, "data": data}),
        Err(error) => json!({"ok": false, "error": format!("{error:#}")}),
    };
    println!("{response}");
}
