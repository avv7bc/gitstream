//! Из уведомлений GitHub/GitLab достаём репозиторий, PR/issue, коммит и тег.
use std::sync::LazyLock;

use regex::Regex;

use super::types::GitRef;

/// Заголовки письма, по которым узнаём хостинг.
#[derive(Default)]
pub struct Hints<'a> {
    pub message_id: &'a str,
    pub subject: &'a str,
    pub list_id: &'a str,
    pub gitlab_project: Option<&'a str>,
    pub gitlab_mr: Option<&'a str>,
    pub gitlab_issue: Option<&'a str>,
    pub from_email: &'a str,
    pub text: &'a str,
}

fn re(s: &str) -> Regex {
    Regex::new(s).expect("static regex")
}

static MSG_ID: LazyLock<Regex> = LazyLock::new(|| {
    re(r"^([\w.-]+/[\w.-]+)/(?:(pull|issues?|issue|commit|releases?|check-suites|discussions)/([\w.-]+))?.*@(github\.com|[\w.-]*github[\w.-]*)$")
});
static SUBJECT_SLUG: LazyLock<Regex> = LazyLock::new(|| re(r"\[([\w.-]+/[\w.-]+)\]"));
static SUBJECT_NUM: LazyLock<Regex> = LazyLock::new(|| re(r"\((PR|Issue|Pull Request) #(\d+)\)"));
static SUBJECT_TAG: LazyLock<Regex> = LazyLock::new(|| re(r"\bRelease (v?\d[\w.+-]*)"));
static RUN_SHA: LazyLock<Regex> = LazyLock::new(|| re(r"\(([0-9a-f]{7,40})\)"));
static URL: LazyLock<Regex> = LazyLock::new(|| {
    re(r"https://([\w.-]+)/([\w.-]+/[\w.-]+)(?:/-)?/(pull|issues|merge_requests|commit|releases/tag)/([\w.+-]+)")
});

/// Похоже на SHA, а не на обычное число.
fn looks_like_sha(s: &str) -> bool {
    (7..=40).contains(&s.len())
        && s.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        && s.bytes().any(|b| b.is_ascii_alphabetic())
}

pub fn detect(h: &Hints) -> Option<GitRef> {
    let mut g = GitRef::default();
    let from_github = h.from_email.ends_with("@github.com") || h.list_id.contains(".github.com");
    let from_gitlab = h.gitlab_project.is_some();

    if let Some(p) = h.gitlab_project {
        g.slug = p.to_string();
        g.pr = h.gitlab_mr.and_then(|n| n.parse().ok());
        g.issue = h.gitlab_issue.and_then(|n| n.parse().ok());
    } else if let Some(c) = MSG_ID.captures(h.message_id) {
        g.slug = c[1].to_string();
        g.host = "github.com".into();
        let id = c.get(3).map(|m| m.as_str()).unwrap_or_default();
        match c.get(2).map(|m| m.as_str()) {
            Some("pull") => g.pr = id.parse().ok(),
            Some("issue" | "issues") => g.issue = id.parse().ok(),
            Some("commit") if looks_like_sha(id) => g.sha = Some(id.to_string()),
            _ => {}
        }
    } else if from_github {
        g.slug = SUBJECT_SLUG.captures(h.subject)?[1].to_string();
        g.host = "github.com".into();
    }

    // Ссылка в тексте уточняет номер и даёт адрес страницы. Для писем от людей
    // это единственный источник: коллега прислал ссылку на PR.
    for c in URL.captures_iter(h.text) {
        let slug = &c[2];
        if !g.slug.is_empty() && !g.slug.eq_ignore_ascii_case(slug) {
            continue;
        }
        if g.slug.is_empty() {
            g.slug = slug.to_string();
        }
        if g.host.is_empty() {
            g.host = c[1].to_string();
        }
        match &c[3] {
            "pull" | "merge_requests" if g.pr.is_none() && g.issue.is_none() => g.pr = c[4].parse().ok(),
            "issues" if g.pr.is_none() && g.issue.is_none() => g.issue = c[4].parse().ok(),
            "commit" if g.sha.is_none() && looks_like_sha(&c[4]) => g.sha = Some(c[4].to_string()),
            "releases/tag" if g.tag.is_none() => g.tag = Some(c[4].to_string()),
            _ => {}
        }
        if g.url.is_none() {
            g.url = Some(c[0].to_string());
        }
    }
    if g.slug.is_empty() {
        return None;
    }

    if from_github || from_gitlab {
        if g.pr.is_none() && g.issue.is_none() {
            if let Some(c) = SUBJECT_NUM.captures(h.subject) {
                let n = c[2].parse().ok();
                if &c[1] == "Issue" { g.issue = n } else { g.pr = n }
            }
        }
        if g.tag.is_none() && g.pr.is_none() && g.issue.is_none() {
            g.tag = SUBJECT_TAG.captures(h.subject).map(|c| c[1].to_string());
        }
        if g.sha.is_none() {
            g.sha = RUN_SHA.captures(h.subject).map(|c| c[1].to_string()).filter(|s| looks_like_sha(s));
        }
    }
    if g.url.is_none() && g.host == "github.com" {
        g.url = Some(match (g.pr, g.issue, &g.sha, &g.tag) {
            (Some(n), ..) => format!("https://github.com/{}/pull/{n}", g.slug),
            (_, Some(n), ..) => format!("https://github.com/{}/issues/{n}", g.slug),
            (_, _, Some(s), _) => format!("https://github.com/{}/commit/{s}", g.slug),
            (_, _, _, Some(t)) => format!("https://github.com/{}/releases/tag/{t}", g.slug),
            _ => format!("https://github.com/{}", g.slug),
        });
    }
    Some(g)
}

