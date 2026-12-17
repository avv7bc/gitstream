use mail_parser::{Message, MessageParser};
use serde_json::{json, Value};

pub fn filename(name: Option<&str>) -> String {
    let clean: String = name
        .unwrap_or_default()
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or_default()
        .chars()
        .filter(|c| {
            !c.is_control()
                && !matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        .take(150)
        .collect();
    let name = clean.trim_matches(['.', ' ']);
    if name.is_empty() {
        "attachment.bin".into()
    } else {
        name.into()
    }
}

pub fn header(raw: &[u8], text: &[u8]) -> Value {
    let parser = MessageParser::default();
    let parsed = parser.parse_headers(raw);
    let from = parsed.as_ref().and_then(|m| m.from()?.first());
    let email = from.as_ref().and_then(|f| f.address()).unwrap_or_default();
    let sender = from.as_ref().and_then(|f| f.name()).unwrap_or(email);
    let subject = parsed
        .as_ref()
        .and_then(|m| m.subject())
        .unwrap_or_default();
    let date = parsed
        .as_ref()
        .and_then(|m| m.date())
        .map(|d| d.to_timestamp());
    let mut sample = raw.to_vec();
    sample.extend_from_slice(text);
    let snippet = parser
        .parse(&sample)
        .and_then(|m| {
            m.body_text(0)
                .map(|s| s.split_whitespace().collect::<Vec<_>>().join(" "))
        })
        .unwrap_or_default();
    json!({"sender":sender,"email":email,"subject":subject,"date":date,"preview":snippet.chars().take(175).collect::<String>()})
}

pub fn content(mail: &Message<'_>) -> Value {
    let files = mail
        .attachments()
        .map(|p| json!({"name":filename(p.attachment_name()),"size":p.decoded_len()}))
        .collect::<Vec<_>>();
    let html = mail
        .html_body()
        .find(|p| p.is_content_type("text", "html"))
        .and_then(|p| p.html_utf8().map(|v| v.into_owned()));
    let to = mail
        .to()
        .and_then(|t| t.first())
        .and_then(|a| a.address())
        .unwrap_or_default();
    json!({"text":mail.body_text(0).unwrap_or_default(),"html":html,"files":files,"to":to})
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parses_html_and_mime_attachment_without_paths() {
        let raw=b"From: Anna <a@example.org>\r\nContent-Type: multipart/mixed; boundary=X\r\n\r\n--X\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<b>Hello</b>\r\n--X\r\nContent-Disposition: attachment; filename=\"../test.txt\"\r\nContent-Transfer-Encoding: base64\r\nContent-Type: text/plain\r\n\r\nYWJj\r\n--X--\r\n";
        let msg = MessageParser::default().parse(raw).unwrap();
        let data = content(&msg);
        assert_eq!(data["files"][0]["name"], "test.txt");
        assert_eq!(data["files"][0]["size"], 3);
        assert_eq!(data["html"], "<b>Hello</b>");
        assert_eq!(filename(Some("..\\..\\..")), "attachment.bin");
    }
}
