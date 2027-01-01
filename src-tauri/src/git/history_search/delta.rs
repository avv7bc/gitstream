use std::collections::{BTreeMap, BTreeSet};

use crate::git::query::is_full_oid;

// В обоих направлениях обходим только разность достижимых множеств.
// У старых вершин с изменившимися метками перечитываем исключительно сам коммит.
pub(super) struct Delta {
    pub added: Vec<String>,
    pub removed: Vec<String>,
    pub labels: Vec<String>,
}

struct Snapshot<'a> {
    roots: BTreeMap<&'a str, &'a str>,
    branch: &'a str,
    shallow: &'a str,
    remotes: &'a str,
}

impl<'a> Snapshot<'a> {
    fn parse(key: &'a str) -> Option<Self> {
        let mut parts = key.splitn(5, '\0');
        let head = parts.next()?.trim();
        let branch = parts.next()?;
        let shallow = parts.next()?;
        let remotes = parts.next()?;
        let mut roots = BTreeMap::new();
        if !head.is_empty() {
            roots.insert("HEAD", head);
        }
        for line in parts.next()?.lines() {
            let mut fields = line.split_whitespace();
            let name = fields.next()?;
            if name.starts_with("refs/replace/") {
                return None;
            }
            if ["refs/heads/", "refs/remotes/", "refs/tags/"]
                .iter()
                .any(|prefix| name.starts_with(prefix))
            {
                roots.insert(name, fields.next()?);
            }
        }
        roots.values().all(|oid| is_full_oid(oid)).then_some(Self {
            roots,
            branch,
            shallow,
            remotes,
        })
    }

    fn difference(&self, other: &Self) -> Vec<String> {
        let tips: BTreeSet<_> = self.roots.values().copied().collect();
        let exclude: BTreeSet<_> = other.roots.values().copied().collect();
        let mut args: Vec<_> = tips.difference(&exclude).map(|s| s.to_string()).collect();
        if !args.is_empty() {
            args.extend(exclude.iter().map(|s| format!("^{s}")));
        }
        args
    }
}

impl Delta {
    pub fn between(old: &str, new: &str) -> Option<Self> {
        let old = Snapshot::parse(old)?;
        let new = Snapshot::parse(new)?;
        if old.shallow != new.shallow {
            return None;
        }
        let mut labels = BTreeSet::new();
        for (src, dst) in [(&new, &old), (&old, &new)] {
            for (&name, &oid) in &src.roots {
                if src.roots.get(name) != dst.roots.get(name)
                    || (name == "HEAD" && src.branch != dst.branch)
                    || src.remotes != dst.remotes
                {
                    labels.insert(oid.to_owned());
                }
            }
        }
        Some(Self {
            added: new.difference(&old),
            removed: old.difference(&new),
            labels: labels.into_iter().collect(),
        })
    }
}