/// "owner/repo" и хост из адреса remote (https, ssh, scp-подобный).
pub fn slug_of_remote(url: &str) -> Option<(String, String)> {
    let rest = url.trim().trim_end_matches('/').trim_end_matches(".git");
    let (host, path) = if let Some((_, r)) = rest.split_once("://") {
        r.split_once('/')?
    } else {
        let (h, p) = rest.split_once(':')?;
        if h.contains('/') || h.len() < 2 {
            return None; // путь на диске, в том числе C:\repo
        }
        (h, p)
    };
    let host = host.rsplit('@').next()?.split(':').next()?.to_lowercase();
    let path = path.trim_matches('/');
    (path.contains('/')).then(|| (host, path.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn github_pull_request_by_message_id() {
        let g = detect(&Hints {
            message_id: "acme/shop-api/pull/412/c2145@github.com",
            subject: "Re: [acme/shop-api] Rate limiter (PR #412)",
            from_email: "notifications@github.com",
            ..Default::default()
        })
        .unwrap();
        assert_eq!((g.slug.as_str(), g.pr, g.issue), ("acme/shop-api", Some(412), None));
        assert_eq!(g.url.as_deref(), Some("https://github.com/acme/shop-api/pull/412"));
    }

    #[test]
    fn github_failed_run_has_sha() {
        let g = detect(&Hints {
            message_id: "acme/shop-web/check-suites/CS_kw/1@github.com",
            subject: "[acme/shop-web] Run failed: CI - main (a41be07)",
            from_email: "notifications@github.com",
            ..Default::default()
        })
        .unwrap();
        assert_eq!((g.pr, g.sha.as_deref()), (None, Some("a41be07")));
    }

    #[test]
    fn github_release_has_tag() {
        let g = detect(&Hints {
            message_id: "acme/app/releases/1@github.com",
            subject: "[acme/app] Release v2.1.3 - Title",
            from_email: "notifications@github.com",
            ..Default::default()
        })
        .unwrap();
        assert_eq!(g.tag.as_deref(), Some("v2.1.3"));
    }

    #[test]
    fn gitlab_headers_and_nested_group() {
        let g = detect(&Hints {
            gitlab_project: Some("group/sub/app"),
            gitlab_mr: Some("7"),
            text: "https://git.acme.io/group/sub/app/-/merge_requests/7",
            ..Default::default()
        })
        .unwrap();
        assert_eq!((g.slug.as_str(), g.pr), ("group/sub/app", Some(7)));
    }

    #[test]
    fn link_from_a_person() {
        let g = detect(&Hints {
            from_email: "ann@acme.io",
            text: "глянь https://github.com/acme/app/commit/9f3c2e1ab, спасибо",
            ..Default::default()
        })
        .unwrap();
        assert_eq!(g.sha.as_deref(), Some("9f3c2e1ab"));
    }

    #[test]
    fn plain_letters_are_not_git() {
        let h = Hints { subject: "[work/life] баланс", from_email: "ann@acme.io", text: "привет", ..Default::default() };
        assert_eq!(detect(&h), None);
    }

    #[test]
    fn remotes() {
        let ok = |u: &str| slug_of_remote(u).unwrap();
        let want = ("github.com".to_string(), "acme/app".to_string());
        assert_eq!(ok("git@github.com:acme/app.git"), want);
        assert_eq!(ok("https://user:tok@github.com/acme/app"), want);
        assert_eq!(ok("ssh://git@github.com:22/acme/app.git"), want);
        assert_eq!(slug_of_remote("/srv/git/app.git"), None);
        assert_eq!(slug_of_remote("C:\\repos\\app"), None);
    }
}
