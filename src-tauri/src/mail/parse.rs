//! Разбор MIME: сведения для списка, тело для чтения, вложения, очистка HTML.
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;

use base64::Engine;
use mail_parser::{Message as Mime, MessageParser};

use super::gitref::{self, Hints};
use super::types::{Attachment, Body, GitRef, Person};

const SNIPPET_CHARS: usize = 180;
/// Встроенные картинки больше этого не разворачиваем в data: URI.
const MAX_INLINE_IMAGE: usize = 3 * 1024 * 1024;

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Meta {
    pub message_id: String,
    pub references: Vec<String>,
    pub subject: String,
    pub from: Person,
    pub to: Vec<Person>,
    pub cc: Vec<Person>,
    pub date: Option<i64>,
    pub snippet: String,
    pub attachments: bool,
    pub automated: bool,
    pub git: Option<GitRef>,
}

fn people(list: Option<mail_parser::AddressList<'_>>) -> Vec<Person> {
    list.map(|l| {
        l.mailboxes()
            .filter_map(|m| {
                let email = m.address()?.trim().to_string();
                let name = m.name().unwrap_or_default().trim().to_string();
                (!email.is_empty()).then_some(Person { name, email })
            })
            .collect()
    })
    .unwrap_or_default()
}

fn header(m: &Mime<'_>, name: &str) -> Option<String> {
    m.headers()
        .get(name)
        .map(|h| String::from_utf8_lossy(h.raw_value()).split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|s| !s.is_empty())
}

fn text_of(m: &Mime<'_>) -> String {
    m.body_text(0).map(|t| t.replace("\r\n", "\n")).unwrap_or_default()
}

fn box_rule(text: &str) -> bool {
    let mut chars = text.chars();
    let Some(first @ ('─' | '━' | '═')) = chars.next() else { return false };
    chars.as_str().len() >= 2 * first.len_utf8() && chars.all(|ch| ch == first)
}

pub(super) fn clean_cached_snippet(text: String) -> String {
    let is_rule = |word: &str| box_rule(word.strip_suffix('…').unwrap_or(word));
    if !text.split_whitespace().any(is_rule) {
        return text;
    }
    text.split_whitespace().filter(|word| !is_rule(word)).collect::<Vec<_>>().join(" ")
}

pub(super) fn snippet_from_raw(raw: &[u8]) -> Option<String> {
    MessageParser::default().parse(raw).map(|m| snippet(&text_of(&m)))
}

/// Начало письма без цитат и подписи — для строки списка.
pub fn snippet(text: &str) -> String {
    let mut out = String::new();
    for line in text.lines() {
        let l = line.trim();
        if l.starts_with('>') || box_rule(l) {
            continue;
        }
        if line == "-- " || line == "--" {
            break;
        }
        for w in l.split_whitespace() {
            // Невидимые заполнители прехедера рассылок
            if w.chars().all(|c| matches!(c, '\u{200b}'..='\u{200f}' | '\u{34f}' | '\u{ad}' | '\u{feff}' | '\u{2007}')) {
                continue;
            }
            if !out.is_empty() {
                out.push(' ');
            }
            out.push_str(w);
        }
        if out.chars().count() > SNIPPET_CHARS {
            break;
        }
    }
    if out.chars().count() > SNIPPET_CHARS {
        out = out.chars().take(SNIPPET_CHARS).collect::<String>().trim_end().to_string() + "…";
    }
    out
}

fn is_patch_name(name: &str) -> bool {
    let n = name.to_lowercase();
    n.ends_with(".patch") || n.ends_with(".diff")
}

/// Письмо само является патчем: git send-email / format-patch.
pub fn is_inline_patch(subject: &str, text: &str) -> bool {
    subject.contains("[PATCH") && text.contains("\ndiff --git ") && text.contains("\n@@ ")
}

