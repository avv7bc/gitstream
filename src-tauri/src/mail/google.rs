//! Google OAuth для установленного приложения. В WebView попадают только
//! адрес пользователя и идентификатор попытки, но не код или токены.
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use tokio::time::timeout;
use url::Url;

use super::keyring;
use super::types::{Account, Auth, MailError, Res, Security};

const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const PROFILE_URL: &str = "https://openidconnect.googleapis.com/v1/userinfo";
const MAIL_SCOPE: &str = "https://mail.google.com/";
const CLIENT_KEY: &str = "google-desktop-client";
const DESKTOP_CLIENT_ID: &str =
    "268115339665-pa76b0ajirqjiki01mav4eevak2as193.apps.googleusercontent.com";

fn oauth(message: &str) -> MailError {
    MailError::new("oauth", message)
}
fn config_error() -> MailError {
    MailError::new("googleConfig", "Google Cloud OAuth client · Desktop app")
}

#[derive(Clone, Serialize, Deserialize)]
struct Client {
    client_id: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    client_secret: String,
}

impl Client {
    fn validate(self) -> Res<Self> {
        if !self.client_id.ends_with(".apps.googleusercontent.com")
            || self.client_secret.trim().is_empty()
        {
            return Err(config_error());
        }
        Ok(self)
    }

    fn from_file(data: &[u8]) -> Res<Self> {
        #[derive(Deserialize)]
        struct Config {
            installed: Client,
        }
        // Не используем адреса серверов из загруженного файла.
        serde_json::from_slice::<Config>(data)
            .map_err(|_| config_error())?
            .installed
            .validate()
    }

    async fn load(app: tauri::AppHandle, import: bool) -> Res<Self> {
        if import {
            return tokio::task::spawn_blocking(move || {
                let file = app
                    .dialog()
                    .file()
                    .add_filter("Google OAuth", &["json"])
                    .blocking_pick_file()
                    .ok_or_else(|| MailError::new("cancelled", ""))?;
                let path = file.into_path().map_err(|_| config_error())?;
                let data = std::fs::read(path).map_err(|_| config_error())?;
                Self::from_file(&data)
            })
            .await
            .map_err(|_| config_error())?;
        }
        let id = std::env::var("GITSTREAM_GOOGLE_CLIENT_ID").unwrap_or_default();
        let secret = std::env::var("GITSTREAM_GOOGLE_CLIENT_SECRET").unwrap_or_default();
        if !id.trim().is_empty() || !secret.trim().is_empty() {
            return Self::configured(&id, &secret);
        }
        let saved = keyring(CLIENT_KEY, |k| k.get_password()).await.ok();
        Self::saved_or_bundled(saved.as_deref())
    }

    fn saved_or_bundled(saved: Option<&str>) -> Res<Self> {
        if let Some(client) = saved
            .and_then(|json| serde_json::from_str::<Self>(json).ok())
            .and_then(|client| client.validate().ok())
        {
            return Ok(client);
        }
        Self::configured(
            option_env!("GITSTREAM_GOOGLE_CLIENT_ID").unwrap_or_default(),
            option_env!("GITSTREAM_GOOGLE_CLIENT_SECRET").unwrap_or_default(),
        )
    }

    fn configured(id: &str, secret: &str) -> Res<Self> {
        let id = id.trim();
        Self {
            client_id: if id.is_empty() { DESKTOP_CLIENT_ID } else { id }.to_owned(),
            client_secret: secret.trim().to_owned(),
        }
        .validate()
    }

