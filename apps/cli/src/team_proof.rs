//! What the team key itself vouches for (nuphos/nuphos#7143), byte for byte Desktop's
//! (`apps/desktop/electron/vault/team-proof.ts`): which versions belong together, which devices
//! hold the newest one, and that an approval came from a device that holds it. Also the code a
//! waiting device shows (`team-key.ts` there).

use anyhow::{anyhow, bail, Result};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use hkdf::Hkdf;
use hmac::{Hmac, KeyInit, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// Every version's key, oldest first.
pub(crate) type TeamKeys = Vec<(u64, Vec<u8>)>;

/// The newest version a device accepted, and the hash of its key.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub(crate) struct Accepted {
    pub version: u64,
    pub hash: String,
}

/// The newest version's number and key, once every version from 1 is here.
fn newest(keys: &[(u64, Vec<u8>)]) -> Result<(u32, &[u8])> {
    let whole = keys.iter().zip(1u64..).all(|((version, key), n)| *version == n && key.len() == 32);
    match keys.last() {
        Some((version, key)) if whole => Ok((u32::try_from(*version)?, key)),
        _ => bail!("Nuphos did not return every version of the team key"),
    }
}

fn mac(keys: &[(u64, Vec<u8>)], team: &str, label: &str, data: &[&[u8]]) -> Result<Hmac<Sha256>> {
    let (version, key) = newest(keys)?;
    let mut derived = [0u8; 32];
    Hkdf::<Sha256>::new(Some(team.as_bytes()), key)
        .expand(format!("nuphos-team-key/v1 {label}").as_bytes(), &mut derived)
        .map_err(|_| anyhow!("deriving a key from the team key"))?;
    let mut mac = Hmac::<Sha256>::new_from_slice(&derived)?;
    mac.update(&version.to_be_bytes());
    for part in data {
        mac.update(part);
    }
    Ok(mac)
}

/// Ties every earlier version to the newest.
fn link(keys: &[(u64, Vec<u8>)], team: &str) -> Result<Hmac<Sha256>> {
    let before: Vec<&[u8]> = keys.iter().rev().skip(1).rev().map(|(_, key)| key.as_slice()).collect();
    mac(keys, team, "link", &before)
}

fn text(mac: Hmac<Sha256>) -> String {
    B64.encode(mac.finalize().into_bytes())
}

/// Says the device with `public` holds the newest version.
pub(crate) fn holder_of(keys: &[(u64, Vec<u8>)], team: &str, public: &[u8]) -> Result<String> {
    Ok(text(mac(keys, team, "holder", &[public])?))
}

/// Answers a new device's code: `secret` is the part of it that only the device showed.
pub(crate) fn confirm_of(keys: &[(u64, Vec<u8>)], team: &str, public: &[u8], secret: &[u8]) -> Result<String> {
    Ok(text(mac(keys, team, "confirm", &[public, secret])?))
}

/// Whether `given` is the value `mac` makes.
fn is(mac: Result<Hmac<Sha256>>, given: &str) -> bool {
    let (Ok(mac), Ok(given)) = (mac, B64.decode(given)) else { return false };
    mac.verify_slice(&given).is_ok()
}

/// Whether `proof`, made at `version`, answers the code this device showed with `secret`.
pub(crate) fn confirms(
    keys: &[(u64, Vec<u8>)],
    team: &str,
    linked: &str,
    (public, secret): (&[u8], &[u8]),
    (version, proof): (u64, &str),
) -> bool {
    let then: TeamKeys = keys.iter().filter(|(v, _)| *v <= version).cloned().collect();
    then.last().is_some_and(|(newest, _)| *newest == version)
        && is(mac(&then, team, "confirm", &[public, secret]), proof)
        && is(link(keys, team), linked)
}

fn hash_of(key: &[u8]) -> String {
    B64.encode(Sha256::digest(key))
}

/// What a device keeps once it accepted `keys`.
pub(crate) fn accepted_of(keys: &[(u64, Vec<u8>)]) -> Result<Accepted> {
    let (version, key) = newest(keys)?;
    Ok(Accepted { version: version.into(), hash: hash_of(key) })
}

/// Whether `keys` continue from what this device accepted before, and belong together.
pub(crate) fn continues(keys: &[(u64, Vec<u8>)], team: &str, linked: &str, was: &Accepted) -> bool {
    keys.iter().any(|(version, key)| *version == was.version && hash_of(key) == was.hash)
        && is(link(keys, team), linked)
}

// --- A waiting device's code, in Crockford base32 ---

const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const PRINT_BYTES: usize = 10;
/// The bytes of a device's code that only the device knows.
pub(crate) const SECRET_BYTES: usize = 5;
const CODE_CHARS: usize = (PRINT_BYTES + SECRET_BYTES) * 8 / 5;

/// What a waiting device shows: its key's fingerprint, then its secret, in groups of four.
pub(crate) fn device_code(public: &[u8], secret: &[u8]) -> String {
    let bytes = [&Sha256::digest(public)[..PRINT_BYTES], secret].concat();
    let chars: Vec<u8> = bytes
        .chunks(5)
        .flat_map(|five| {
            let bits = five.iter().fold(0u64, |bits, byte| bits << 8 | u64::from(*byte));
            (0..8).rev().map(move |n| ALPHABET[(bits >> (n * 5) & 31) as usize])
        })
        .collect();
    chars.chunks(4).map(String::from_utf8_lossy).collect::<Vec<_>>().join("-")
}