pub fn meta(raw: &[u8]) -> Meta {
    let Some(m) = MessageParser::default().parse(raw) else {
        return Meta { subject: String::new(), ..Default::default() };
    };
    let mut references: Vec<String> = Vec::new();
    for list in [m.references(), m.in_reply_to()].into_iter().flatten() {
        for id in list.iter() {
            if !references.iter().any(|r| r == id) {
                references.push(id.to_string());
            }
        }
    }
    let from = people(m.from()).into_iter().next().unwrap_or_default();
    let subject = m.subject().unwrap_or_default().trim().to_string();
    let message_id = m.message_id().unwrap_or_default().to_string();
    let text = text_of(&m);
    let list_id = header(&m, "List-Id").unwrap_or_default();
    let auto = header(&m, "Auto-Submitted").is_some_and(|v| !v.eq_ignore_ascii_case("no"));
    let bulk = header(&m, "Precedence").is_some_and(|v| ["bulk", "list", "junk"].contains(&v.to_lowercase().as_str()));
    let local = from.email.split('@').next().unwrap_or_default().to_lowercase();
    let robot = ["noreply", "no-reply", "donotreply", "do-not-reply", "notifications", "mailer-daemon"]
        .iter()
        .any(|r| local.contains(r));
    let gitlab_project = header(&m, "X-GitLab-Project-Path");
    let gitlab_mr = header(&m, "X-GitLab-MergeRequest-IID");
    let gitlab_issue = header(&m, "X-GitLab-Issue-IID");
    // Ссылка на коммит или PR бывает только в HTML-версии письма.
    let links = format!("{text}\n{}", m.body_html(0).unwrap_or_default());
    let git = gitref::detect(&Hints {
        message_id: &message_id,
        subject: &subject,
        list_id: &list_id,
        gitlab_project: gitlab_project.as_deref(),
        gitlab_mr: gitlab_mr.as_deref(),
        gitlab_issue: gitlab_issue.as_deref(),
        from_email: &from.email,
        text: &links,
    });
    Meta {
        references,
        date: m.date().map(|d| d.to_timestamp()),
        to: people(m.to()),
        cc: people(m.cc()),
        snippet: snippet(&text),
        attachments: !attachments(&m).is_empty(),
        automated: auto || bulk || robot || !list_id.is_empty() || m.headers().contains("List-Unsubscribe"),
        git,
        message_id,
        subject,
        from,
    }
}

/// Вложения, которые стоит показывать: встроенные в HTML картинки сюда не входят.
fn attachments(m: &Mime<'_>) -> Vec<Attachment> {
    let html = m.body_html(0).unwrap_or_default();
    m.attachments()
        .enumerate()
        .filter(|(_, p)| !p.content_id().is_some_and(|id| html.contains(&format!("cid:{id}"))))
        .map(|(index, p)| {
            let name = p.attachment_name().map(str::to_string).unwrap_or_else(|| {
                let ext = p.content_type().and_then(|c| c.subtype()).unwrap_or("bin");
                format!("attachment-{}.{ext}", index + 1)
            });
            Attachment { index, size: p.decoded_len(), patch: is_patch_name(&name), name }
        })
        .collect()
}

pub fn attachment(raw: &[u8], index: usize) -> Option<(String, Vec<u8>)> {
    let m = MessageParser::default().parse(raw)?;
    let name = attachments(&m).into_iter().find(|a| a.index == index)?.name;
    let data = m.attachments().nth(index)?.decoded().into_owned();
    Some((name, data))
}

/// Имя файла без каталогов и управляющих символов: письмо не должно выбирать, куда писать.
pub fn safe_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let s: String = base.chars().filter(|c| !c.is_control() && !matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|')).collect();
    let s = s.trim().trim_start_matches('.').to_string();
    if s.is_empty() { "attachment".into() } else { s }
}

pub fn searchable(raw: &[u8]) -> (String, String) {
    let Some(m) = MessageParser::default().parse(raw) else { return Default::default() };
    let names = attachments(&m).into_iter().map(|a| a.name.to_lowercase()).collect::<Vec<_>>().join("\n");
    (text_of(&m).to_lowercase(), names)
}