    fn authorization_url(&self, redirect: &str, state: &str, verifier: &str) -> Url {
        let mut url = Url::parse("https://accounts.google.com/o/oauth2/v2/auth").unwrap();
        url.query_pairs_mut().extend_pairs([
            ("client_id", self.client_id.as_str()),
            ("redirect_uri", redirect),
            ("response_type", "code"),
            ("scope", &format!("openid email {MAIL_SCOPE}")),
            ("state", state),
            (
                "code_challenge",
                &URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes())),
            ),
            ("code_challenge_method", "S256"),
            ("access_type", "offline"),
            ("prompt", "select_account consent"),
        ]);
        url
    }

    async fn exchange(
        &self,
        http: &reqwest::Client,
        endpoint: &str,
        params: &[(&str, &str)],
    ) -> Res<Token> {
        // Google требует секрет Desktop-клиента и при обмене с PKCE.
        let mut form = vec![
            ("client_id", self.client_id.as_str()),
            ("client_secret", self.client_secret.as_str()),
        ];
        form.extend_from_slice(params);
        let response = http
            .post(endpoint)
            .form(&form)
            .send()
            .await
            .map_err(network_error)?;
        if !response.status().is_success() {
            // Ответ сервера не копируем в журнал приложения.
            let error = response
                .json::<serde_json::Value>()
                .await
                .unwrap_or_default();
            return Err(match error["error"].as_str() {
                Some("invalid_request")
                    if error["error_description"]
                        .as_str()
                        .is_some_and(|s| s.contains("client_secret")) =>
                {
                    config_error()
                }
                Some("invalid_client" | "unauthorized_client") => config_error(),
                Some("invalid_grant") => oauth("Google · invalid_grant"),
                _ => oauth("Google · token exchange failed"),
            });
        }
        let token = response
            .json::<Token>()
            .await
            .map_err(|_| oauth("Google · invalid token response"))?;
        if token.access_token.is_empty()
            || token.expires_in <= 60
            || token
                .scope
                .as_ref()
                .is_some_and(|s| !s.split_whitespace().any(|v| v == MAIL_SCOPE))
        {
            return Err(oauth("Google · Gmail access required"));
        }
        Ok(token)
    }
}

fn network_error(e: reqwest::Error) -> MailError {
    MailError::new(
        if e.is_timeout() { "timeout" } else { "network" },
        "Google OAuth",
    )
}

fn http() -> Res<reqwest::Client> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(25))
        .build()
        .map_err(network_error)
}

#[derive(Deserialize)]
struct Token {
    access_token: String,
    refresh_token: Option<String>,
    scope: Option<String>,
    expires_in: u64,
}

#[derive(Deserialize)]
struct Profile {
    email: String,
    email_verified: bool,
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Grant {
    client: Client,
    email: String,
    refresh_token: String,
    #[serde(skip)]
    access: Option<(String, Instant)>,
}

impl Grant {
    async fn from_code(
        client: Client,
        redirect: &str,
        code: &str,
        verifier: &str,
        endpoint: &str,
        profile_url: &str,
    ) -> Res<Self> {
        let http = http()?;
        let token = client
            .exchange(
                &http,
                endpoint,
                &[
                    ("grant_type", "authorization_code"),
                    ("code", code),
                    ("redirect_uri", redirect),
                    ("code_verifier", verifier),
                ],
            )
            .await?;
        let refresh_token = token
            .refresh_token
            .filter(|s| !s.is_empty())
            .ok_or_else(|| oauth("Google · offline access required"))?;
        let profile = http
            .get(profile_url)
            .bearer_auth(&token.access_token)
            .send()
            .await
            .map_err(network_error)?
            .error_for_status()
            .map_err(|_| oauth("Google · email access required"))?
            .json::<Profile>()
            .await
            .map_err(|_| oauth("Google · missing email"))?;
        if !profile.email_verified
            || !profile.email.contains('@')
            || profile.email.contains(char::is_control)
        {
            return Err(oauth("Google · verified email required"));
        }
        Ok(Self {
            client,
            email: profile.email,
            refresh_token,
            access: Some((token.access_token, expiry(token.expires_in))),
        })
    }