/// The secret in a typed device code, forgiving case, spaces, dashes and the usual look-alikes.
pub(crate) fn secret_in(code: &str, public: &[u8]) -> Result<Vec<u8>> {
    let digits = code
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .map(|c| match c.to_ascii_uppercase() {
            'O' => Some(0),
            'I' | 'L' => Some(1),
            c => ALPHABET.iter().position(|a| char::from(*a) == c),
        })
        .collect::<Option<Vec<usize>>>()
        .filter(|digits| digits.len() == CODE_CHARS)
        .ok_or_else(|| anyhow!("that is not a device's code: it has {CODE_CHARS} letters and digits"))?;
    let bytes: Vec<u8> = digits
        .chunks(8)
        .flat_map(|eight| {
            let bits = eight.iter().fold(0u64, |bits, digit| bits << 5 | *digit as u64);
            bits.to_be_bytes()[3..].to_vec()
        })
        .collect();
    if bytes[..PRINT_BYTES] != Sha256::digest(public)[..PRINT_BYTES] {
        bail!("that is the code of another device: nothing was approved");
    }
    Ok(bytes[PRINT_BYTES..].to_vec())
}

/// The newest version's link, as the device that makes it sends it.
#[cfg(test)]
pub(crate) fn link_of(keys: &[(u64, Vec<u8>)], team: &str) -> String {
    text(link(keys, team).unwrap())
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEAM: &str = "64b000000000000000000001";
    const SECRET: [u8; 5] = [1, 2, 3, 4, 5];
    const DEVICE: [u8; 32] = [0xd0; 32];

    fn keys(each: &[u8]) -> TeamKeys {
        (1..).zip(each).map(|(version, n)| (version, vec![*n; 32])).collect()
    }

    /// The same values as in Desktop's `team-proof.test.ts`.
    #[test]
    fn the_values_are_fixed() {
        let now = keys(&[1, 2, 3]);
        assert_eq!(link_of(&now, TEAM), "54dh4apB7qqAxL5J8arKZbwfZmgWqYshHo0xo/ijZ74=");
        assert_eq!(link_of(&keys(&[1]), TEAM), "dpgI1NAi6a+8b9EXma4p9qi9Xggm9XvIIOVr0Y1c3IA=");
        assert_eq!(holder_of(&now, TEAM, &DEVICE).unwrap(), "+d138FV5cm1gd8M4OYoFirDKVH5Ujj0hlG9Es36rmO4=");
        assert_eq!(confirm_of(&now, TEAM, &DEVICE, &SECRET).unwrap(), "cZx4lyQ2SRdIddNlw8hzZlReYNAlT+QC7tAEGA6nW1Y=");
        assert_eq!(device_code(&DEVICE, &SECRET), "2PRD-4PP1-9E5J-638F-0410-6105");
    }

    #[test]
    fn a_device_goes_on_from_the_version_it_accepted() {
        let ok = |now: &[u8], from: &[u8], linked: &[u8]| {
            continues(&keys(now), TEAM, &link_of(&keys(linked), TEAM), &accepted_of(&keys(from)).unwrap())
        };
        assert!(ok(&[1, 2, 3], &[1, 2], &[1, 2, 3]));
        assert!(ok(&[1, 2, 3], &[1, 2, 3], &[1, 2, 3]));
        assert!(!ok(&[1, 9, 3], &[1, 2], &[1, 9, 3]));
        assert!(!ok(&[1], &[1, 2], &[1]));
        assert!(!ok(&[1, 2, 3], &[1, 2], &[9, 2, 3]));
        assert!(!ok(&[1, 2, 3], &[1, 2], &[1, 2]));
    }

    #[test]
    fn an_approval_counts_for_the_code_that_was_shown_also_after_later_versions() {
        let now = keys(&[1, 2, 3]);
        let linked = link_of(&now, TEAM);
        let proof = confirm_of(&keys(&[1, 2]), TEAM, &DEVICE, &SECRET).unwrap();
        let ok = |public: &[u8], secret: &[u8], version: u64| {
            confirms(&now, TEAM, &linked, (public, secret), (version, &proof))
        };
        assert!(ok(&DEVICE, &SECRET, 2));
        assert!(!ok(&DEVICE, &[0; 5], 2));
        assert!(!ok(&[1; 32], &SECRET, 2));
        assert!(!ok(&DEVICE, &SECRET, 1));
        assert!(!ok(&DEVICE, &SECRET, 3));
        assert!(!ok(&DEVICE, &SECRET, 4));
        assert!(!confirms(&keys(&[1, 2, 4]), TEAM, &linked, (&DEVICE, &SECRET), (2, &proof)));
    }

    #[test]
    fn a_missing_version_is_refused() {
        assert!(accepted_of(&[]).is_err());
        assert!(accepted_of(&[(2, vec![2; 32])]).is_err());
        assert!(accepted_of(&[(1, vec![1; 32]), (3, vec![3; 32])]).is_err());
    }

    #[test]
    fn a_typed_code_gives_its_secret_only_for_its_own_device() {
        for code in ["2PRD-4PP1-9E5J-638F-0410-6105", "2prd 4ppl 9e5j 638f o4i0 61o5"] {
            assert_eq!(secret_in(code, &DEVICE).unwrap(), SECRET);
        }
        assert!(secret_in("2PRD-4PP1-9E5J-638F-0410-6105", &[1; 32]).is_err());
        for code in ["", "2PRD-4PP1", "2PRD-4PP1-9E5J-638F-0410-610U", "2PRD-4PP1-9E5J-638F-0410-6105-0"] {
            assert!(secret_in(code, &DEVICE).unwrap_err().to_string().contains("not a device's code"), "{code}");
        }
    }
}