pub fn body(raw: &[u8], allow_images: bool) -> Body {
    let Some(m) = MessageParser::default().parse(raw) else {
        return Body { bcc: vec![], html: None, text: String::from_utf8_lossy(raw).into_owned(), styled: false, blocked_images: 0, attachments: vec![], inline_patch: false };
    };
    let text = text_of(&m);
    // body_html(0) у текстовых писем строится из текста — такие показываем как текст.
    let has_html = m.html_body().next().is_some_and(|p| p.content_type().and_then(|c| c.subtype()).is_some_and(|s| s.eq_ignore_ascii_case("html")));
    let (html, styled, blocked_images) = match m.body_html(0).filter(|_| has_html) {
        Some(h) => {
            let mut inline: HashMap<String, String> = HashMap::new();
            for p in m.attachments() {
                let (Some(id), Some(ct)) = (p.content_id(), p.content_type()) else { continue };
                let sub = ct.subtype().unwrap_or_default().to_lowercase();
                if ct.ctype().eq_ignore_ascii_case("image") && ["png", "jpeg", "jpg", "gif", "webp"].contains(&sub.as_str()) && p.decoded_len() <= MAX_INLINE_IMAGE {
                    let data = base64::engine::general_purpose::STANDARD.encode(p.decoded());
                    inline.insert(id.to_string(), format!("data:image/{sub};base64,{data}"));
                }
            }
            let c = clean_html(&h, inline, allow_images);
            (Some(c.html), c.styled, c.blocked)
        }
        None => (None, false, 0),
    };
    Body {
        bcc: people(m.bcc()),
        inline_patch: is_inline_patch(m.subject().unwrap_or_default(), &text),
        attachments: attachments(&m),
        html,
        text,
        styled,
        blocked_images,
    }
}

pub struct Clean {
    pub html: String,
    pub styled: bool,
    pub blocked: usize,
}

const STYLE_OK: &[&str] = &[
    "color", "background-color", "background", "font-family", "font-size", "font-weight", "font-style", "line-height", "letter-spacing",
    "text-align", "text-decoration", "text-transform", "vertical-align", "white-space", "word-break", "direction",
    "margin", "margin-top", "margin-right", "margin-bottom", "margin-left", "padding", "padding-top", "padding-right",
    "padding-bottom", "padding-left", "border", "border-top", "border-right", "border-bottom", "border-left", "border-color",
    "border-style", "border-width", "border-radius", "border-collapse", "border-spacing", "width", "max-width", "min-width",
    "height", "max-height", "min-height", "display", "table-layout", "list-style-type",
    "box-sizing", "overflow-wrap", "word-spacing", "border-top-left-radius", "border-top-right-radius",
    "border-bottom-left-radius", "border-bottom-right-radius",
];

/// Оставляет только безобидные объявления: без адресов (слежка), позиционирования
/// (перекрыть интерфейс) и экранирования, которым их можно спрятать.
fn clean_style(value: &str) -> String {
    value
        .split(';')
        .filter_map(|d| {
            let (p, v) = d.split_once(':')?;
            let p = p.trim().to_lowercase();
            let v = v.trim();
            let low = v.to_lowercase();
            let functions_ok = !v.contains('(') || low.starts_with("rgb") || low.starts_with("hsl");
            let bad = v.contains(['\\', '@', '{', '}', '<', '"', '\'']) && p != "font-family"
                || v.contains(['\\', '@', '{', '}', '<'])
                || low.contains("url")
                || low.contains("expression")
                || low.contains("image");
            (STYLE_OK.contains(&p.as_str()) && functions_ok && !bad).then(|| format!("{p}: {}", v.replace('"', "'")))
        })
        .collect::<Vec<_>>()
        .join("; ")
}

/// Применяем стили из head до очистки. Внешние таблицы отключены ещё при
/// сборке. При ошибке или слишком большой рассылке оставляем inline-стили.
fn inline_styles(src: &str) -> Option<String> {
    if src.len() > 512 * 1024 || !src.as_bytes().windows(6).any(|w| w.eq_ignore_ascii_case(b"<style")) {
        return None;
    }
    let inliner = css_inline::CssInliner::options().link_tags(css_inline::TagHandling::Remove).build();
    let mut buffer = vec![0; 4 * 1024 * 1024];
    let mut out = std::io::Cursor::new(buffer.as_mut_slice());
    inliner.inline_to(src, &mut out).ok()?;
    let len = out.position() as usize;
    buffer.truncate(len);
    String::from_utf8(buffer).ok()
}

