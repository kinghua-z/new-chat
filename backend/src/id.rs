use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use rand::{Rng, RngCore};
use uuid::Uuid;

/// Global unique id with a readable type prefix, e.g. `hum_` + uuid.
pub fn new_id(prefix: &str) -> String {
    let u = Uuid::new_v4().simple().to_string();
    format!("{prefix}_{u}")
}

/// Human-friendly pairing code, e.g. `MNHF-JTW9`.
/// Alphabet excludes ambiguous chars (0/O/1/I).
const PAIRING_ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

pub fn pairing_code() -> String {
    let mut rng = rand::thread_rng();
    let mut s = String::with_capacity(9);
    for i in 0..8 {
        if i == 4 {
            s.push('-');
        }
        let idx = rng.gen_range(0..PAIRING_ALPHABET.len());
        s.push(PAIRING_ALPHABET[idx] as char);
    }
    s
}

/// URL-safe opaque token (for invite links, refresh tokens, personal links).
pub fn new_token() -> String {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_id_has_prefix_and_suffix() {
        let id = new_id("hum");
        assert!(id.starts_with("hum_"));
        assert!(id.len() > "hum_".len() + 20);
    }

    #[test]
    fn pairing_code_format() {
        let code = pairing_code();
        assert_eq!(code.len(), 9);
        assert_eq!(code.as_bytes()[4], b'-');
        for (i, c) in code.bytes().enumerate() {
            if i == 4 {
                continue;
            }
            assert!(PAIRING_ALPHABET.contains(&c));
        }
    }

    #[test]
    fn token_is_url_safe() {
        let t = new_token();
        assert!(!t.is_empty());
        assert!(t.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
    }
}
