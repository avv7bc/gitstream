//! Общий для всех ящиков значок и управление главным окном.
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{image::Image, AppHandle, Emitter, Manager, WebviewWindow};

#[derive(Default)]
pub struct TrayState {
    available: AtomicBool,
    #[cfg(target_os = "linux")]
    handle: tokio::sync::Mutex<Option<ksni::Handle<platform::Item>>>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayMenu {
    open: String,
    fetch: String,
    quit: String,
    has_mail: bool,
}

fn tray_icon(count: u32, png: Option<&str>) -> tauri::Result<Image<'static>> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    if let Some(image) = png
        .filter(|_| count > 0)
        .and_then(|s| STANDARD.decode(s).ok())
        .and_then(|bytes| Image::from_bytes(&bytes).ok())
    {
        return Ok(image);
    }
    Image::from_bytes(include_bytes!("../icons/128x128.png"))
}

#[tauri::command]
pub async fn update_tray(
    app: AppHandle,
    menu: TrayMenu,
    count: u32,
    png: Option<String>,
) -> Result<(), String> {
    let image = tray_icon(count, png.as_deref()).map_err(|e| e.to_string())?;
    let title = if count == 0 {
        "GitStream".to_string()
    } else {
        format!("GitStream ({count})")
    };
    platform::update(&app, menu, title, image).await
}

#[tauri::command]
pub fn hide_to_tray(window: WebviewWindow, state: tauri::State<TrayState>) -> bool {
    if !state.available.load(Ordering::Acquire) || window.hide().is_err() {
        return false;
    }
    let _ = window.emit("tray-hidden", true);
    true
}

#[tauri::command]
pub fn show_main_window(app: AppHandle) {
    restore(&app);
}

pub fn restore(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        platform::present(window);
    }
}

fn fetch(app: &AppHandle) {
    let _ = app.emit("tray-fetch", ());
}

fn quit(app: &AppHandle) {
    // Перед завершением Vue сохраняет настройки и убирает метку с ярлыка.
    let _ = app.emit("tray-quit", ());
}

// В Linux Tauri поддерживает только меню. StatusNotifierItem различает
// активацию левой кнопкой и вызов меню, в том числе в Cinnamon.
#[cfg(target_os = "linux")]
mod platform {
    use super::*;
    use ksni::{menu::StandardItem, Icon, MenuItem, TrayMethods};

    pub(super) fn present(window: WebviewWindow) {
        use gtk::prelude::*;

        // Токен Wayland доступен только в обработчике события ksni.
        let token = ksni::current_xdg_activation_token();
        let _ = window.clone().run_on_main_thread(move || {
            let Ok(native) = window.gtk_window() else {
                return;
            };
            // У скрытого окна present_with_time только меняет видимость.
            native.show();
            native.deiconify();
            if let Some(x11) = native
                .window()
                .and_then(|w| w.downcast::<gdkx11::X11Window>().ok())
            {
                // Клик пришёл через D-Bus. Время последнего события GTK устарело,
                // и с ним Cinnamon лишь подсвечивает окно на панели задач.
                native.present_with_time(gdkx11::functions::x11_get_server_time(&x11));
            } else {
                if let Some(token) = token {
                    native.set_startup_id(&token);
                }
                native.present();
            }
            let _ = window.emit("tray-hidden", false);
        });
    }

    pub(super) struct Item {
        app: AppHandle,
        menu: TrayMenu,
        title: String,
        icon: Icon,
    }

    pub(super) fn pixmap(image: &Image<'_>) -> Icon {
        let mut data = image.rgba().to_vec();
        for pixel in data.as_chunks_mut::<4>().0 {
            pixel.rotate_right(1);
        }
        Icon {
            width: image.width() as i32,
            height: image.height() as i32,
            data,
        }
    }

    impl ksni::Tray for Item {
        fn id(&self) -> String {
            "gitstream".into()
        }

        fn title(&self) -> String {
            self.title.clone()
        }

        fn tool_tip(&self) -> ksni::ToolTip {
            ksni::ToolTip {
                title: self.title(),
                ..Default::default()
            }
        }

        fn icon_pixmap(&self) -> Vec<Icon> {
            vec![self.icon.clone()]
        }

        fn activate(&mut self, _: i32, _: i32) {
            restore(&self.app);
        }