pub fn clean_html(src: &str, inline: HashMap<String, String>, allow_images: bool) -> Clean {
    let blocked = Arc::new(AtomicUsize::new(0));
    let styled = Arc::new(AtomicBool::new(false));
    let (b, s) = (blocked.clone(), styled.clone());
    let mut builder = ammonia::Builder::default();
    builder
        .add_clean_content_tags(["title"])
        .add_tags(["font", "center", "u", "s", "big"])
        .add_generic_attributes(["style", "align", "valign", "dir"])
        .add_tag_attributes("table", ["width", "height", "bgcolor", "border", "cellpadding", "cellspacing"])
        .add_tag_attributes("td", ["width", "height", "bgcolor", "colspan", "rowspan"])
        .add_tag_attributes("th", ["width", "height", "bgcolor", "colspan", "rowspan"])
        .add_tag_attributes("tr", ["bgcolor", "height"])
        .add_tag_attributes("font", ["color", "face", "size"])
        .add_tag_attributes("img", ["src", "alt", "width", "height"])
        .add_allowed_classes("div", ["gmail_quote"])
        .add_allowed_classes("blockquote", ["gmail_quote"])
        .url_schemes(HashSet::from(["http", "https", "mailto", "cid", "data"]))
        .url_relative(ammonia::UrlRelative::Deny)
        .link_rel(Some("noopener noreferrer"))
        .attribute_filter(move |element, attribute, value| {
            let low = value.trim_start().to_lowercase();
            match (element, attribute) {
                ("img", "src") => {
                    if let Some(id) = low.starts_with("cid:").then(|| &value.trim_start()[4..]) {
                        return inline.get(id).map(|d| Cow::Owned(d.clone()));
                    }
                    if ["data:image/png", "data:image/jpeg", "data:image/gif", "data:image/webp"].iter().any(|p| low.starts_with(p)) {
                        return Some(value.into());
                    }
                    if low.starts_with("http://") || low.starts_with("https://") {
                        if allow_images {
                            return Some(value.into());
                        }
                        b.fetch_add(1, Ordering::Relaxed);
                    }
                    None
                }
                (_, "href") => ["http://", "https://", "mailto:"].iter().any(|p| low.starts_with(p)).then(|| value.into()),
                // cite и прочие адреса пользы не несут
                (_, "src" | "cite" | "background") => None,
                (_, "style") => {
                    let v = clean_style(value);
                    if v.contains("color:") || v.contains("background:") {
                        s.store(true, Ordering::Relaxed);
                    }
                    (!v.is_empty()).then_some(Cow::Owned(v))
                }
                (_, "bgcolor" | "color") => {
                    s.store(true, Ordering::Relaxed);
                    Some(value.into())
                }
                _ => Some(value.into()),
            }
        });
    let expanded = inline_styles(src);
    let html = builder.clean(expanded.as_deref().unwrap_or(src)).to_string();
    Clean { html, styled: styled.load(Ordering::Relaxed), blocked: blocked.load(Ordering::Relaxed) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn clean(s: &str) -> Clean {
        clean_html(s, HashMap::new(), false)
    }

    const LETTER: &str = "Message-ID: <a1@acme.io>\r\nIn-Reply-To: <a0@acme.io>\r\nReferences: <r@acme.io> <a0@acme.io>\r\n\
From: =?utf-8?B?0JzQsNGA0LjQvdCw?= <m@acme.io>\r\nTo: Alex <alex@acme.io>, bob@acme.io\r\n\
Subject: =?utf-8?B?0J/Qu9Cw0L0=?=\r\nDate: Tue, 22 Dec 2026 14:12:00 +0300\r\n\
MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n\
--b\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nПривет!\r\n> старое\r\nСмотри патч.\r\n-- \r\nМарина\r\n\
--b\r\nContent-Type: text/x-patch; name=\"0001-fix.patch\"\r\nContent-Disposition: attachment; filename=\"0001-fix.patch\"\r\n\r\nFrom 123\r\n--b--\r\n";

    #[test]
    fn meta_of_a_letter() {
        let m = meta(LETTER.as_bytes());
        assert_eq!((m.subject.as_str(), m.from.name.as_str(), m.from.email.as_str()), ("План", "Марина", "m@acme.io"));
        assert_eq!(m.references, ["r@acme.io", "a0@acme.io"]);
        assert_eq!(m.to.len(), 2);
        assert_eq!(m.date, Some(1797937920));
        assert_eq!(m.snippet, "Привет! Смотри патч.");
        assert!(m.attachments && !m.automated && m.git.is_none());
    }

    #[test]
    fn preview_skips_box_drawing_rules_before_truncating() {
        let rule = "─".repeat(200);
        let raw = format!("Content-Type: text/plain; charset=utf-8\r\n\r\n{rule}\r\nНачало письма\r\n{rule}\r\nПродолжение\r\n-- \r\nПодпись");
        assert_eq!(meta(raw.as_bytes()).snippet, "Начало письма Продолжение");
        assert!(body(raw.as_bytes(), false).text.starts_with(&rule));
    }

    #[test]
    fn commit_link_only_in_html_is_found() {
        let raw = "From: a@acme.io\r\nMIME-Version: 1.0\r\nContent-Type: multipart/alternative; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nLGTM\r\n--b\r\nContent-Type: text/html\r\n\r\n<a href=\"https://github.com/acme/app/commit/4264499ab\">x</a>\r\n--b--\r\n";
        let m = meta(raw.as_bytes());
        assert_eq!((m.snippet.as_str(), m.git.unwrap().sha.as_deref()), ("LGTM", Some("4264499ab")));
    }

    #[test]
    fn attachment_is_extracted_and_marked_as_patch() {
        let b = body(LETTER.as_bytes(), false);
        assert_eq!(b.html, None);
        assert_eq!((b.attachments[0].name.as_str(), b.attachments[0].patch), ("0001-fix.patch", true));
        let (name, data) = attachment(LETTER.as_bytes(), 0).unwrap();
        assert_eq!((name.as_str(), data.starts_with(b"From 123")), ("0001-fix.patch", true));
    }

    /// Список строится по первым килобайтам письма: обрыв не должен ничего ломать.
    #[test]
    fn truncated_letter_still_has_meta() {
        let cut = &LETTER.as_bytes()[..LETTER.find("старое").unwrap()];
        let m = meta(cut);
        assert_eq!((m.subject.as_str(), m.snippet.as_str()), ("План", "Привет!"));
        assert_eq!(meta(b""), Meta::default());
    }

    #[test]
    fn active_content_is_removed() {
        let c = clean(
            r#"<p onclick="x()">Hi</p><script>evil()</script><style>p{position:fixed}</style><iframe src="https://e.io"></iframe>
               <a href="javascript:evil()">a</a><a href="data:text/html,x">b</a><a href="https://ok.io">c</a><form action="https://e.io"><input name="p"></form>
               <svg onload="evil()"></svg><object data="x"></object><base href="https://e.io/"><meta http-equiv="refresh" content="0">"#,
        );
        for bad in ["script", "evil", "onclick", "onload", "iframe", "javascript", "data:", "<form", "<input", "position", "<svg", "<object", "<base", "<meta"] {
            assert!(!c.html.contains(bad), "{bad} in {}", c.html);
        }
        assert!(c.html.contains(r#"href="https://ok.io""#));
    }

    #[test]
    fn document_title_does_not_leak_into_message_body() {
        let c = clean(
            "<html><head><title>Notification subject</title><style>p { color: red }</style></head>
             <body><p>Message content</p></body></html>",
        );
        assert!(!c.html.contains("Notification subject"), "{}", c.html);
        assert!(c.html.contains("Message content"), "{}", c.html);
        assert!(c.html.contains("color: red"), "{}", c.html);
    }

    #[test]
    fn styles_cannot_track_or_cover_the_app() {
        for bad in [
            "position:fixed;top:0", "background:url(https://t.io/x)", r"background:\75rl(https://t.io)", "background:image-set('https://t.io' 1x)",
            "width:expression(alert(1))", "z-index:99999", "color:var(--accent)",
        ] {
            assert_eq!(clean_style(bad), "", "{bad}");
        }
        assert_eq!(clean_style("color: #fff; position: fixed; padding:4px"), "color: #fff; padding: 4px");
        assert_eq!(clean_style("background-color: rgb(1, 2, 3)"), "background-color: rgb(1, 2, 3)");
    }

    #[test]
    fn html_only_has_readable_plain_text_and_blocked_button_keeps_link() {
        let raw = b"From: a@example.org\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>Order number 42</p><a href='https://example.org/order'><img src='https://images.example/button' width='235' height='56'></a>";
        let b = body(raw, false);
        assert!(b.text.contains("Order number 42"), "{}", b.text);
        let html = b.html.unwrap();
        assert_eq!(b.blocked_images, 1);
        assert!(html.contains("https://example.org/order") && !html.contains("images.example"));
        let allowed = body(raw, true);
        assert_eq!(allowed.blocked_images, 0);
        assert!(allowed.html.unwrap().contains("https://images.example/button"));
    }

    #[test]
    fn stylesheet_button_keeps_its_label_link_and_safe_colors() {
        let c = clean(r##"<html><head><link rel="stylesheet" href="https://tracking.example/s.css">
            <style>.cta {color:#ffffff; background-color:#2255cc; padding: 12px; position:fixed; background-image:url(https://tracking.example/p)}</style>
            </head><body><a class="cta" href="https://example.org/sign-in"><img src="https://tracking.example/button" width="235" height="56" alt="Sign in"></a>
            <img src="https://tracking.example/logo" width="300" height="44"></body></html>"##);
        assert!(c.styled && c.html.contains("#2255cc") && c.html.contains("#ffffff"), "{}", c.html);
        assert!(c.html.contains(r#"alt="Sign in""#) && c.html.contains(r#"href="https://example.org/sign-in""#));
        assert_eq!(c.blocked, 2);
        for bad in ["tracking.example", "position", "<style", "<link", "src="] {
            assert!(!c.html.contains(bad), "{bad} in {}", c.html);
        }
    }

    #[test]
    fn remote_images_wait_for_permission() {
        let src = r#"<img src="https://t.io/pixel.gif" alt="x"><img src="cid:logo"><img src="file:///etc/passwd">"#;
        let c = clean(src);
        assert!(!c.html.contains("t.io") && !c.html.contains("passwd"));
        assert_eq!(c.blocked, 1);
        let inline = HashMap::from([("logo".to_string(), "data:image/png;base64,AA==".to_string())]);
        let c = clean_html(src, inline, true);
        assert!(c.html.contains("https://t.io/pixel.gif") && c.html.contains("data:image/png;base64,AA=="));
        assert!(!c.html.contains("passwd"));
        assert_eq!(c.blocked, 0);
    }

    #[test]
    fn styled_only_when_letter_brings_colors() {
        assert!(!clean("<p style=\"margin:0\">a</p>").styled);
        assert!(clean("<p style=\"color:#000\">a</p>").styled);
        assert!(clean("<table bgcolor=\"#ffffff\"><tr><td>a</td></tr></table>").styled);
    }

    #[test]
    fn file_names_cannot_escape_the_folder() {
        assert_eq!(safe_name("../../.bashrc"), "bashrc");
        assert_eq!(safe_name("C:\\x\\отчёт.pdf"), "отчёт.pdf");
        assert_eq!(safe_name(".."), "attachment");
    }

    #[test]
    fn send_email_patch_is_recognised() {
        assert!(is_inline_patch("[PATCH 1/2] fix", "msg\n---\ndiff --git a/x b/x\n@@ -1 +1 @@\n"));
        assert!(!is_inline_patch("Re: patch", "обсудим"));
    }
}
