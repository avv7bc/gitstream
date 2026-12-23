//! Расписание папок и инкрементальная сверка IMAP. Курсор принадлежит одной
//! паре (аккаунт, папка) и продвигается только после успешных ответов сервера.
use super::*;
use crate::mail::store::Checkpoint;

fn due(last: Option<i64>, seconds: i64) -> bool {
    last.is_none_or(|t| !(0..seconds).contains(&(now() - t)))
}

fn interval(f: &Folder, options: &SyncOptions) -> Option<u32> {
    let minutes = match f.role.as_str() {
        "inbox" => {
            if options.minutes == 0 {
                5
            } else {
                options.minutes
            }
        }
        "sent" => 30,
        "drafts" => 15,
        _ => 0,
    };
    let minutes = options.intervals.get(&f.path).copied().unwrap_or(minutes);
    let active = options.active.contains(&f.path);
    match (active, minutes) {
        (true, 0) => Some(5),
        (true, n) => Some(n.min(5)),
        (false, 0) => None,
        (false, n) => Some(n),
    }
}

impl Engine {
    #[cfg(test)]
    pub async fn sync(&self, id: &str, folder: Option<&str>, progress: impl Fn(usize, usize)) -> Res<Vec<Message>> {
        self.sync_with(id, folder, &SyncOptions::default(), progress).await
    }

    pub async fn sync_with(
        &self,
        id: &str,
        folder: Option<&str>,
        options: &SyncOptions,
        progress: impl Fn(usize, usize),
    ) -> Res<Vec<Message>> {
        let a = self.account(id)?;
        let slot = self.slot(id);
        let mut guard = slot.lock().await;
        let reused = guard.is_some();
        let mut result = self.sync_inner(&a, &mut guard, folder, options, &progress).await;
        if reused && result.as_ref().is_err_and(|e| e.kind == "network") {
            *guard = None;
            result = self.sync_inner(&a, &mut guard, folder, options, &progress).await;
        }
        if result.as_ref().is_err_and(MailError::breaks_connection) {
            *guard = None;
        }
        result
    }

    async fn sync_inner(
        &self,
        a: &Account,
        slot: &mut Option<Conn>,
        folder: Option<&str>,
        options: &SyncOptions,
        progress: &impl Fn(usize, usize),
    ) -> Res<Vec<Message>> {
        let mut list = lock(&self.store).folders(&a.id)?;
        let refresh_list = options.full
            || list.is_empty()
            || folder.is_some_and(|p| !list.iter().any(|f| f.path == p))
            || lock(&self.store).list_due(&a.id, now())?;
        if refresh_list {
            let c = self.ready(a, slot).await?;
            list = self.refresh_folders(a, c).await?;
        }
        let mut fresh = Vec::new();
        for f in &list {
            match folder {
                Some(path) if path != f.path => continue,
                Some(_) => (),
                None => {
                    let force = !options.scheduled
                        && (f.role == "inbox" || options.active.contains(&f.path))
                        && (!options.startup || interval(f, options).is_some());
                    if !force {
                        let Some(minutes) = interval(f, options) else { continue };
                        let point = lock(&self.store).checkpoint(&a.id, &f.path)?;
                        if !options.full && point.days == Some(a.days) && !due(point.checked, i64::from(minutes) * 60 - 2) {
                            continue;
                        }
                    }
                }
            }
            let c = self.ready(a, slot).await?;
            let added = match self.sync_folder(a, c, &f.path, options, progress).await {
                Err(e) if e.kind == "server" && c.selected.is_none() && !refresh_list => {
                    // Если SELECT отклонён, папку могли переименовать или удалить.
                    let current = self.refresh_folders(a, c).await?;
                    if current.iter().any(|x| x.path == f.path) {
                        return Err(e);
                    }
                    break;
                }
                result => result?,
            };
            if f.role == "inbox" {
                fresh.extend(lock(&self.store).by_uids(&a.id, &f.path, &added)?.into_iter().filter(|m| m.unread));
            }
        }
        Ok(fresh)
    }

    async fn refresh_folders(&self, a: &Account, c: &mut Conn) -> Res<Vec<Folder>> {
        let list = net::folders(&mut c.session).await?;
        self.account(&a.id)?;
        lock(&self.store).set_folders(&a.id, &list)?;
        Ok(list)
    }