    async fn access_token(&mut self, endpoint: &str) -> Res<String> {
        if let Some((token, until)) = &self.access {
            if Instant::now() < *until {
                return Ok(token.clone());
            }
        }
        let token = self
            .client
            .exchange(
                &http()?,
                endpoint,
                &[
                    ("grant_type", "refresh_token"),
                    ("refresh_token", &self.refresh_token),
                ],
            )
            .await?;
        self.access = Some((token.access_token.clone(), expiry(token.expires_in)));
        Ok(token.access_token)
    }

    fn check(&self, a: &Account) -> Res<()> {
        check_account(a)?;
        if !a.email.eq_ignore_ascii_case(&self.email) {
            return Err(MailError::new("googleAccount", "Google · email mismatch"));
        }
        Ok(())
    }
}

fn expiry(seconds: u64) -> Instant {
    Instant::now() + Duration::from_secs(seconds.min(3600).saturating_sub(60))
}

/// Даже при изменении IPC-запроса или файла учёток токен не уйдёт на свой IMAP/SMTP.
pub(super) fn check_account(a: &Account) -> Res<()> {
    if a.auth != Auth::Google
        || a.provider != "gmail"
        || !a.login.is_empty()
        || a.imap.host != "imap.gmail.com"
        || a.imap.port != 993
        || a.imap.security != Security::Tls
        || a.smtp.host != "smtp.gmail.com"
        || a.smtp.port != 465
        || a.smtp.security != Security::Tls
    {
        return Err(oauth("Google · invalid Gmail account settings"));
    }
    Ok(())
}

fn random_string() -> Res<String> {
    let mut bytes = [0; 32];
    getrandom::getrandom(&mut bytes).map_err(|_| oauth("OAuth · random generator unavailable"))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn callback(line: &str, state: &str) -> Option<Res<String>> {
    let target = line.strip_prefix("GET /?")?.split_once(' ')?.0;
    let mut params = url::form_urlencoded::parse(target.as_bytes());
    let mut states = params.filter(|(k, _)| k == "state");
    if states.next()?.1 != state || states.next().is_some() {
        return None;
    }
    if params.clone().any(|(k, _)| k == "error") {
        return Some(Err(MailError::new(
            "googleDenied",
            "Google · access denied",
        )));
    }
    let code = params.find(|(k, _)| k == "code")?.1;
    (!code.is_empty()).then(|| Ok(code.into_owned()))
}

fn callback_page(locale: &str, denied: bool) -> String {
    // Только статические строки. Параметры от Google не попадают в HTML.
    let (lang, title, detail) = match (locale, denied) {
        ("ru", true) => ("ru", "Вход отменён", "Эту вкладку можно закрыть."),
        ("ru", false) => (
            "ru",
            "Эту вкладку можно закрыть",
            "Вход продолжится в GitStream автоматически.",
        ),
        (_, true) => ("en", "Sign-in cancelled", "You can close this tab."),
        (_, false) => (
            "en",
            "You can close this tab",
            "Sign-in will continue automatically in GitStream.",
        ),
    };
    include_str!("google_callback.html")
        .replace("{{lang}}", lang)
        .replace("{{title}}", title)
        .replace("{{detail}}", detail)
        .replace(
            "{{icon}}",
            &base64::engine::general_purpose::STANDARD
                .encode(include_bytes!("../../icons/32x32.png")),
        )
}

async fn wait_for_code(listener: &TcpListener, state: &str, locale: &str) -> Res<String> {
    loop {
        let (mut socket, _) = listener.accept().await?;
        let mut line = String::new();
        let mut reader = BufReader::new((&mut socket).take(16 * 1024));
        let read = timeout(Duration::from_secs(2), reader.read_line(&mut line)).await;
        if !matches!(read, Ok(Ok(_))) || !line.ends_with('\n') {
            continue;
        }
        let result = callback(&line, state);
        let (status, content_type, body) = match &result {
            Some(code) => ("200 OK", "text/html", callback_page(locale, code.is_err())),
            None => (
                "400 Bad Request",
                "text/plain",
                "Invalid request.".to_owned(),
            ),
        };
        let response = format!(
            "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Type: {content_type}; charset=utf-8\r\n\
             Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\n\
             Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'\r\n\
             Content-Length: {}\r\n\r\n{body}", body.len()
        );
        let _ = socket.write_all(response.as_bytes()).await;
        if let Some(result) = result {
            return result;
        }
    }
}

async fn authorize(client: Client, window: &WebviewWindow, locale: &str) -> Res<Grant> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
    let redirect = format!("http://{}/", listener.local_addr()?);
    let state = random_string()?;
    let verifier = random_string()?;
    let url = client.authorization_url(&redirect, &state, &verifier);
    crate::commands::open_url(url.into())
        .map_err(|_| oauth("Could not open the system browser"))?;
    let code = timeout(
        Duration::from_secs(180),
        wait_for_code(&listener, &state, locale),
    )
    .await
    .map_err(|_| MailError::new("timeout", "Google OAuth · 180 s"))?;
    drop(listener);
    // Возвращаем пользователя в окно, из которого начался вход, в том числе при отказе.
    if window.is_minimized().unwrap_or(false) {
        let _ = window.unminimize();
    }
    let _ = window.set_focus();
    let code = code?;
    Grant::from_code(client, &redirect, &code, &verifier, TOKEN_URL, PROFILE_URL).await
}

struct Flow {
    id: String,
    _cancel: oneshot::Sender<()>,
    grant: Option<Grant>,
}

#[derive(Default)]
pub(super) struct Google {
    flow: Mutex<Option<Flow>>,
    grants: Mutex<HashMap<String, Arc<tokio::sync::Mutex<Grant>>>>,
}

impl Google {
    pub async fn login(
        &self,
        window: WebviewWindow,
        id: String,
        import: bool,
        locale: &str,
    ) -> Res<String> {
        let (cancel, stopped) = oneshot::channel();
        *self.flow.lock().unwrap() = Some(Flow {
            id: id.clone(),
            _cancel: cancel,
            grant: None,
        });
        let login = async {
            let client = Client::load(window.app_handle().clone(), import).await?;
            let grant = authorize(client, &window, locale).await?;
            if import {
                let json = serde_json::to_string(&grant.client).map_err(|_| config_error())?;
                let _ = keyring(CLIENT_KEY, move |k| k.set_password(&json)).await;
            }
            Ok::<_, MailError>(grant)
        };
        let grant = tokio::select! {
            result = login => result?,
            _ = stopped => return Err(MailError::new("cancelled", "")),
        };
        let mut pending = self.flow.lock().unwrap();
        let flow = pending
            .as_mut()
            .filter(|f| f.id == id)
            .ok_or_else(|| MailError::new("cancelled", ""))?;
        let email = grant.email.clone();
        flow.grant = Some(grant);
        Ok(email)
    }

