//! Уведомления о новой почте и общий счётчик непрочитанных входящих.
use tauri::WebviewWindow;

#[tauri::command]
pub async fn mail_notify(window: WebviewWindow, body: String) -> bool {
    if !window.is_minimized().unwrap_or(false)
        && window.is_visible().unwrap_or(true)
        && window.is_focused().unwrap_or(true)
    {
        return false;
    }

    #[cfg(target_os = "linux")]
    {
        tokio::time::timeout(std::time::Duration::from_secs(3), notify_linux(&body))
            .await
            .is_ok_and(|result| result.is_ok())
    }
    #[cfg(not(target_os = "linux"))]
    {
        use tauri::Manager;
        let id = window.config().identifier.clone();
        tokio::task::spawn_blocking(move || {
            let mut alert = notify_rust::Notification::new();
            #[cfg(windows)]
            if !tauri::is_dev() {
                alert.app_id(&id);
            }
            #[cfg(target_os = "macos")]
            let _ = notify_rust::set_application(&id);
            alert.summary("GitStream").body(&body).show().is_ok()
        })
        .await
        .unwrap_or(false)
    }
}

#[cfg(target_os = "linux")]
async fn notify_linux(body: &str) -> zbus::Result<()> {
    use std::collections::HashMap;
    use tokio::sync::OnceCell;
    use zbus::{zvariant::Value, Connection};

    // Некоторые оболочки закрывают уведомление при отключении отправителя.
    static BUS: OnceCell<Connection> = OnceCell::const_new();
    let bus = BUS.get_or_try_init(Connection::session).await?;
    let mut hints = HashMap::from([
        ("desktop-entry", Value::from("GitStream")),
        ("category", Value::from("email.arrived")),
    ]);
    if crate::desktop_entry::is_cinnamon() {
        // Cinnamon прибавляет к значку число сохранённых уведомлений.
        // Счётчик входящих обновляется независимо от их закрытия.
        hints.insert("transient", Value::from(true));
    }
    const INTERFACE: &str = "org.freedesktop.Notifications";
    bus.call_method(
        Some(INTERFACE),
        "/org/freedesktop/Notifications",
        Some(INTERFACE),
        "Notify",
        &(
            "GitStream",
            0u32,
            "gitstream",
            "GitStream",
            body,
            Vec::<&str>::new(),
            hints,
            -1i32,
        ),
    )
    .await?;
    Ok(())
}

#[cfg(target_os = "linux")]
static DELAYED_ICON: std::sync::Mutex<Option<tauri::async_runtime::JoinHandle<()>>> =
    std::sync::Mutex::new(None);

#[tauri::command]
pub fn mail_badge(window: WebviewWindow, count: u32, png: Option<String>) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    let _ = png;
    #[cfg(not(windows))]
    window.set_badge_count((count > 0).then_some(i64::from(count)))?;

    #[cfg(any(windows, target_os = "linux"))]
    {
        use base64::{engine::general_purpose::STANDARD, Engine};
        use tauri::image::Image;

        let bytes = png
            .filter(|_| count > 0)
            .and_then(|s| STANDARD.decode(s).ok());
        let image = bytes.as_deref().map(Image::from_bytes).transpose()?;
        #[cfg(windows)]
        window.set_overlay_icon(image)?;
        #[cfg(target_os = "linux")]
        {
            use crate::desktop_entry;
            let mut delayed = DELAYED_ICON.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(task) = delayed.take() {
                task.abort();
            }
            let icon = match image {
                Some(icon) => icon,
                None => Image::from_bytes(include_bytes!("../icons/128x128.png"))?,
            };
            if desktop_entry::update_mail_icon(count, bytes.as_deref()) {
                *delayed = Some(tauri::async_runtime::spawn(refresh_icon(window, icon)));
            } else {
                window.set_icon(icon)?;
            }
        }
    }
    Ok(())
}

// Cinnamon сначала перечитывает ярлык, затем по событию смены иконки окна
// обновляет панель. После удаления окна закреплённый значок уже не обновится.
#[cfg(target_os = "linux")]
async fn refresh_icon(window: WebviewWindow, icon: tauri::image::Image<'static>) {
    tokio::time::sleep(std::time::Duration::from_millis(800)).await;
    let _ = window.set_icon(icon);
}

#[tauri::command]
pub async fn mail_clear_badge(window: WebviewWindow) -> tauri::Result<()> {
    #[cfg(not(windows))]
    window.set_badge_count(None)?;
    #[cfg(windows)]
    window.set_overlay_icon(None)?;
    #[cfg(target_os = "linux")]
    if crate::desktop_entry::is_cinnamon() {
        let changed = crate::desktop_entry::update_mail_icon(0, None);
        let pending = DELAYED_ICON
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        if changed
            || pending
                .as_ref()
                .is_some_and(|task| !task.inner().is_finished())
        {
            if let Some(task) = pending {
                task.abort();
            }
            let _ = window.minimize();
            let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/128x128.png"))?;
            refresh_icon(window, icon).await;
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
    }
    Ok(())
}
