//! The envelope of an end-to-end encrypted team field (nuphos/nuphos#7146), byte for byte
//! Desktop's (`apps/desktop/electron/vault/envelope.ts`):
//! `e2e1.<keyVersion>.<base64url(salt ‖ nonce ‖ ct ‖ tag)>`, sealed with AES-256-GCM under a
//! key derived per value from the team key with HKDF-SHA256.
// Read by the encrypted conversation reader (#7148); until then only the tests use it.
#![cfg_attr(not(test), allow(dead_code))]

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use anyhow::{anyhow, bail, Result};
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64URL;
use base64::Engine;
use hkdf::Hkdf;
use rand::rngs::SysRng;
use rand::TryRng;
use sha2::Sha256;

const SALT: usize = 16;
const NONCE: usize = 12;
const TAG: usize = 16;
/// The team key's own bound on versions (`MAX_TEAM_KEY_VERSIONS` in the backend).
const MAX_VERSION: u32 = 1000;

/// Where a value lives, bound as associated data so it opens nowhere else.
pub(crate) struct Place<'a> {
    pub team_id: &'a str,
    /// `message`, `event`, `memory` or `title`.
    pub kind: &'a str,
    pub record_id: &'a str,
    pub field: &'a str,
}

fn associated(at: &Place) -> Result<String> {
    let parts = [at.team_id, at.kind, at.record_id, at.field];
    if !matches!(at.kind, "message" | "event" | "memory" | "title")
        || parts.iter().any(|p| p.is_empty() || p.contains('|'))
    {
        bail!("invalid place for an encrypted field");
    }
    Ok(format!("nuphos-e2e/v1|{}", parts.join("|")))
}

fn record_key(team_key: &[u8], salt: &[u8], kind: &str) -> Result<Aes256Gcm> {
    let mut key = [0u8; 32];
    Hkdf::<Sha256>::new(Some(salt), team_key)
        .expand(format!("nuphos-e2e/v1 {kind}").as_bytes(), &mut key)
        .map_err(|_| anyhow!("deriving a record key"))?;
    Ok(Aes256Gcm::new_from_slice(&key)?)
}

/// Whether a stored value is an envelope; anything else is legacy plaintext.
pub(crate) fn is_envelope(value: &str) -> bool {
    value
        .strip_prefix("e2e")
        .and_then(|rest| rest.split_once('.'))
        .is_some_and(|(v, _)| !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit()))
}

pub(crate) fn seal_field(team_key: &[u8], version: u32, at: &Place, plain: &str) -> Result<String> {
    if !(1..=MAX_VERSION).contains(&version) {
        bail!("invalid key version");
    }
    let aad = associated(at)?;
    let mut head = [0u8; SALT + NONCE];
    SysRng.try_fill_bytes(&mut head)?;
    let sealed = record_key(team_key, &head[..SALT], at.kind)?
        .encrypt(&Nonce::try_from(&head[SALT..])?, Payload { msg: plain.as_bytes(), aad: aad.as_bytes() })
        .map_err(|_| anyhow!("encrypting a field"))?;
    Ok(format!("e2e1.{version}.{}", B64URL.encode([head.as_slice(), &sealed].concat())))
}

/// The team key version a value was sealed under, to find the key before opening it.
pub(crate) fn key_version(value: &str) -> Result<u32> {
    let parsed = value.strip_prefix("e2e1.").and_then(|rest| rest.split_once('.')).and_then(|(v, body)| {
        let canonical = !v.starts_with('0') && v.len() <= 4 && v.bytes().all(|b| b.is_ascii_digit());
        let body_ok = !body.is_empty() && body.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
        (canonical && body_ok).then(|| v.parse::<u32>().ok()).flatten()
    });
    match parsed {
        Some(version) if version <= MAX_VERSION => Ok(version),
        _ => bail!("not an envelope this version reads"),
    }
}