    pub fn cancel(&self, id: &str) {
        let mut pending = self.flow.lock().unwrap();
        if pending.as_ref().is_some_and(|f| f.id == id) {
            *pending = None;
        }
    }

    pub fn pending(&self, id: &str, a: &Account) -> Res<Grant> {
        let pending = self.flow.lock().unwrap();
        let grant = pending
            .as_ref()
            .filter(|f| f.id == id)
            .and_then(|f| f.grant.as_ref())
            .ok_or_else(|| oauth("Google · sign in again"))?;
        grant.check(a)?;
        Ok(grant.clone())
    }

    pub async fn probe_token(&self, id: &str, a: &Account) -> Res<String> {
        self.pending(id, a)?.access_token(TOKEN_URL).await
    }

    pub async fn remember(&self, id: &str, grant: Grant) -> Res<bool> {
        let json = serde_json::to_string(&grant).map_err(|_| config_error())?;
        self.grants
            .lock()
            .unwrap()
            .insert(id.into(), Arc::new(tokio::sync::Mutex::new(grant)));
        Ok(
            keyring(&format!("google:{id}"), move |k| k.set_password(&json))
                .await
                .is_ok(),
        )
    }

    pub async fn token(&self, a: &Account) -> Res<String> {
        check_account(a)?;
        let cached = self.grants.lock().unwrap().get(&a.id).cloned();
        let slot = if let Some(slot) = cached {
            slot
        } else {
            let json = keyring(&format!("google:{}", a.id), |k| k.get_password())
                .await
                .map_err(|_| oauth("Google · sign in again"))?;
            let grant: Grant =
                serde_json::from_str(&json).map_err(|_| oauth("Google · sign in again"))?;
            self.grants
                .lock()
                .unwrap()
                .entry(a.id.clone())
                .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(grant)))
                .clone()
        };
        let mut grant = slot.lock().await;
        grant.check(a)?;
        grant.access_token(TOKEN_URL).await
    }

    pub fn forget(&self, id: &str) {
        self.grants.lock().unwrap().remove(id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mail::{net, smtp, types::Server};
    use base64::engine::general_purpose::STANDARD;

    fn client() -> Client {
        Client::from_file(br#"{"installed":{"client_id":"test.apps.googleusercontent.com","client_secret":"test-secret","token_uri":"https://untrusted.invalid/"}}"#).unwrap()
    }

    fn gmail() -> Account {
        let mut a = smtp::tests::account();
        a.provider = "gmail".into();
        a.auth = Auth::Google;
        a.imap = Server {
            host: "imap.gmail.com".into(),
            port: 993,
            security: Security::Tls,
        };
        a.smtp = Server {
            host: "smtp.gmail.com".into(),
            port: 465,
            security: Security::Tls,
        };
        a
    }

    #[test]
    fn incomplete_desktop_client_is_rejected_before_opening_browser() {
        assert!(Client::configured("", "").is_err());
        assert!(Client::configured(DESKTOP_CLIENT_ID, " ").is_err());
        assert!(Client::from_file(
            br#"{"installed":{"client_id":"test.apps.googleusercontent.com"}}"#
        )
        .is_err());
    }

    #[test]
    fn google_desktop_client_does_not_require_a_local_import() {
        let default = Client::configured("", "test-secret").unwrap();
        let url = default.authorization_url("http://127.0.0.1:1234/", "state", "proof");
        assert!(url
            .query_pairs()
            .any(|(key, value)| key == "client_id" && value == DESKTOP_CLIENT_ID));
        let saved = serde_json::to_string(&client()).unwrap();
        let restored = Client::saved_or_bundled(Some(&saved)).unwrap();
        assert_eq!(restored.client_id, client().client_id);
        assert_eq!(restored.client_secret, client().client_secret);
        assert!(!url.as_str().contains("test-secret"));
    }

    #[test]
    fn only_desktop_config_and_pkce_in_browser() {
        assert!(Client::from_file(
            br#"{"web":{"client_id":"test.apps.googleusercontent.com","client_secret":"x"}}"#
        )
        .is_err());
        let verifier = random_string().unwrap();
        let state = random_string().unwrap();
        let url = client().authorization_url("http://127.0.0.1:1234/", &state, &verifier);
        assert_eq!(url.host_str(), Some("accounts.google.com"));
        assert!(!url.as_str().contains(&verifier));
        assert!(!url.as_str().contains("test-secret"));
        let params: HashMap<_, _> = url.query_pairs().collect();
        assert_eq!(params["state"], state);
        assert_eq!(params["code_challenge_method"], "S256");
        assert_eq!(
            params["code_challenge"],
            URL_SAFE_NO_PAD.encode(Sha256::digest(verifier))
        );
        assert_eq!(params["access_type"], "offline");
        assert!(params["scope"].contains(MAIL_SCOPE));
    }

    #[tokio::test]
    async fn callback_ignores_wrong_state_and_handles_denial() {
        assert!(callback("GET /?code=bad HTTP/1.1", "s").is_none());
        assert!(callback("GET /?code=bad&state=s&state=x HTTP/1.1", "s").is_none());
        assert_eq!(
            callback("GET /?error=access_denied&state=s HTTP/1.1", "s")
                .unwrap()
                .unwrap_err()
                .kind,
            "googleDenied"
        );
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!(
            "http://{}/?code=test%2Bcode&state=",
            listener.local_addr().unwrap()
        );
        let server = tokio::spawn(async move { wait_for_code(&listener, "correct", "ru").await });
        let http = http().unwrap();
        let invalid = http.get(format!("{url}wrong")).send().await.unwrap();
        assert_eq!(invalid.status(), 400);
        assert!(!invalid.text().await.unwrap().contains("<script"));
        let response = http.get(format!("{url}correct")).send().await.unwrap();
        assert_eq!(response.status(), 200);
        assert_eq!(
            response.headers()["content-type"],
            "text/html; charset=utf-8"
        );
        assert_eq!(response.headers()["cache-control"], "no-store");
        assert_eq!(response.headers()["referrer-policy"], "no-referrer");
        let page = response.text().await.unwrap();
        assert!(page.contains("Эту вкладку можно закрыть"));
        assert!(!page.contains("You can close"));
        assert!(page.contains("history.replaceState"));
        assert!(page.contains("window.close()"));
        assert!(!page.contains("test+code") && !page.contains("test%2Bcode"));
        assert!(!page.contains("correct"));
        assert_eq!(server.await.unwrap().unwrap(), "test+code");
    }

    #[tokio::test]
    async fn denied_callback_returns_a_localized_page_without_google_parameters() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!(
            "http://{}/?error=access_denied&state=expected&error_description=private",
            listener.local_addr().unwrap()
        );
        let server = tokio::spawn(async move { wait_for_code(&listener, "expected", "en").await });
        let page = http()
            .unwrap()
            .get(url)
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert!(page.contains("Sign-in cancelled"));
        assert!(page.contains("You can close this tab"));
        assert!(!page.contains("private") && !page.contains("expected"));
        assert_eq!(server.await.unwrap().unwrap_err().kind, "googleDenied");
    }

    #[test]
    fn limits_tokens_to_gmail_and_original_identity() {
        let grant = Grant {
            client: client(),
            email: gmail().email,
            refresh_token: "r".into(),
            access: None,
        };
        let mut a = gmail();
        assert!(grant.check(&a).is_ok());
        a.email = "wrong@example.com".into();
        assert_eq!(grant.check(&a).unwrap_err().kind, "googleAccount");
        let mut a = gmail();
        a.imap.host = "imap.example.com".into();
        assert!(grant.check(&a).is_err());
        let mut a = gmail();
        a.smtp.security = Security::None;
        assert!(grant.check(&a).is_err());
        let mut a = gmail();
        a.login = "another@example.com".into();
        assert!(grant.check(&a).is_err());
        let mut previous = serde_json::to_value(smtp::tests::account()).unwrap();
        previous.as_object_mut().unwrap().remove("auth");
        assert_eq!(
            serde_json::from_value::<Account>(previous).unwrap().auth,
            Auth::Password
        );
    }

    #[tokio::test]
    async fn cancel_drops_only_the_matching_login() {
        let google = Google::default();
        let (cancel, mut stopped) = oneshot::channel();
        *google.flow.lock().unwrap() = Some(Flow {
            id: "new".into(),
            _cancel: cancel,
            grant: None,
        });
        google.cancel("previous");
        assert_eq!(stopped.try_recv(), Err(oneshot::error::TryRecvError::Empty));
        google.cancel("new");
        assert!(stopped.await.is_err());
    }

    #[tokio::test]
    async fn exchanges_code_checks_profile_and_refreshes_after_restart() {
        check_exchange(client()).await;
        check_exchange(Client::configured("", "test-secret").unwrap()).await;
    }

    async fn check_exchange(client: Client) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            for (expected, body) in [
                (
                    "code_verifier=proof",
                    r#"{"access_token":"short-lived","refresh_token":"renew","expires_in":3600,"scope":"openid https://mail.google.com/"}"#,
                ),
                (
                    "authorization: Bearer short-lived",
                    r#"{"email":"alex@acme.io","email_verified":true}"#,
                ),
                (
                    "refresh_token=renew",
                    r#"{"access_token":"next","expires_in":3600}"#,
                ),
                (
                    "refresh_token=renew",
                    r#"{"error":"invalid_grant","error_description":"must not leak"}"#,
                ),
            ] {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut reader = BufReader::new(&mut socket);
                let mut headers = String::new();
                while !headers.ends_with("\r\n\r\n") {
                    assert!(reader.read_line(&mut headers).await.unwrap() > 0);
                }
                let length = headers
                    .lines()
                    .find_map(|s| s.strip_prefix("content-length: "))
                    .unwrap_or("0")
                    .parse()
                    .unwrap();
                let mut form = vec![0; length];
                reader.read_exact(&mut form).await.unwrap();
                let form = String::from_utf8(form).unwrap();
                assert!(form.contains(expected) || headers.contains(expected));
                if headers.starts_with("POST ") {
                    assert!(form.contains("client_secret=test-secret"));
                }
                let status = if body.contains("invalid_grant") {
                    "400 Bad Request"
                } else {
                    "200 OK"
                };
                let response = format!("HTTP/1.1 {status}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",body.len());
                socket.write_all(response.as_bytes()).await.unwrap();
            }
        });
        let mut grant =
            Grant::from_code(client, "http://127.0.0.1/", "code", "proof", &base, &base)
                .await
                .unwrap();
        grant.check(&gmail()).unwrap();
        assert_eq!(grant.access_token(&base).await.unwrap(), "short-lived");
        let keyring_json = serde_json::to_string(&grant).unwrap();
        assert!(!keyring_json.contains("short-lived"));
        let mut restored: Grant = serde_json::from_str(&keyring_json).unwrap();
        assert_eq!(restored.access_token(&base).await.unwrap(), "next");
        restored.access = Some(("expired".into(), Instant::now()));
        let err = restored.access_token(&base).await.unwrap_err();
        assert_eq!(err.kind, "oauth");
        assert!(!err.message.contains("must not leak"));
        server.await.unwrap();
    }

    #[tokio::test]
    async fn imap_uses_xoauth2_and_answers_error_with_empty_line() {
        let (stream, mut server) = tokio::io::duplex(2048);
        let client = async_imap::Client::new(Box::new(stream) as Box<dyn net::Io>);
        let exchange = tokio::spawn(async move {
            let mut reader = BufReader::new(&mut server);
            let mut line = String::new();
            reader.read_line(&mut line).await.unwrap();
            assert!(line.ends_with(" AUTHENTICATE XOAUTH2\r\n"));
            let tag = line.split_whitespace().next().unwrap().to_string();
            reader.get_mut().write_all(b"+ \r\n").await.unwrap();
            line.clear();
            reader.read_line(&mut line).await.unwrap();
            assert_eq!(
                STANDARD.decode(line.trim()).unwrap(),
                b"user=alex@acme.io\x01auth=Bearer fake\x01\x01"
            );
            reader.get_mut().write_all(b"+ e30=\r\n").await.unwrap();
            line.clear();
            reader.read_line(&mut line).await.unwrap();
            assert_eq!(line, "\r\n");
            reader
                .get_mut()
                .write_all(format!("{tag} NO failed\r\n").as_bytes())
                .await
                .unwrap();
        });
        let result = net::login(client, &gmail(), "fake").await;
        exchange.await.unwrap();
        assert!(matches!(result, Err(e) if e.kind == "oauth"));
    }
}
