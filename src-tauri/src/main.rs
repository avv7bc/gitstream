#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app_log;
mod askpass;
mod commands;
mod desktop_entry;
mod git;
mod mail;
mod mail_desktop;
mod settings;
mod shell_env;
mod sql;
mod tray;
mod updater;

fn main() {
    // Если нас запустил git как GIT_ASKPASS/SSH_ASKPASS — обрабатываем запрос и
    // выходим, не поднимая Tauri.
    if askpass::maybe_run_askpass() {
        return;
    }

    #[cfg(target_os = "linux")]
    desktop_entry::prepare_cinnamon_launcher();

    // Git-хуки (husky/lefthook → node) должны видеть тот же PATH, что и в
    // терминале, даже если приложение запущено из меню.
    shell_env::inherit_login_path();

    #[cfg(target_os = "linux")]
    {
        // WebKitGTK 2.44+ DMA-buf renderer fails to init EGL via GBM on some systems
        if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
            unsafe { std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1") };
        }
    }

    use tauri_plugin_window_state::StateFlags;
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            tray::restore(app)
        }))
        .manage(tray::TrayState::default())
        .manage(sql::commands::SqlState::default())
        .manage(git::graph_history::GraphHistory::default())
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(StateFlags::all() - StateFlags::VISIBLE)
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            use tauri::Manager;
            // Только первый экземпляр может перезаписать ярлык и его счётчик.
            desktop_entry::integrate_appimage();
            crate::app_log::init(app.handle().clone());
            match crate::askpass::start(app.handle().clone()) {
                Ok(state) => {
                    app.manage(state);
                }
                Err(e) => eprintln!("askpass server failed to start: {e}"),
            }
            app.manage(git::history_search::HistorySearch::new(app.path().app_cache_dir().ok()));
            app.manage(crate::mail::MailState::open(app.handle()));
            if let Some(window) = app.get_webview_window("main") {
                #[cfg(target_os = "linux")]
                window.on_window_event(|event| {
                    if matches!(event, tauri::WindowEvent::Destroyed) {
                        crate::desktop_entry::update_mail_icon(0, None);
                    }
                });
                let icon_bytes = include_bytes!("../icons/icon.png");
                if let Ok(image) = tauri::image::Image::from_bytes(icon_bytes) {
                    let _ = window.set_icon(image);
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_repo_info,
            commands::get_worktree_paths,
            commands::get_recovery_entries,
            commands::do_undo_operation,
            commands::get_repo_state,
            commands::get_conflict_preview,
            commands::get_conflict_document,
            commands::do_save_conflict_document,
            commands::get_status,
            commands::list_all_files,
            commands::list_files_at,
            commands::get_log,
            commands::open_graph_history,
            commands::get_graph_page,
            commands::get_graph_window,
            commands::search_history,
            commands::get_file_log,
            commands::get_blame,
            commands::get_branch_stamp,
            commands::get_branches,
            commands::get_tags,
            commands::get_stashes,
            commands::get_stash_files,
            commands::get_stash_file_diff,
            commands::get_remotes,
            commands::get_remote_urls,
            commands::add_remote,
            commands::remove_remote,
            commands::rename_remote,
            commands::set_remote_url,
            commands::set_branch_upstream,
            commands::askpass_respond,
            commands::ensure_credential_helper,
            commands::get_diff_file,
            commands::get_commit_paths,
            commands::get_diff_commit,
            commands::get_diff_commit_file,
            commands::stage_files,
            commands::unstage_files,
            commands::discard_files,
            commands::remove_files,
            commands::delete_files,
            commands::stage_hunk,
            commands::unstage_hunk,
            commands::discard_hunk,
            commands::apply_lines,
            commands::do_commit,
            commands::do_rebase,
            commands::do_reset,
            commands::do_revert,
            commands::do_cherry_pick,
            commands::do_squash,
            commands::do_reword_commit,
            commands::do_accept_ours,
            commands::do_accept_theirs,
            commands::do_op_abort,
            commands::do_op_continue,
            commands::do_create_branch,
            commands::do_stash_save,
            commands::do_stash_selected,
            commands::do_pop_stash_with_index,
            commands::do_open_worktree,
            commands::do_stash_apply,
            commands::do_stash_pop,
            commands::do_stash_drop,
            commands::do_checkout,
            commands::do_checkout_remote,
            commands::do_fetch,
            commands::do_fetch_all,
            commands::get_pull_target,
            commands::do_pull,
            commands::do_restore_pull_stash,
            commands::do_push,
            commands::do_diagnose_sync,
            commands::do_push_force_lease,
            commands::do_push_branch,
            commands::do_merge,
            commands::do_rename_branch,
            commands::do_delete_branch,
            commands::get_branch_worktree_deletion,
            commands::do_create_tag,
            commands::do_delete_tag,
            commands::do_push_tag,
            commands::get_tag_sync_status,
            commands::do_delete_remote_branch,
            sql::commands::sql_probe_ssh,
            sql::commands::sql_execute,
            sql::commands::sql_close_session,
            sql::commands::sql_script_file,
            sql::commands::sql_cancel,
            sql::commands::sql_disconnect,
            sql::commands::sql_store_password,
            sql::commands::sql_write_csv,
            settings::get_settings,
            settings::set_settings,
            settings::save_settings_archive,
            settings::open_settings_archive,
            mail::import_settings,
            tray::update_tray,
            tray::hide_to_tray,
            tray::show_main_window,
            commands::check_repo_path,
            commands::do_init,
            commands::do_clone,
            commands::get_repo_stats,
            commands::check_for_update,
            commands::download_update,
            commands::install_update,
            commands::restart_to_update,
            commands::open_url,
            commands::list_system_fonts,
            mail_desktop::mail_notify,
            mail_desktop::mail_badge,
            mail_desktop::mail_clear_badge,
            mail::mail_accounts,
            mail::mail_google_login,
            mail::mail_google_cancel,
            mail::mail_google_reconnect,
            mail::mail_probe,
            mail::mail_add_account,
            mail::mail_update_account,
            mail::mail_set_default_days,
            mail::mail_set_password,
            mail::mail_remove_account,
            mail::mail_sync,
            mail::mail_idle,
            mail::mail_changes,
            mail::mail_cache_limit,
            mail::mail_body,
            mail::mail_search,
            mail::mail_attachment,
            mail::mail_enqueue,
            mail::mail_outbox,
            mail::mail_pause_send,
            mail::mail_cancel_send,
            mail::mail_deliver,
            mail::mail_set_flags,
            mail::mail_move,
            mail::mail_delete,
            mail::mail_send,
            mail::mail_save_draft,
            mail::mail_save_attachment,
            mail::mail_apply_patch,
            mail::mail_format_patch,
            mail::mail_repo_slugs,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app, _event| {
            // Клик по Dock у уже запущенного приложения не создаёт новый процесс.
            #[cfg(target_os = "macos")]
            if matches!(_event, tauri::RunEvent::Reopen { .. }) {
                tray::restore(_app);
            }
        });
}