/// Opens a value with the team key of its version; a legacy value comes back as it is.
pub(crate) fn open_field(team_key: impl Fn(u32) -> Result<Vec<u8>>, at: &Place, value: &str) -> Result<String> {
    if !is_envelope(value) {
        return Ok(value.to_string());
    }
    let version = key_version(value)?;
    let aad = associated(at)?;
    let body = B64URL.decode(&value[value.rfind('.').unwrap_or(0) + 1..])?;
    if body.len() < SALT + NONCE + TAG {
        bail!("the encrypted field is too short");
    }
    let plain = record_key(&team_key(version)?, &body[..SALT], at.kind)?
        .decrypt(
            &Nonce::try_from(&body[SALT..SALT + NONCE])?,
            Payload { msg: &body[SALT + NONCE..], aad: aad.as_bytes() },
        )
        .map_err(|_| anyhow!("the encrypted field does not open: it was changed or moved"))?;
    Ok(String::from_utf8(plain)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEAM_KEY: [u8; 32] = [0x55; 32];
    const AT: Place = Place { team_id: "64b5f1c2e4b0a1d2c3e4f501", kind: "message", record_id: "m-1", field: "text" };

    fn key(_: u32) -> Result<Vec<u8>> {
        Ok(TEAM_KEY.to_vec())
    }

    /// Made by Desktop (`apps/desktop/electron/vault/envelope.ts`) for the team key 0x55 x 32.
    const DESKTOP: &str = "e2e1.3.Dj6z4ydH9jjLo9HZg_G5nWi0ywV0gytNx9ht5GK6bYkOVF4BMwz22rS0UAn-E9TfxmNKDwFaAsAQ1Gaxnw";

    #[test]
    fn opens_what_desktop_sealed() {
        assert_eq!(key_version(DESKTOP).unwrap(), 3);
        assert_eq!(open_field(key, &AT, DESKTOP).unwrap(), "h\u{e9}llo, team \u{1f44b}");
    }

    #[test]
    fn a_field_round_trips_and_legacy_text_passes_through() {
        let value = seal_field(&TEAM_KEY, 1, &AT, "hi").unwrap();
        assert_eq!(B64URL.decode(&value["e2e1.1.".len()..]).unwrap().len(), 2 + SALT + NONCE + TAG);
        assert_eq!(open_field(key, &AT, &value).unwrap(), "hi");
        assert_eq!(open_field(key, &AT, "plain words").unwrap(), "plain words");
    }

    #[test]
    fn a_value_moved_changed_or_from_a_later_format_does_not_open() {
        let value = seal_field(&TEAM_KEY, 1, &AT, "hi").unwrap();
        for at in [
            Place { team_id: "64b5f1c2e4b0a1d2c3e4f502", ..AT },
            Place { kind: "memory", ..AT },
            Place { record_id: "m-2", ..AT },
            Place { field: "title", ..AT },
        ] {
            assert!(open_field(key, &at, &value).is_err());
        }
        assert!(open_field(|_| Ok(vec![0x66; 32]), &AT, &value).is_err());
        assert!(open_field(key, &AT, &value[..value.len() - 4]).is_err());
        // Only the unused low bits of the last character differ ("w" is 110000, "x" 110001).
        let stray_bits = format!("{}x", &DESKTOP[..DESKTOP.len() - 1]);
        for bad in ["e2e2.1.AAAA", "e2e1.01.AAAA", "e2e1.1001.AAAA", "e2e1.1.AA=A", "e2e1.1.AAAA", stray_bits.as_str()]
        {
            assert!(open_field(key, &AT, bad).is_err(), "{bad}");
        }
        assert!(seal_field(&TEAM_KEY, 0, &AT, "hi").is_err());
        assert!(seal_field(&TEAM_KEY, 1, &Place { kind: "foo", ..AT }, "hi").is_err());
        assert!(seal_field(&TEAM_KEY, 1, &Place { record_id: "a|b", ..AT }, "hi").is_err());
    }
}
