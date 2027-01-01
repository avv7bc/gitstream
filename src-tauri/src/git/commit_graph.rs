use std::{
    collections::HashMap,
    hash::{DefaultHasher, Hash, Hasher},
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

use super::query::run_git;

const MIN_OBJECTS: u64 = 10_000;
const RETRY_AFTER: Duration = Duration::from_secs(60);

#[derive(Default)]
struct Job {
    running: bool,
    completed: Option<(u64, Instant)>,
}

pub fn schedule(path: &Path, fingerprint: &str) {
    let mut tips = DefaultHasher::new();
    let mut parts = fingerprint.splitn(5, '\0');
    let head = parts.next().unwrap();
    let shallow = parts.nth(1).unwrap();
    if head.is_empty() || !shallow.is_empty() {
        return;
    }
    for line in parts.last().unwrap().lines() {
        if line.starts_with("refs/replace/") {
            return;
        }
        if line.starts_with("refs/heads/") || line.starts_with("refs/remotes/") {
            line.hash(&mut tips);
        }
    }
    let path = path.to_owned();
    tokio::task::spawn_blocking(move || maintain(&path, tips.finish(), MIN_OBJECTS));
}

fn maintain(path: &Path, tips: u64, min_objects: u64) {
    static JOBS: OnceLock<Mutex<HashMap<PathBuf, Job>>> = OnceLock::new();
    let Ok(relative) = run_git(path, &["rev-parse", "--git-path", "objects"]) else {
        return;
    };
    let Ok(objects) = path.join(relative.trim_end()).canonicalize() else {
        return;
    };
    let jobs = JOBS.get_or_init(Default::default);
    {
        let mut jobs = jobs.lock().unwrap();
        jobs.retain(|_, job| {
            job.running
                || job
                    .completed
                    .is_some_and(|(_, at)| at.elapsed() < RETRY_AFTER)
        });
        let job = jobs.entry(objects.clone()).or_default();
        if job.running || job.completed.is_some_and(|(previous, _)| previous == tips) {
            return;
        }
        job.running = true;
    }

    // Не меняем настройки пользователя. Конкурирующий git maintenance может
    // держать lock, в таком случае Git сам откажется от записи.
    if should_write(path, min_objects) {
        let _ = run_git(
            path,
            &[
                "commit-graph",
                "write",
                "--reachable",
                "--split",
                "--no-progress",
            ],
        );
    }
    let mut jobs = jobs.lock().unwrap();
    let job = jobs.entry(objects).or_default();
    job.running = false;
    job.completed = Some((tips, Instant::now()));
}

fn should_write(path: &Path, min_objects: u64) -> bool {
    for key in [
        "core.commitGraph",
        "gitstream.commitGraph",
        "maintenance.commit-graph.enabled",
    ] {
        if !run_git(
            path,
            &["config", "--type=bool", "--default=true", "--get", key],
        )
        .is_ok_and(|v| v.trim() == "true")
        {
            return false;
        }
    }
    let Ok(stats) = run_git(path, &["count-objects", "-v"]) else {
        return false;
    };
    stats
        .lines()
        .filter_map(|line| {
            let (key, value) = line.split_once(": ")?;
            matches!(key, "count" | "in-pack")
                .then(|| value.parse::<u64>().ok())
                .flatten()
        })
        .sum::<u64>()
        >= min_objects
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn honors_opt_out_and_builds_a_shared_split_graph() {
        let repo = tempfile::tempdir().unwrap();
        let path = repo.path();
        let git = |args: &[&str]| run_git(path, args).unwrap();
        git(&["init", "-q"]);
        git(&[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=t@example.org",
            "commit",
            "--allow-empty",
            "-qm",
            "root",
        ]);
        assert!(!should_write(path, MIN_OBJECTS));
        for key in [
            "core.commitGraph",
            "gitstream.commitGraph",
            "maintenance.commit-graph.enabled",
        ] {
            git(&["config", key, "false"]);
            assert!(!should_write(path, 1));
            git(&["config", "--unset", key]);
        }
        git(&["worktree", "add", "--detach", "linked", "HEAD"]);
        maintain(&path.join("linked"), 1, 1);
        assert!(path
            .join(".git/objects/info/commit-graphs/commit-graph-chain")
            .exists());
        git(&["commit-graph", "verify"]);
    }
}