    pub(super) async fn sync_folder(
        &self,
        a: &Account,
        c: &mut Conn,
        folder: &str,
        options: &SyncOptions,
        progress: &impl Fn(usize, usize),
    ) -> Res<Vec<u32>> {
        c.selected = None;
        let mb = if c.condstore {
            match wire::select(&mut c.session, folder, true).await {
                Err(e) if e.kind == "server" => {
                    let plain = wire::select(&mut c.session, folder, false).await?;
                    c.condstore = false;
                    c.qresync = false;
                    plain
                }
                r => r?,
            }
        } else {
            wire::select(&mut c.session, folder, false).await?
        };
        c.selected = Some(folder.into());
        let validity = mb.uid_validity.expect("validated by wire::select");
        let old = {
            let st = lock(&self.store);
            st.check_validity(&a.id, folder, validity)?;
            st.checkpoint(&a.id, folder)?
        };
        let mode = if options.offline {
            if options.attachments {
                2
            } else {
                1
            }
        } else {
            0
        };
        let mut point = Checkpoint {
            validity: Some(validity),
            next: mb.uid_next,
            count: Some(mb.exists),
            modseq: mb.highest_modseq.filter(|n| c.condstore && *n > 0),
            checked: Some(now()),
            full: old.full,
            flags: old.flags,
            days: Some(a.days),
            offline: mode,
        };
        let since = format!("SINCE {} UNDELETED", imap_date(now() - i64::from(a.days) * 86_400));
        let hours = if options.full_hours == 0 { 24 } else { options.full_hours };
        let reset = old.validity != point.validity
            || old.days != point.days
            || old.count.is_none()
            || old.next > point.next
            || old.modseq > point.modseq
            || old.next.is_none() && point.next.is_some()
            || old.modseq.is_none() && point.modseq.is_some();
        let full = options.full || reset || old.next.is_none() && old.count != point.count || due(old.full, i64::from(hours) * 3600);
        let new = if full {
            None
        } else {
            self.delta(a, c, folder, &old, &mut point, &since).await?
        };
        let mut new = match new {
            Some(uids) => uids,
            None => {
                let uids = self.reconcile(a, c, folder, &since, true).await?;
                if !c.condstore {
                    point.modseq = None;
                }
                point.full = point.checked;
                point.flags = point.checked;
                uids
            }
        };
        new.sort_unstable_by(|x, y| y.cmp(x));
        let query = format!("(UID FLAGS INTERNALDATE RFC822.SIZE BODY.PEEK[]<0.{HEAD_BYTES}>)");
        for (i, part) in new.chunks(CHUNK).enumerate() {
            match wire::fetch(&mut c.session, &uid_set(part), &query).await {
                Ok(got) => self.keep(a, folder, &got)?,
                Err(e) if e.kind == "parse" => self.one_by_one(a, c, folder, part).await?,
                Err(e) => return Err(e),
            }
            progress(((i + 1) * CHUNK).min(new.len()), new.len());
        }
        if mode > 0 && (mode > old.offline || !new.is_empty() || full) {
            let only = (mode <= old.offline && !full).then_some(new.as_slice());
            self.prefetch(a, c, folder, mode, only).await?;
        }
        let st = lock(&self.store);
        if st.checkpoint(&a.id, folder)?.validity != point.validity {
            return Err(MailError::new("server", "UIDVALIDITY changed during sync"));
        }
        st.mark_synced(&a.id, folder, &point)?;
        // Первичная загрузка, расширение окна и восстановление старых UID — без уведомлений.
        new.retain(|uid| !reset && old.next.is_none_or(|n| *uid >= n));
        Ok(new)
    }

    /// None означает, что без сверки списка UID нельзя исключить пропуски.
    async fn delta(
        &self,
        a: &Account,
        c: &mut Conn,
        folder: &str,
        old: &Checkpoint,
        point: &mut Checkpoint,
        since: &str,
    ) -> Res<Option<Vec<u32>>> {
        let mut candidates = HashSet::new();
        let mut vanished = Vec::new();
        let mut changed = Vec::new();
        if let (Some(prev), Some(current)) = (old.modseq, point.modseq) {
            if current > prev {
                match wire::changes(&mut c.session, prev, c.qresync).await {
                    Ok((items, gone)) => {
                        changed = items;
                        vanished = gone;
                    }
                    Err(e) if e.kind == "server" => {
                        c.condstore = false;
                        c.qresync = false;
                        return Ok(None);
                    }
                    Err(e) => return Err(e),
                }
            }
        } else if due(old.flags, 30 * 60) {
            // На простом IMAP при неизменном составе проверяем только пометки.
            let local = lock(&self.store).uids(&a.id, folder)?;
            self.refresh_flags(a, c, folder, &local).await?;
            point.flags = point.checked;
        }
        // Верхняя граница фиксируется по SELECT. Диапазон n:* включает последнее
        // письмо даже при n больше максимального UID.
        if let (Some(start), Some(end)) = (old.next, point.next) {
            if start < end {
                candidates = wire::search(&mut c.session, &format!("UID {start}:{} {since}", end - 1)).await?;
            }
        }
        let expected = old.count.unwrap_or_default() as usize + candidates.len();
        if expected != point.count.unwrap_or_default() as usize && vanished.is_empty() {
            // Без VANISHED число писем может скрывать одновременные добавления и удаления.
            self.apply_flags(a, folder, &changed, &[])?;
            return self.reconcile(a, c, folder, since, false).await.map(Some);
        }
        if changed.is_empty() && vanished.is_empty() && candidates.is_empty() {
            return Ok(Some(Vec::new()));
        }
        self.apply_flags(a, folder, &changed, &vanished)?;
        // В том числе снятие \Deleted с ранее скрытого письма.
        let restored: Vec<_> = changed
            .iter()
            .filter(|m| !m.deleted && old.next.is_some_and(|n| m.uid < n))
            .map(|m| m.uid)
            .collect();
        if !restored.is_empty() {
            let known = lock(&self.store).known(&a.id, folder, &restored)?;
            let unknown: Vec<_> = restored.into_iter().filter(|u| !known.contains(u)).collect();
            for batch in unknown.chunks(400) {
                candidates.extend(wire::search(&mut c.session, &format!("UID {} {since}", uid_set(batch))).await?);
            }
        }
        let uids: Vec<_> = candidates.into_iter().collect();
        let known = lock(&self.store).known(&a.id, folder, &uids)?;
        Ok(Some(uids.into_iter().filter(|u| !known.contains(u)).collect()))
    }