        fn menu(&self) -> Vec<MenuItem<Self>> {
            let action = |label: &str, enabled, run: fn(&AppHandle)| {
                StandardItem {
                    label: label.to_owned(),
                    enabled,
                    activate: Box::new(move |item: &mut Self| run(&item.app)),
                    ..Default::default()
                }
                .into()
            };
            vec![
                action(&self.menu.open, true, restore),
                action(&self.menu.fetch, self.menu.has_mail, fetch),
                MenuItem::Separator,
                action(&self.menu.quit, true, quit),
            ]
        }

        fn watcher_offline(&self, _: ksni::OfflineReason) -> bool {
            self.app
                .state::<TrayState>()
                .available
                .store(false, Ordering::Release);
            // При перезапуске панели не оставляем пользователя без окна и значка.
            if let Some(window) = self.app.get_webview_window("main") {
                if !window.is_visible().unwrap_or(true) {
                    restore(&self.app);
                }
            }
            true
        }

        fn watcher_online(&self) {
            self.app
                .state::<TrayState>()
                .available
                .store(true, Ordering::Release);
        }
    }

    pub(super) async fn update(
        app: &AppHandle,
        menu: TrayMenu,
        title: String,
        image: Image<'static>,
    ) -> Result<(), String> {
        let state = app.state::<TrayState>();
        let mut handle = state.handle.lock().await;
        let item = Item {
            app: app.clone(),
            menu,
            title,
            icon: pixmap(&image),
        };
        if let Some(tray) = handle.as_ref().filter(|tray| !tray.is_closed()) {
            tray.update(|current| *current = item).await;
        } else {
            state.available.store(false, Ordering::Release);
            *handle = Some(item.spawn().await.map_err(|e| e.to_string())?);
            state.available.store(true, Ordering::Release);
        }
        Ok(())
    }
}

#[cfg(not(target_os = "linux"))]
mod platform {
    use super::*;
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    pub(super) fn present(window: WebviewWindow) {
        if window.show().is_ok() {
            let _ = window.unminimize();
            let _ = window.set_focus();
            let _ = window.emit("tray-hidden", false);
        }
    }

    pub(super) async fn update(
        app: &AppHandle,
        labels: TrayMenu,
        title: String,
        image: Image<'static>,
    ) -> Result<(), String> {
        build(app, labels, title, image).map_err(|e| e.to_string())
    }

    fn build(
        app: &AppHandle,
        labels: TrayMenu,
        title: String,
        image: Image<'static>,
    ) -> tauri::Result<()> {
        let open = MenuItem::with_id(app, "tray-open", labels.open, true, None::<&str>)?;
        let mail = MenuItem::with_id(
            app,
            "tray-fetch",
            labels.fetch,
            labels.has_mail,
            None::<&str>,
        )?;
        let separator = PredefinedMenuItem::separator(app)?;
        let exit = MenuItem::with_id(app, "tray-quit", labels.quit, true, None::<&str>)?;
        let menu = Menu::with_items(app, &[&open, &mail, &separator, &exit])?;
        if let Some(tray) = app.tray_by_id("gitstream") {
            tray.set_icon(Some(image))?;
            tray.set_tooltip(Some(title))?;
            tray.set_menu(Some(menu))?;
        } else {
            TrayIconBuilder::with_id("gitstream")
                .icon(image)
                .tooltip(title)
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, event| {
                    if matches!(
                        event,
                        TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        }
                    ) {
                        restore(tray.app_handle());
                    }
                })
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "tray-open" => restore(app),
                    "tray-fetch" => fetch(app),
                    "tray-quit" => quit(app),
                    _ => {}
                })
                .build(app)?;
            app.state::<TrayState>()
                .available
                .store(true, Ordering::Release);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};

    #[test]
    fn zero_count_discards_stale_badge_and_invalid_image_keeps_a_visible_icon() {
        let png = STANDARD.encode(include_bytes!("../icons/32x32.png"));
        let plain = tray_icon(0, None).unwrap();
        assert_eq!(tray_icon(0, Some(&png)).unwrap().rgba(), plain.rgba());
        assert_eq!(tray_icon(1, Some("bad")).unwrap().rgba(), plain.rgba());
        assert_eq!(tray_icon(1, Some(&png)).unwrap().width(), 32);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn status_notifier_pixels_use_network_argb_order() {
        let image = tauri::image::Image::new(&[1, 2, 3, 4, 5, 6, 7, 8], 2, 1);
        let pixmap = platform::pixmap(&image);
        assert_eq!((pixmap.width, pixmap.height), (2, 1));
        assert_eq!(pixmap.data, [4, 1, 2, 3, 8, 5, 6, 7]);
    }
}
