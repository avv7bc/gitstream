//! Имена папок IMAP: modified UTF-7 (RFC 3501 §5.1.3) ↔ обычные строки.
use base64::engine::general_purpose::{GeneralPurpose, GeneralPurposeConfig};
use base64::engine::DecodePaddingMode;
use base64::{alphabet, Engine};

fn engine() -> GeneralPurpose {
    let cfg = GeneralPurposeConfig::new()
        .with_encode_padding(false)
        .with_decode_padding_mode(DecodePaddingMode::Indifferent);
    GeneralPurpose::new(&alphabet::IMAP_MUTF7, cfg)
}

/// Битую последовательность оставляем как есть: лучше странное имя, чем потерянная папка.
pub fn decode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i + 1..];
        let Some(j) = rest.find('-') else {
            out.push('&');
            break;
        };
        let chunk = &rest[..j];
        rest = &rest[j + 1..];
        if chunk.is_empty() {
            out.push('&');
            continue;
        }
        let units = engine().decode(chunk).ok().map(|b| {
            b.as_chunks::<2>().0.iter().map(|p| u16::from_be_bytes(*p)).collect::<Vec<_>>()
        });
        match units.and_then(|u| String::from_utf16(&u).ok()) {
            Some(t) => out.push_str(&t),
            None => {
                out.push('&');
                out.push_str(chunk);
                out.push('-');
            }
        }
    }
    out.push_str(rest);
    out
}

/// Обратное преобразование нужно только тестам: папки с нелатинскими именами мы не создаём.
#[cfg(test)]
pub fn encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut wide: Vec<u8> = Vec::new();
    let flush = |wide: &mut Vec<u8>, out: &mut String| {
        if !wide.is_empty() {
            out.push('&');
            out.push_str(&engine().encode(&wide));
            out.push('-');
            wide.clear();
        }
    };
    for c in s.chars() {
        if (' '..='~').contains(&c) {
            flush(&mut wide, &mut out);
            out.push(c);
            if c == '&' {
                out.push('-');
            }
        } else {
            let mut buf = [0u16; 2];
            for u in c.encode_utf16(&mut buf) {
                wide.extend_from_slice(&u.to_be_bytes());
            }
        }
    }
    flush(&mut wide, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips() {
        for name in ["INBOX", "Отправленные", "R&D", "Проекты/日本語 mail", "😀"] {
            assert_eq!(decode(&encode(name)), name);
        }
        assert_eq!(decode("&BB4EQgQ,BEAEMAQyBDsENQQ9BD0ESwQ1-"), "Отправленные");
        assert_eq!(encode("R&D"), "R&-D");
    }

    #[test]
    fn broken_input_is_kept() {
        assert_eq!(decode("a&zz"), "a&zz");
        assert_eq!(decode("&A-x"), "&A-x");
    }
}
