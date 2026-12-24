use super::{parse, raw, smtp, types::*, unlock, MailState};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

#[tauri::command]
pub async fn mail_search(state: State<'_, MailState>, terms: Vec<String>) -> Res<Vec<SearchHit>> {
    let e = state.get()?;
    while e.mail_store().index_batch()? {
        tokio::task::yield_now().await;
    }
    let matches = e.mail_store().search(&terms);
    matches
}

#[tauri::command]
pub async fn mail_attachment(
    state: State<'_, MailState>,
    account: String,
    folder: String,
    uid: u32,
    message_id: String,
    index: usize,
) -> Res<AttachedFile> {
    let data = raw(&state, &account, &folder, uid).await?;
    if parse::meta(&data).message_id != message_id {
        return Err(MailError::new("folderChanged", "Message changed"));
    }
    let (name, bytes) = parse::attachment(&data, index)
        .ok_or_else(|| MailError::new("input", "Missing attachment"))?;
    if bytes.len() > 25 * 1024 * 1024 {
        return Err(MailError::new("input", "Attachment is larger than 25 MB"));
    }
    Ok(AttachedFile {
        name: parse::safe_name(&name),
        data: STANDARD.encode(bytes),
    })
}

#[tauri::command]
pub async fn mail_enqueue(
    state: State<'_, MailState>,
    mut letter: Outgoing,
    due: i64,
    draft: Option<DraftKey>,
) -> Res<i64> {
    let e = state.get()?;
    let account = e.account(&letter.account)?;
    smtp::freeze_files(&mut letter)?;
    smtp::build(&account, &letter, false)?;
    let queued = e
        .mail_store()
        .enqueue(&letter, due.max(now_ms() + 10_000), draft);
    queued
}

#[tauri::command]
pub async fn mail_outbox(state: State<'_, MailState>) -> Res<Vec<PendingSend>> {
    state.get()?.mail_store().outbox()
}

#[tauri::command]
pub async fn mail_pause_send(state: State<'_, MailState>, id: i64) -> Res<()> {
    state.get()?.mail_store().pause_send(id)
}

#[tauri::command]
pub async fn mail_cancel_send(state: State<'_, MailState>, id: i64) -> Res<Outgoing> {
    state.get()?.mail_store().cancel_send(id)
}

#[tauri::command]
pub async fn mail_deliver(state: State<'_, MailState>, id: i64) -> Res<Option<MailError>> {
    let e = state.get()?;
    let letter = e.mail_store().claim(id, now_ms())?;
    let result = async {
        unlock(e, &letter.account).await?;
        e.send(&letter).await
    }
    .await;
    e.mail_store().finish_delivery(id, result.is_ok())?;
    result
}