    fn apply_flags(&self, a: &Account, folder: &str, flags: &[wire::Item], gone: &[std::ops::RangeInclusive<u32>]) -> Res<()> {
        lock(&self.store).atomic(|st| {
            for range in gone {
                st.vanished(&a.id, folder, range)?;
            }
            for f in flags {
                if f.deleted {
                    st.remove(&a.id, folder, &[f.uid])?;
                } else {
                    st.set_flags(&a.id, folder, f.uid, Some(f.unread), Some(f.starred))?;
                }
            }
            Ok(())
        })
    }

    async fn refresh_flags(&self, a: &Account, c: &mut Conn, folder: &str, known: &[u32]) -> Res<()> {
        for part in known.chunks(400) {
            let flags = wire::fetch(&mut c.session, &uid_set(part), "(UID FLAGS)").await?;
            self.apply_flags(a, folder, &flags, &[])?;
        }
        Ok(())
    }

    async fn reconcile(&self, a: &Account, c: &mut Conn, folder: &str, since: &str, flags: bool) -> Res<Vec<u32>> {
        let server = wire::search(&mut c.session, since).await?;
        let local: HashSet<u32> = lock(&self.store).uids(&a.id, folder)?.into_iter().collect();
        if flags {
            let known: Vec<_> = local.intersection(&server).copied().collect();
            self.refresh_flags(a, c, folder, &known).await?;
        }
        let gone: Vec<_> = local.difference(&server).copied().collect();
        if !gone.is_empty() {
            lock(&self.store).remove(&a.id, folder, &gone)?;
        }
        Ok(server.difference(&local).copied().collect())
    }

    async fn prefetch(&self, a: &Account, c: &mut Conn, folder: &str, mode: u8, only: Option<&[u32]>) -> Res<()> {
        let todo = lock(&self.store).uncached(&a.id, folder, mode, MAX_CACHED as u32, only)?;
        for part in todo.chunks(CHUNK) {
            let info = wire::fetch(&mut c.session, &uid_set(part), "(UID RFC822.SIZE BODYSTRUCTURE)").await?;
            for item in info {
                let Some(size) = item.size else { continue };
                if !part.contains(&item.uid) {
                    continue;
                }
                if size as usize > MAX_CACHED || mode == 1 && item.attachments != Some(false) {
                    lock(&self.store).prefetched(&a.id, folder, item.uid, mode)?;
                    continue;
                }
                if !lock(&self.store).can_prefetch(&a.id, folder, item.uid, size)? {
                    continue;
                }
                let got = wire::fetch(&mut c.session, &item.uid.to_string(), "(UID BODY.PEEK[])").await?;
                if let Some(raw) = got.into_iter().find(|f| f.uid == item.uid).and_then(|f| f.body) {
                    let attachments = !parse::body(&raw, false).attachments.is_empty();
                    lock(&self.store).atomic(|st| {
                        st.set_raw(&a.id, folder, item.uid, &raw, attachments)?;
                        st.trim_cache()
                    })?;
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folder_schedules_are_independent() {
        let folder = |role: &str| Folder {
            path: role.into(),
            name: role.into(),
            role: role.into(),
        };
        let mut options = SyncOptions {
            minutes: 2,
            ..Default::default()
        };
        assert_eq!(interval(&folder("inbox"), &options), Some(2));
        assert_eq!(interval(&folder("drafts"), &options), Some(15));
        assert_eq!(interval(&folder("sent"), &options), Some(30));
        for role in ["spam", "archive", "trash", "custom"] {
            assert_eq!(interval(&folder(role), &options), None);
        }
        options.active.push("archive".into());
        options.intervals.insert("custom".into(), 10);
        options.intervals.insert("sent".into(), 0);
        assert_eq!(interval(&folder("archive"), &options), Some(5));
        assert_eq!(interval(&folder("custom"), &options), Some(10));
        assert_eq!(interval(&folder("sent"), &options), None);
        options.intervals.insert("archive".into(), 1);
        assert_eq!(interval(&folder("archive"), &options), Some(1));
    }
}
