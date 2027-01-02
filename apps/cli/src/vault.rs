//! `nuphos vault`: the user's secrets, encrypted on their own devices. Each
//! device holds an X25519 key in the OS credential store. An item is sealed
//! with a random AES-256-GCM key, and that key is wrapped with HPKE (RFC 9180)
//! for each enrolled device the item is shared with, so Nuphos keeps only
//! ciphertext.

use std::io::{IsTerminal, Read, Write};

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use anyhow::{anyhow, bail, Context, Result};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use hpke::aead::AesGcm256;
use hpke::kdf::HkdfSha256;
use hpke::kem::X25519HkdfSha256;
use hpke::{Deserializable, Kem, OpModeR, OpModeS, Serializable};
use rand::rngs::SysRng;
use rand::TryRng;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use crate::cli::Ctx;
use crate::config;
use crate::render::clean;
use crate::secret;
use crate::step_up::step_up;
use crate::team_proof::{self, Accepted, TeamKeys, SECRET_BYTES};

type PrivateKey = <X25519HkdfSha256 as Kem>::PrivateKey;
type PublicKey = <X25519HkdfSha256 as Kem>::PublicKey;

const SERVICE: &str = "ai.nuphos.vault.device";
const WRAP_INFO: &[u8] = b"nuphos-vault/v1 item-key";
const ITEM_AAD: &str = "nuphos-vault/v1 item:";
/// An item is a secret, not a file.
const MAX_VALUE: usize = 64 * 1024;

/// This device's enrollment: its id at Nuphos, its private key, the devices trusted on it,
/// and what it keeps of each team.
struct Device {
    id: String,
    key: PrivateKey,
    /// The public keys the person compared here, by device id: items are sealed only to these.
    trusted: Map<String, Value>,
    /// `TeamMemory` by team id.
    teams: Map<String, Value>,
}

impl Device {
    fn new(id: String, key: PrivateKey) -> Self {
        Device { id, key, trusted: Map::new(), teams: Map::new() }
    }

    /// The public half of the key this device holds, never the one the backend lists.
    fn public(&self) -> Vec<u8> {
        X25519HkdfSha256::sk_to_pk(&self.key).to_bytes().to_vec()
    }

    /// Whether `listed` is this device, or has the key the person compared here.
    fn trusts(&self, listed: &Value) -> bool {
        let id = listed["id"].as_str().unwrap_or_default();
        id == self.id || self.trusted.get(id).is_some_and(|key| key == &listed["publicKey"])
    }

    /// `listed` as this device sees it: itself under the key it holds, and one whose key was not
    /// compared here as `unconfirmed`, which gets nothing from here until `approve`.
    fn sees(&self, listed: &Value) -> Result<Value> {
        let mut seen = listed.clone();
        if listed["id"] == self.id.as_str() {
            seen["publicKey"] = B64.encode(self.public()).into();
            if seen["publicKey"] != listed["publicKey"] {
                eprintln!("Nuphos lists another key for this device. Compare the fingerprint shown here, and approve no other.");
            }
        } else if listed["state"] == "enrolled" && !self.trusts(listed) {
            seen["state"] = "unconfirmed".into();
        }
        with_fingerprint(seen)
    }

    /// The key to seal to `listed` with: this device's own comes from the key it holds.
    fn key_for(&self, listed: &Value) -> Result<PublicKey> {
        let id = listed["id"].as_str().unwrap_or_default();
        if id == self.id {
            return Ok(X25519HkdfSha256::sk_to_pk(&self.key));
        }
        if !self.trusts(listed) {
            let name = clean(listed["name"].as_str().unwrap_or_default());
            bail!("compare the fingerprint of {name} first: run `nuphos vault approve {}`", clean(id));
        }
        public_key_of(listed)
    }
}

/// Tests keep the key in a file, never in the real credential store.
fn in_store() -> bool {
    !cfg!(test) && secret::enabled()
}

/// The credential store, or a 0600 file beside `cli.yaml` without one.
/// `user` comes from the backend, so it must stay one plain file name.
fn device_file(user: &str) -> Result<std::path::PathBuf> {
    if user.is_empty() || !user.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        bail!("Nuphos returned an unexpected user id");
    }
    Ok(config::session_path().with_file_name(format!("vault-{user}.json")))
}

fn load_device(user: &str) -> Result<Option<Device>> {
    let text =
        if in_store() { secret::imp::get(SERVICE, user)? } else { std::fs::read_to_string(device_file(user)?).ok() };
    let Some(text) = text else { return Ok(None) };
    let saved: Value = serde_json::from_str(&text).context("reading this device's vault key")?;
    let key = B64.decode(saved["privateKey"].as_str().unwrap_or_default())?;
    let key = PrivateKey::from_bytes(&key).map_err(|_| anyhow!("this device's vault key is damaged"))?;
    let id = saved["deviceId"].as_str().unwrap_or_default().to_string();
    let map = |field: &str| saved[field].as_object().cloned().unwrap_or_default();
    Ok(Some(Device { id, key, trusted: map("trusted"), teams: map("teams") }))
}

fn save_device(user: &str, device: &Device) -> Result<()> {
    let key = B64.encode(device.key.to_bytes());
    let text = json!({ "deviceId": device.id, "privateKey": key, "trusted": device.trusted, "teams": device.teams })
        .to_string();
    if in_store() {
        secret::imp::set(SERVICE, user, &text)
    } else {
        config::write_private(&device_file(user)?, text.as_bytes())
    }
}

/// Held while the record is read, changed and saved, so two commands at once keep both changes.
fn lock(user: &str) -> Result<std::fs::File> {
    let path = device_file(user)?.with_extension("lock");
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let file = std::fs::OpenOptions::new().create(true).append(true).open(path)?;
    match file.lock() {
        Err(e) if e.kind() != std::io::ErrorKind::Unsupported => Err(e.into()),
        _ => Ok(file),
    }
}

/// Changes this device's record, and saves what changed, also when `change` fails.
fn change_device<T>(user: &str, change: impl FnOnce(&mut Device) -> Result<T>) -> Result<T> {
    let _lock = lock(user)?;
    let mut now = load_device(user)?.ok_or_else(|| anyhow!("this device is no longer in your vault"))?;
    let was = (now.trusted.clone(), now.teams.clone());
    let result = change(&mut now);
    if was != (now.trusted.clone(), now.teams.clone()) {
        save_device(user, &now)?;
    }
    result
}

/// The vault's devices. A confirmed one that is gone has to be compared again if it comes back.
async fn listed_devices(ctx: &Ctx) -> Result<Vec<Value>> {
    let devices = ctx.api.vault_devices().await?;
    let listed = |id: &String| devices.iter().any(|d| d["id"] == id.as_str());
    if load_device(&ctx.me_id)?.is_some_and(|mine| !mine.trusted.keys().all(listed)) {
        change_device(&ctx.me_id, |now| {
            now.trusted.retain(|id, _| listed(id));
            Ok(())
        })?;
    }
    Ok(devices)
}

fn forget_device(user: &str) -> Result<()> {
    let _lock = lock(user)?;
    if in_store() {
        secret::imp::delete(SERVICE, user)
    } else {
        match std::fs::remove_file(device_file(user)?) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
            _ => Ok(()),
        }
    }
}

fn enrolled_device(ctx: &Ctx) -> Result<Device> {
    load_device(&ctx.me_id)?.ok_or_else(|| anyhow!("this device is not in your vault: run `nuphos vault enroll`"))
}

/// What a person compares on both screens before approving a device.
pub(crate) fn fingerprint(public_key: &[u8]) -> String {
    let digest = Sha256::digest(public_key);
    digest[..10].chunks(2).map(|pair| format!("{:02X}{:02X}", pair[0], pair[1])).collect::<Vec<_>>().join("-")
}

/// `device` with the fingerprint of its `publicKey`.
fn with_fingerprint(mut device: Value) -> Result<Value> {
    device["fingerprint"] = fingerprint(&B64.decode(device["publicKey"].as_str().unwrap_or_default())?).into();
    Ok(device)
}

fn public_key_of(device: &Value) -> Result<PublicKey> {
    let bytes = B64.decode(device["publicKey"].as_str().unwrap_or_default())?;
    PublicKey::from_bytes(&bytes).map_err(|_| anyhow!("device {} has an invalid public key", device["id"]))
}

/// Wraps an item key for one device; the item name is bound as associated data.
pub(crate) fn wrap(item_key: &[u8], name: &str, to: &PublicKey) -> Result<String> {
    let (encapped, sealed) = hpke::single_shot_seal::<AesGcm256, HkdfSha256, X25519HkdfSha256>(
        &OpModeS::Base,
        to,
        WRAP_INFO,
        item_key,
        name.as_bytes(),
    )
    .map_err(|e| anyhow!("wrapping the item key: {e}"))?;
    Ok(B64.encode([encapped.to_bytes().as_slice(), &sealed].concat()))
}

pub(crate) fn unwrap(wrapped: &str, name: &str, key: &PrivateKey) -> Result<Vec<u8>> {
    let bytes = B64.decode(wrapped)?;
    let split = <X25519HkdfSha256 as Kem>::EncappedKey::size();
    if bytes.len() <= split {
        bail!("the wrapped key of {} is too short", clean(name));
    }
    let encapped = <X25519HkdfSha256 as Kem>::EncappedKey::from_bytes(&bytes[..split])
        .map_err(|_| anyhow!("the wrapped key of {} is damaged", clean(name)))?;
    hpke::single_shot_open::<AesGcm256, HkdfSha256, X25519HkdfSha256>(
        &OpModeR::Base,
        key,
        &encapped,
        WRAP_INFO,
        &bytes[split..],
        name.as_bytes(),
    )
    .map_err(|_| anyhow!("this device cannot open the key of {}", clean(name)))
}

pub(crate) fn seal(item_key: &[u8], name: &str, value: &[u8]) -> Result<String> {
    let mut nonce = [0u8; 12];
    SysRng.try_fill_bytes(&mut nonce)?;
    let aad = format!("{ITEM_AAD}{name}");
    let sealed = Aes256Gcm::new_from_slice(item_key)?
        .encrypt(&Nonce::from(nonce), Payload { msg: value, aad: aad.as_bytes() })
        .map_err(|_| anyhow!("encrypting {}", clean(name)))?;
    Ok(B64.encode([nonce.as_slice(), &sealed].concat()))
}

pub(crate) fn open(item_key: &[u8], name: &str, ciphertext: &str) -> Result<Vec<u8>> {
    let bytes = B64.decode(ciphertext)?;
    if bytes.len() < 12 {
        bail!("the ciphertext of {} is too short", clean(name));
    }
    let aad = format!("{ITEM_AAD}{name}");
    Aes256Gcm::new_from_slice(item_key)?
        .decrypt(&Nonce::try_from(&bytes[..12])?, Payload { msg: &bytes[12..], aad: aad.as_bytes() })
        .map_err(|_| anyhow!("{} does not decrypt: it was changed or sealed for another name", clean(name)))
}

/// The backend's rule, checked here so a name never changes the URL path.
pub(crate) fn check_name(name: &str) -> Result<&str> {
    let mut chars = name.chars();
    let first = chars.next().is_some_and(|c| c.is_ascii_alphanumeric());
    if !first || name.len() > 128 || !chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-')) {
        bail!("an item name is up to 128 letters, digits, `.`, `_` or `-`, starting with a letter or digit");
    }
    Ok(name)
}

/// The item's key, unwrapped with this device's key.
fn item_key(item: &Value, name: &str, device: &Device) -> Result<Vec<u8>> {
    let keys = item["keys"].as_array().cloned().unwrap_or_default();
    let mine = keys
        .iter()
        .find(|k| k["deviceId"].as_str() == Some(device.id.as_str()))
        .ok_or_else(|| anyhow!("{} is not shared with this device", clean(name)))?;
    unwrap(mine["wrapped"].as_str().unwrap_or_default(), name, &device.key)
}

fn hostname() -> String {
    std::env::var("HOSTNAME")
        .ok()
        .or_else(|| std::fs::read_to_string("/etc/hostname").ok())
        .map(|h| h.trim().to_string())
        .filter(|h| !h.is_empty())
        .unwrap_or_else(|| "this device".to_string())
}

/// `nuphos vault enroll`: add this device. The first device is trusted on
/// first use; any later one waits for an enrolled device to approve it.
pub async fn enroll(ctx: &Ctx, name: Option<String>) -> Result<()> {
    let devices = ctx.api.vault_devices().await?;
    if let Some(device) = load_device(&ctx.me_id)? {
        if let Some(known) = devices.iter().find(|d| d["id"].as_str() == Some(device.id.as_str())) {
            return print_enrolled(ctx, &device.sees(known)?);
        }
        // Removed from the vault elsewhere: start over with a new key.
        forget_device(&ctx.me_id)?;
    }
    let (key, public) = X25519HkdfSha256::gen_keypair();
    let added = ctx.api.vault_add_device(&name.unwrap_or_else(hostname), &B64.encode(public.to_bytes())).await?;
    let id = added["id"].as_str().ok_or_else(|| anyhow!("Nuphos did not return a device id"))?.to_string();
    let device = Device::new(id, key);
    save_device(&ctx.me_id, &device)?;
    print_enrolled(ctx, &device.sees(&added)?)
}

/// `device` comes from `Device::sees`: the fingerprint is of the key this device holds, so a
/// swapped key cannot show a matching one.
fn print_enrolled(ctx: &Ctx, device: &Value) -> Result<()> {
    if ctx.json {
        ctx.print_json(device);
        return Ok(());
    }
    let print = device["fingerprint"].as_str().unwrap_or_default();
    let id = device["id"].as_str().unwrap_or_default();
    if device["state"] == "enrolled" {
        println!("This device is in your vault ({id}). Its fingerprint is {print}.");
    } else {
        println!("This device waits for approval. On a device already in your vault, run:");
        println!("  nuphos vault approve {id}");
        println!("and check that it shows the fingerprint {print}.");
    }
    Ok(())
}

/// `nuphos vault devices`
pub async fn devices(ctx: &Ctx) -> Result<()> {
    let devices = listed_devices(ctx).await?;
    let mine = load_device(&ctx.me_id)?;
    let seen = seen_devices(mine.as_ref(), &devices)?;
    if ctx.json {
        ctx.print_json(&Value::Array(seen));
        return Ok(());
    }
    if seen.is_empty() {
        println!("No devices: run `nuphos vault enroll`.");
    }
    for d in &seen {
        let [id, state, print, name] =
            ["id", "state", "fingerprint", "name"].map(|f| d[f].as_str().unwrap_or_default());
        crate::cli::row(mine.as_ref().is_some_and(|m| m.id == id), &[id, state, print, name]);
    }
    Ok(())
}

/// The listed devices as this one sees them, or as listed when it has no key here.
fn seen_devices(mine: Option<&Device>, devices: &[Value]) -> Result<Vec<Value>> {
    devices.iter().map(|d| mine.map_or_else(|| with_fingerprint(d.clone()), |m| m.sees(d))).collect()
}

/// `nuphos vault approve DEVICE`: once the person confirms its fingerprint
/// matches the one it showed, trusts its key, and enrolls it if it is pending. It wraps
/// nothing: the device gets items as they are shared with it (nuphos/nuphos#5088).
pub async fn approve(ctx: &Ctx, wanted: &str, yes: bool) -> Result<()> {
    enrolled_device(ctx)?;
    let devices = listed_devices(ctx).await?;
    let target = devices
        .iter()
        .find(|d| d["id"].as_str() == Some(wanted))
        .ok_or_else(|| anyhow!("no device {} in your vault", clean(wanted)))?;
    let public = public_key_of(target)?;
    confirm(
        &format!(
            "Approve {} with fingerprint {}? It will read only the items you share with it.",
            clean(target["name"].as_str().unwrap_or_default()),
            fingerprint(&public.to_bytes())
        ),
        yes,
    )?;
    let approved = match target["state"] == "pending" {
        true => step_up(&ctx.api, || ctx.api.vault_approve_device(wanted)).await?,
        false => target.clone(),
    };
    change_device(&ctx.me_id, |now| {
        now.trusted.insert(wanted.into(), target["publicKey"].clone());
        Ok(())
    })?;
    if ctx.json {
        ctx.print_json(&approved);
    } else {
        println!("Approved {}. Share items with it from Desktop.", clean(wanted));
    }
    Ok(())
}

/// Asks before an approval, unless `--yes`; only a terminal can answer.
fn confirm(question: &str, yes: bool) -> Result<()> {
    if yes {
        return Ok(());
    }
    if !std::io::stdin().is_terminal() {
        bail!("confirm the fingerprint from a terminal, or pass --yes");
    }
    eprint!("{question} [y/N] ");
    std::io::stderr().flush()?;
    let mut answer = String::new();
    std::io::stdin().read_line(&mut answer)?;
    if !matches!(answer.trim(), "y" | "Y" | "yes") {
        bail!("not approved");
    }
    Ok(())
}

/// `nuphos vault remove-device DEVICE`. Items are not re-keyed: a removed
/// device that kept a copy of a key can still open that copy.
pub async fn remove_device(ctx: &Ctx, wanted: &str) -> Result<()> {
    ctx.api.vault_remove_device(wanted).await?;
    match load_device(&ctx.me_id)? {
        Some(device) if device.id == wanted => forget_device(&ctx.me_id)?,
        Some(_) => change_device(&ctx.me_id, |now| {
            now.trusted.remove(wanted);
            Ok(())
        })?,
        None => {}
    }
    if !ctx.json {
        println!("Removed {} from your vault.", clean(wanted));
    }
    Ok(())
}

/// Whether a listed item is shared with the device `id`.
fn shared_with(listed: &Value, id: &str) -> bool {
    listed["deviceIds"].as_array().is_some_and(|ids| ids.iter().any(|d| d.as_str() == Some(id)))
}

/// The devices `set` wraps a value for: the ones the item is shared with now,
/// or for a new item the device saving it.
fn recipients<'a>(devices: &'a [Value], existing: Option<&Value>, mine: &str) -> Vec<&'a Value> {
    devices
        .iter()
        .filter(|d| d["state"] == "enrolled")
        .filter(|d| {
            let id = d["id"].as_str().unwrap_or_default();
            existing.map_or(id == mine, |item| shared_with(item, id))
        })
        .collect()
}

/// `nuphos vault set NAME`: the value comes from stdin, so it stays out of
/// the shell history. A new value gets a new key: also how a secret is rotated.
pub async fn set(ctx: &Ctx, name: &str) -> Result<()> {
    let name = check_name(name)?;
    enrolled_device(ctx)?;
    let mut value = Vec::new();
    std::io::stdin().take(MAX_VALUE as u64 + 1).read_to_end(&mut value)?;
    if value.len() > MAX_VALUE {
        bail!("a vault item holds at most {} KiB", MAX_VALUE / 1024);
    }
    save(ctx, name, &value).await
}

async fn save(ctx: &Ctx, name: &str, value: &[u8]) -> Result<()> {
    let mut item_key = [0u8; 32];
    SysRng.try_fill_bytes(&mut item_key)?;
    let devices = listed_devices(ctx).await?;
    let device = enrolled_device(ctx)?;
    let listed = ctx.api.vault_items().await?;
    let existing = listed.iter().find(|i| i["name"].as_str() == Some(name));
    let mut keys = Vec::new();
    for d in recipients(&devices, existing, &device.id) {
        keys.push(json!({ "deviceId": d["id"], "wrapped": wrap(&item_key, name, &device.key_for(d)?)? }));
    }
    let ciphertext = seal(&item_key, name, value)?;
    let seen = existing.and_then(|i| i["updatedAt"].as_str());
    ctx.api.vault_put_item(name, &ciphertext, &keys, seen).await?;
    if !ctx.json {
        println!("Saved {} for {} device(s).", clean(name), keys.len());
    }
    Ok(())
}

/// `nuphos vault get NAME`: prints the value as it was stored.
pub async fn get(ctx: &Ctx, name: &str) -> Result<()> {
    let name = check_name(name)?;
    let device = enrolled_device(ctx)?;
    let item = ctx.api.vault_item(name).await?;
    let value = open(&item_key(&item, name, &device)?, name, item["ciphertext"].as_str().unwrap_or_default())?;
    std::io::stdout().write_all(&value)?;
    Ok(())
}

/// `nuphos vault keygen --user USER`: run on a computer that its manager adds
/// to their vault from Desktop (nuphos/nuphos#5016). Prints the public key
/// only; the private key stays here, as `enroll` keeps it. A key already made
/// for that vault is reused, and an enrolled one is never replaced.
pub fn keygen(user: &str) -> Result<()> {
    let _lock = lock(user)?;
    let (key, made) = computer_key(load_device(user)?)?;
    if made {
        save_device(user, &Device::new(String::new(), key.clone()))?;
    }
    println!("{}", B64.encode(X25519HkdfSha256::sk_to_pk(&key).to_bytes()));
    Ok(())
}

/// `nuphos vault fingerprint`, on a computer: of the key `keygen` kept here, to compare when
/// approving it. Made here, so it needs no answer from Nuphos.
pub fn fingerprint_on_computer(user: Option<String>) -> Result<()> {
    println!("{}", fingerprint(&computer_device(&or_owner(user)?)?.public()));
    Ok(())
}

/// Whose vault is meant on this computer: its owner's unless `user` names another.
fn or_owner(user: Option<String>) -> Result<String> {
    user.map_or_else(|| computer_api().map(|(_, owner)| owner), Ok)
}

/// The key `keygen` offers, and whether it is new: one not yet approved is
/// offered again, and an enrolled one is never replaced.
fn computer_key(saved: Option<Device>) -> Result<(PrivateKey, bool)> {
    match saved {
        Some(device) if !device.id.is_empty() => bail!("this computer is already in that vault"),
        Some(device) => Ok((device.key, false)),
        None => Ok((X25519HkdfSha256::gen_keypair().0, true)),
    }
}

/// `nuphos vault get NAME --computer`: reads with this computer's own device
/// credential, so it needs no sign-in, and only once it was approved.
pub async fn get_on_computer(name: &str, user: Option<String>) -> Result<()> {
    let name = check_name(name)?;
    let (api, owner) = computer_api()?;
    let user = user.unwrap_or(owner);
    let device = computer_device(&user)?;
    let found = api.vault_computer_item(name, &user).await?;
    std::io::stdout().write_all(&open_computer_item(&found, name, device.key)?)?;
    Ok(())
}

/// Nuphos as this computer, with its own device credential, and the computer's owner.
fn computer_api() -> Result<(crate::api::Api, String)> {
    let path = crate::agent::agent_home()?.join("device-credential.json");
    let text = std::fs::read_to_string(&path).context("this computer has no device credential")?;
    let credential: Value = serde_json::from_str(&text).context("reading this computer's device credential")?;
    let field = |key: &str| credential[key].as_str().unwrap_or_default().to_string();
    Ok((crate::api::Api::new(field("apiUrl"), field("credential")), field("userId")))
}

/// The key `keygen` kept on this computer for `user`'s vault.
fn computer_device(user: &str) -> Result<Device> {
    load_device(user)?.ok_or_else(|| anyhow!("this computer has no vault key: add it to the vault from Desktop"))
}

/// `nuphos vault team keys --team TEAM`, on a computer: every version of the team key it was
/// approved for, read with its device credential. `nuphos agent` opens and seals an encrypted
/// team's turns with them (nuphos/nuphos#7150). Prints `[{ version, key }]`, oldest first.
pub async fn team_keys_on_computer(team: &str) -> Result<()> {
    let (api, _) = computer_api()?;
    let found = api.vault_computer_team_key(team).await?;
    let user = found["userId"].as_str().unwrap_or_default();
    let id = found["deviceId"].as_str().unwrap_or_default().to_string();
    let keys = team_keys(user, &found, team, &Device { id, ..computer_device(user)? })?;
    let keys = keys.into_iter().map(|(version, key)| json!({ "version": version, "key": B64.encode(key) }));
    println!("{}", Value::from_iter(keys));
    Ok(())
}

/// `nuphos vault team code --team TEAM`, on a computer: the code an administrator types to
/// approve it. Made here, so it needs no answer from Nuphos.
pub fn team_code_on_computer(team: &str, user: Option<String>) -> Result<()> {
    // A name would give a code nothing answers: without signing in, it cannot become an id.
    if team.len() != 24 || !team.bytes().all(|b| b.is_ascii_hexdigit()) {
        bail!("--team takes the team's id here: copy the command from Settings \u{2192} Encryption");
    }
    let user = or_owner(user)?;
    println!("{}", own_code(&user, team, &computer_device(&user)?)?);
    Ok(())
}

/// The value from `GET /vault/computer/items/NAME`: the key wrapped for the
/// approved device linked to this computer, opened with the key `keygen` kept.
fn open_computer_item(found: &Value, name: &str, key: PrivateKey) -> Result<Vec<u8>> {
    let device = Device::new(found["deviceId"].as_str().unwrap_or_default().to_string(), key);
    let item = &found["item"];
    open(&item_key(item, name, &device)?, name, item["ciphertext"].as_str().unwrap_or_default())
}

/// `nuphos vault list`
pub async fn list(ctx: &Ctx) -> Result<()> {
    let items = ctx.api.vault_items().await?;
    if ctx.json {
        ctx.print_json(&Value::Array(items));
        return Ok(());
    }
    if items.is_empty() {
        println!("Your vault is empty.");
    }
    for item in &items {
        crate::cli::row(
            false,
            &[item["name"].as_str().unwrap_or_default(), item["updatedAt"].as_str().unwrap_or_default()],
        );
    }
    Ok(())
}

/// `nuphos vault rm NAME`
pub async fn remove(ctx: &Ctx, name: &str) -> Result<()> {
    let name = check_name(name)?;
    ctx.api.vault_delete_item(name).await?;
    if !ctx.json {
        println!("Deleted {}.", clean(name));
    }
    Ok(())
}

// --- The team key of an end-to-end encrypted team (nuphos/nuphos#7145) ---

/// A team key is wrapped as an item key is, bound to its team and version in place of an item
/// name. `check_name` refuses `|`, so a team key and an item key never open as each other.
fn team_bound(team: &str, version: u64) -> String {
    format!("nuphos-team-key/v1|{team}|{version}")
}

/// This device's entry among the team key's recipients, once it asked for the key.
fn own_recipient<'a>(state: &'a Value, device: &str) -> Option<&'a Value> {
    state["recipients"].as_array()?.iter().find(|r| r["deviceId"].as_str() == Some(device))
}

/// Every version of the team key, oldest first, opened with this device's key and not checked yet.
fn open_team_keys(state: &Value, team: &str, own: &Value, device: &Device) -> Result<TeamKeys> {
    let mine = own["id"].as_str();
    let mut keys = Vec::new();
    for v in state["versions"].as_array().into_iter().flatten() {
        let version = v["version"].as_u64().ok_or_else(|| anyhow!("Nuphos returned a team key without a version"))?;
        let wrapped = v["wraps"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|w| w["recipientId"].as_str() == mine)
            .and_then(|w| w["wrapped"].as_str())
            .ok_or_else(|| anyhow!("version {version} of the team key is not wrapped for this device"))?;
        keys.push((version, unwrap(wrapped, &team_bound(team, version), &device.key)?));
    }
    Ok(keys)
}

/// What a device keeps of a team next to its private key (nuphos/nuphos#7143): the version it
/// accepted last, and while it waits for an approval, the secret in the code it shows.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
struct TeamMemory {
    #[serde(skip_serializing_if = "Option::is_none")]
    accepted: Option<Accepted>,
    #[serde(skip_serializing_if = "Option::is_none")]
    secret: Option<String>,
}

/// Runs `change` on what this device keeps of a team, and saves what it changed, also when it fails.
fn with_memory<T>(
    user: &str,
    device: &Device,
    team: &str,
    change: impl FnOnce(&mut TeamMemory) -> Result<T>,
) -> Result<T> {
    change_device(user, |now| {
        if now.key.to_bytes() != device.key.to_bytes() {
            bail!("this device is no longer in your vault");
        }
        let was: TeamMemory = match now.teams.get(team) {
            Some(kept) => TeamMemory::deserialize(kept).context("reading what this device keeps of the team key")?,
            None => TeamMemory::default(),
        };
        let mut memory = was.clone();
        let result = change(&mut memory);
        if memory != was {
            now.teams.insert(team.into(), serde_json::to_value(memory)?);
        }
        result
    })
}

/// Every version of the team key, oldest first, opened and checked by this device.
fn team_keys(user: &str, state: &Value, team: &str, device: &Device) -> Result<TeamKeys> {
    with_memory(user, device, team, |memory| accept_team_keys(memory, state, team, device))
}

/// Takes the keys this device opens when they continue from what it accepted before, or come with
/// the answer to its own code. It then remembers them instead.
fn accept_team_keys(memory: &mut TeamMemory, state: &Value, team: &str, device: &Device) -> Result<TeamKeys> {
    let own = own_recipient(state, &device.id)
        .filter(|r| r["state"] == "approved")
        .ok_or_else(|| anyhow!("this device does not hold the team key: run `nuphos vault team join`"))?;
    let keys = open_team_keys(state, team, own, device)?;
    let link = match state.get("link") {
        Some(link) => link.as_str().ok_or_else(|| {
            anyhow!("the team key needs a new version first: an administrator makes it in Settings \u{2192} Encryption")
        })?,
        None => bail!("update the Nuphos server to use the team key on this device"),
    };
    let proof = own["confirm"]["version"].as_u64().zip(own["confirm"]["proof"].as_str());
    let secret = memory.secret.as_ref().map(|secret| B64.decode(secret)).transpose()?;
    let goes_on = memory.accepted.as_ref().is_some_and(|from| team_proof::continues(&keys, team, link, from));
    let answered = secret
        .as_ref()
        .zip(proof)
        .map(|(secret, proof)| team_proof::confirms(&keys, team, link, (&device.public(), secret), proof));
    if goes_on || answered == Some(true) {
        *memory = TeamMemory { accepted: Some(team_proof::accepted_of(&keys)?), secret: None };
        return Ok(keys);
    }
    if answered.is_some() {
        // A code is answered once. Asking again shows a new one.
        memory.secret = None;
    }
    bail!(
        "this device could not check the team key it was given: ask an administrator to remove it \
         in Settings \u{2192} Encryption, then ask for the team key again"
    )
}

/// The code this device shows while it waits, the same one until an approval answers it.
fn own_code(user: &str, team: &str, device: &Device) -> Result<String> {
    with_memory(user, device, team, |memory| code_to_show(memory, device))
}

fn code_to_show(memory: &mut TeamMemory, device: &Device) -> Result<String> {
    let secret = match &memory.secret {
        Some(secret) => B64.decode(secret)?,
        None => {
            let mut secret = [0u8; SECRET_BYTES];
            SysRng.try_fill_bytes(&mut secret)?;
            memory.secret = Some(B64.encode(secret));
            secret.to_vec()
        }
    };
    Ok(team_proof::device_code(&device.public(), &secret))
}

/// Whether this device holds the team key, for `team status`.
enum Held {
    Yes(u64),
    /// Approved, but it cannot open or check every version.
    No(String),
    /// Not approved yet; the code it shows meanwhile.
    Waits(String),
    NotAsked,
}

/// What `team status` says above its recipients. A version this device cannot open is named
/// there, as Desktop shows it as not held, and the rest of the status is still listed.
fn team_summary(state: &Value, held: &Held) -> Vec<String> {
    if state["versions"].as_array().is_none_or(Vec::is_empty) {
        return vec!["This team has no team key: it is not end-to-end encrypted.".into()];
    }
    let mut lines = vec![match held {
        Held::Yes(version) => format!("This device holds the team key (version {version})."),
        Held::No(why) => format!("This device does not hold the team key: {why}."),
        Held::Waits(code) => format!("This device waits for an administrator, who types its code: {code}"),
        Held::NotAsked => "This device does not hold the team key: run `nuphos vault team join`.".into(),
    }];
    if state["rotationRequired"] == true {
        lines.push("The team key needs a new version: someone who held the latest one no longer does.".into());
    }
    lines.push(if state["backup"]["satisfied"] == true {
        "Backed up: a verified recovery code or two personal devices hold the team key.".into()
    } else {
        "Not backed up: verify the recovery code, or give the team key to a second personal device.".into()
    });
    lines
}

/// `nuphos vault team status`: whether this device holds the team key, opened to be sure.
pub async fn team_status(ctx: &Ctx) -> Result<()> {
    let team = ctx.team_id();
    let state = ctx.api.team_key(&team).await?;
    if ctx.json {
        ctx.print_json(&state);
        return Ok(());
    }
    let device = load_device(&ctx.me_id)?;
    let own = device.as_ref().and_then(|d| own_recipient(&state, &d.id));
    let held = match (&device, own.and_then(|r| r["state"].as_str())) {
        (Some(device), Some("approved")) => match team_keys(&ctx.me_id, &state, &team, device) {
            Ok(keys) => Held::Yes(keys.last().map_or(0, |(version, _)| *version)),
            Err(e) => Held::No(e.to_string()),
        },
        (Some(device), Some(_)) => Held::Waits(own_code(&ctx.me_id, &team, device)?),
        _ => Held::NotAsked,
    };
    for line in team_summary(&state, &held) {
        println!("{line}");
    }
    let own_id = own.and_then(|r| r["id"].as_str());
    for r in state["recipients"].as_array().into_iter().flatten() {
        let id = r["id"].as_str().unwrap_or_default();
        let kind = match (r["deviceId"] == "recovery", r["computer"] == true) {
            (true, _) => "recovery code",
            (_, true) => "computer",
            _ => "device",
        };
        let print = fingerprint(&B64.decode(r["publicKey"].as_str().unwrap_or_default())?);
        crate::cli::row(
            own_id == Some(id),
            &[id, r["state"].as_str().unwrap_or_default(), &print, kind, r["name"].as_str().unwrap_or_default()],
        );
    }
    Ok(())
}

/// `nuphos vault team join`: asks for the team key on this enrolled device, and shows the code an
/// administrator types to approve it.
pub async fn team_join(ctx: &Ctx) -> Result<()> {
    let device = enrolled_device(ctx)?;
    let team = ctx.team_id();
    let mut recipient = ctx.api.team_key_request(&team, &device.id).await?;
    let code = match recipient["state"].as_str() {
        Some("approved") => None,
        _ => Some(own_code(&ctx.me_id, &team, &device)?),
    };
    if ctx.json {
        recipient["code"] = json!(code);
        ctx.print_json(&recipient);
    } else if let Some(code) = code {
        println!("This device waits for an administrator. Its code is:");
        println!("  {code}");
        println!("They type it in Settings \u{2192} Encryption, or on a device that holds the team key they run:");
        println!("  nuphos vault team approve {}", clean(recipient["id"].as_str().unwrap_or_default()));
    } else {
        println!("This device already holds the team key.");
    }
    Ok(())
}

/// The code as an argument, or typed at the prompt.
fn typed_code(code: Option<String>, name: &str) -> Result<String> {
    if let Some(code) = code {
        return Ok(code);
    }
    if !std::io::stdin().is_terminal() {
        bail!("type the code from a terminal, or pass it after the id");
    }
    eprint!("The code {name} shows. With the team key it will read everything this team encrypts: ");
    std::io::stderr().flush()?;
    let mut typed = String::new();
    std::io::stdin().read_line(&mut typed)?;
    Ok(typed)
}

/// `nuphos vault team approve RECIPIENT [CODE]`: with the code a pending device shows, wraps every
/// version of the team key for it.
pub async fn team_approve(ctx: &Ctx, wanted: &str, code: Option<String>) -> Result<()> {
    let device = enrolled_device(ctx)?;
    let team = ctx.team_id();
    let state = ctx.api.team_key(&team).await?;
    let target = state["recipients"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|r| r["id"].as_str() == Some(wanted))
        .ok_or_else(|| anyhow!("no device {} asked for the team key", clean(wanted)))?;
    if target["state"] != "pending" {
        bail!("{} already holds the team key", clean(wanted));
    }
    let public = public_key_of(target)?;
    let keys = team_keys(&ctx.me_id, &state, &team, &device)?;
    let code = typed_code(code, &clean(target["name"].as_str().unwrap_or_default()))?;
    let secret = team_proof::secret_in(&code, &public.to_bytes())?;
    let approval = approval_of(&keys, &team, &public, &secret)?;
    let approved = step_up(&ctx.api, || ctx.api.team_key_approve(&team, wanted, &approval)).await?;
    if ctx.json {
        ctx.print_json(&approved);
    } else {
        println!("{} now holds the team key.", clean(wanted));
    }
    Ok(())
}

/// Every version wrapped for `to`, and what lets it and every holder check that it got them.
fn approval_of(keys: &TeamKeys, team: &str, to: &PublicKey, secret: &[u8]) -> Result<Value> {
    let mut wraps = Vec::new();
    for (version, key) in keys {
        wraps.push(json!({ "version": version, "wrapped": wrap(key, &team_bound(team, *version), to)? }));
    }
    let public = to.to_bytes();
    let holder = team_proof::holder_of(keys, team, &public)?;
    let confirm = team_proof::confirm_of(keys, team, &public, secret)?;
    Ok(json!({ "wraps": wraps, "proofs": { "holder": holder, "confirm": confirm } }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn listed(id: &str, key: &[u8]) -> Value {
        json!({ "id": id, "name": "other", "state": "enrolled", "publicKey": B64.encode(key) })
    }

    #[test]
    fn seals_only_to_keys_compared_on_this_device() {
        let (key, own) = X25519HkdfSha256::gen_keypair();
        let (_, other) = X25519HkdfSha256::gen_keypair();
        let (_, swapped) = X25519HkdfSha256::gen_keypair();
        let mut mine = Device::new("mine".into(), key);
        let refused = mine.key_for(&listed("other", &other.to_bytes())).unwrap_err().to_string();
        assert!(refused.contains("nuphos vault approve other"), "{refused}");

        mine.trusted.insert("other".into(), B64.encode(other.to_bytes()).into());
        assert_eq!(mine.key_for(&listed("other", &other.to_bytes())).unwrap().to_bytes(), other.to_bytes());
        assert!(mine.key_for(&listed("other", &swapped.to_bytes())).is_err());
        // Whatever is listed for this device, it seals to the key it holds.
        assert_eq!(mine.key_for(&listed("mine", &swapped.to_bytes())).unwrap().to_bytes(), own.to_bytes());
    }

    fn with(device: &Value, field: &str, value: &str) -> Value {
        let mut device = device.clone();
        device[field] = value.into();
        device
    }

    /// Runs `check` with a folder of its own for this device's record.
    fn with_record<T>(check: impl FnOnce() -> T) -> T {
        let _env = crate::config::tests::CONFIG_ENV.lock().unwrap_or_else(|e| e.into_inner());
        let dir = tempfile::tempdir().unwrap();
        std::env::set_var("NUPHOS_CLI_CONFIG", dir.path().join("cli.yaml"));
        let result = check();
        std::env::remove_var("NUPHOS_CLI_CONFIG");
        result
    }

    /// Runs `command` against a server that gives `answers`, and returns what it sent.
    fn sent(answers: &[Value], command: impl AsyncFnOnce(Ctx) -> Result<()>) -> (Result<()>, Vec<String>) {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        runtime.block_on(async {
            let answers = answers.iter().map(|a| (200, &*a.to_string().leak())).collect();
            let (api, requests) = crate::step_up::tests::server(answers).await;
            let prefs = config::Prefs::default();
            let result = command(Ctx { api, me_id: "u1".into(), team: Value::Null, prefs, json: false }).await;
            let requests = requests.lock().unwrap().clone();
            (result, requests)
        })
    }

    #[test]
    fn shows_the_fingerprint_of_the_key_it_holds_whatever_is_listed() {
        let (key, own) = X25519HkdfSha256::gen_keypair();
        let (_, other) = X25519HkdfSha256::gen_keypair();
        let (_, swapped) = X25519HkdfSha256::gen_keypair();
        let mut mine = Device::new("mine".into(), key);
        let list = [listed("mine", &swapped.to_bytes()), listed("other", &other.to_bytes())];

        let seen = seen_devices(Some(&mine), &list).unwrap();
        assert_eq!(seen[0]["fingerprint"], fingerprint(&own.to_bytes()));
        assert_eq!(seen[0]["publicKey"], B64.encode(own.to_bytes()));
        assert_eq!(seen[0]["state"], "enrolled");
        assert_eq!(seen[1]["fingerprint"], fingerprint(&other.to_bytes()));
        assert_eq!(seen[1]["state"], "unconfirmed");

        mine.trusted.insert("other".into(), list[1]["publicKey"].clone());
        assert_eq!(mine.sees(&list[1]).unwrap()["state"], "enrolled");
        assert_eq!(mine.sees(&listed("other", &swapped.to_bytes())).unwrap()["state"], "unconfirmed");
        assert_eq!(
            mine.sees(&with(&listed("other", &swapped.to_bytes()), "state", "pending")).unwrap()["state"],
            "pending"
        );
        // Without a key here, there is nothing to compare with.
        assert_eq!(seen_devices(None, &list).unwrap()[1]["state"], "enrolled");
    }

    #[test]
    fn set_shares_only_with_a_device_approved_here_under_the_key_it_had() {
        let (key, own) = X25519HkdfSha256::gen_keypair();
        let (other_key, other) = X25519HkdfSha256::gen_keypair();
        let (_, swapped) = X25519HkdfSha256::gen_keypair();
        let (me, mac) = (listed("mine", &own.to_bytes()), listed("mac", &other.to_bytes()));
        let list = json!({ "devices": [me, mac] });
        let items = json!({ "items": [{ "name": "token", "deviceIds": ["mine", "mac"], "updatedAt": "t" }] });
        with_record(|| {
            save_device("u1", &Device::new("mine".into(), key)).unwrap();
            let set = async |ctx: Ctx| save(&ctx, "token", b"v").await;

            let (refused, requests) = sent(&[list.clone(), items.clone()], set);
            assert!(refused.unwrap_err().to_string().contains("nuphos vault approve mac"));
            assert_eq!(requests, ["GET /vault/devices", "GET /vault/items"]);

            // It is enrolled already, so only this device has to take it.
            let (approved, requests) =
                sent(std::slice::from_ref(&list), async |ctx: Ctx| approve(&ctx, "mac", true).await);
            approved.unwrap();
            assert_eq!(requests, ["GET /vault/devices"]);

            let (saved, requests) = sent(&[list, items.clone(), json!({ "item": {} })], set);
            saved.unwrap();
            let body = requests[2].strip_prefix("PUT /vault/items/token ").unwrap();
            let body: Value = serde_json::from_str(body).unwrap();
            assert_eq!(body["keys"][1]["deviceId"], "mac");
            let item_key = unwrap(body["keys"][1]["wrapped"].as_str().unwrap(), "token", &other_key).unwrap();
            assert_eq!(open(&item_key, "token", body["ciphertext"].as_str().unwrap()).unwrap(), b"v");

            let other = json!({ "devices": [me, listed("mac", &swapped.to_bytes())] });
            let (refused, requests) = sent(&[other, items], set);
            assert!(refused.unwrap_err().to_string().contains("nuphos vault approve mac"));
            assert_eq!(requests.len(), 2);

            // Once it is gone from the list, it has to be compared again.
            sent(&[json!({ "devices": [me] })], async |ctx: Ctx| devices(&ctx).await).0.unwrap();
            assert!(load_device("u1").unwrap().unwrap().trusted.is_empty());
        });
    }

    #[test]
    fn enroll_on_an_enrolled_device_adds_nothing() {
        let (_, swapped) = X25519HkdfSha256::gen_keypair();
        with_record(|| {
            save_device("u1", &Device::new("mine".into(), X25519HkdfSha256::gen_keypair().0)).unwrap();
            let list = json!({ "devices": [listed("mine", &swapped.to_bytes())] });
            let (enrolled, requests) = sent(&[list], async |ctx: Ctx| enroll(&ctx, None).await);
            enrolled.unwrap();
            assert_eq!(requests, ["GET /vault/devices"]);
        });
    }

    #[test]
    fn changes_made_at_once_are_all_kept() {
        with_record(|| {
            save_device("u1", &Device::new("mine".into(), X25519HkdfSha256::gen_keypair().0)).unwrap();
            std::thread::scope(|scope| {
                for n in 0..16 {
                    scope.spawn(move || {
                        change_device("u1", |now| {
                            now.trusted.insert(format!("d{n}"), "key".into());
                            Ok(())
                        })
                        .unwrap()
                    });
                }
            });
            assert_eq!(load_device("u1").unwrap().unwrap().trusted.len(), 16);
        });
    }

    #[test]
    fn a_computer_shows_the_fingerprint_of_the_key_it_made() {
        with_record(|| {
            assert!(fingerprint_on_computer(Some("u1".into())).is_err());
            keygen("u1").unwrap();
            let made = load_device("u1").unwrap().unwrap().public();
            assert_eq!(computer_device(&or_owner(Some("u1".into())).unwrap()).unwrap().public(), made);
            fingerprint_on_computer(Some("u1".into())).unwrap();
        });
    }

    const TEAM: &str = "64b5f1c2e4b0a1d2c3e4f501";

    /// Made by Desktop (`apps/desktop/electron/vault/team-key.ts`) for the private key 0x11 x 32,
    /// version 2 and the team key 0x77 x 32.
    #[test]
    fn opens_a_team_key_desktop_wrapped_only_for_its_team_and_version() {
        let key = PrivateKey::from_bytes(&[0x11u8; 32]).unwrap();
        let wrapped = "7kvGc4w8myyYAnknak8z7jQscA8GeHBTif1Nh+pd023gLY5nw0pVplgHxMo6NSo3JCDJqCc9tRktb+XEoqzAJZFIFFXfXGVJqPOc8HXgrZg=";
        assert_eq!(unwrap(wrapped, &team_bound(TEAM, 2), &key).unwrap(), [0x77u8; 32]);
        assert!(unwrap(wrapped, &team_bound(TEAM, 1), &key).is_err());
        assert!(unwrap(wrapped, &team_bound("64b5f1c2e4b0a1d2c3e4f502", 2), &key).is_err());
        assert!(check_name(&team_bound(TEAM, 2)).is_err());
    }

    /// The team key as the backend returns it, approved for `public` with the code's `secret`.
    fn approved(public: &PublicKey, secret: &[u8], each: &[u8]) -> Value {
        let keys: TeamKeys = (1..).zip(each).map(|(version, n)| (version, vec![*n; 32])).collect();
        let approval = approval_of(&keys, TEAM, public, secret).unwrap();
        let wraps = approval["wraps"].as_array().unwrap();
        json!({
            "recipients": [
                {
                    "id": "r1", "deviceId": "d1", "state": "approved",
                    "confirm": { "version": each.len(), "proof": approval["proofs"]["confirm"] },
                },
                { "id": "r2", "deviceId": "d2", "state": "pending" },
            ],
            "versions": wraps.iter().map(|w| json!({
                "version": w["version"], "wraps": [{ "recipientId": "r1", "wrapped": w["wrapped"] }],
            })).collect::<Vec<_>>(),
            "link": team_proof::link_of(&keys, TEAM),
        })
    }

    /// An enrolled device, the public half of its key, and the secret in the code it shows.
    fn waiting(memory: &mut TeamMemory) -> (Device, PublicKey, Vec<u8>) {
        let (key, public) = X25519HkdfSha256::gen_keypair();
        let device = Device::new("d1".into(), key);
        let code = code_to_show(memory, &device).unwrap();
        assert_eq!(code_to_show(memory, &device).unwrap(), code);
        let secret = team_proof::secret_in(&code, &public.to_bytes()).unwrap();
        (device, public, secret)
    }

    #[test]
    fn a_device_takes_the_team_key_with_the_answer_to_its_code() {
        let mut memory = TeamMemory::default();
        let (device, public, secret) = waiting(&mut memory);
        let state = approved(&public, &secret, &[1, 2]);
        let held = [(1, vec![1u8; 32]), (2, vec![2u8; 32])];
        assert_eq!(accept_team_keys(&mut memory, &state, TEAM, &device).unwrap(), held);
        let kept = TeamMemory { accepted: Some(team_proof::accepted_of(&held).unwrap()), secret: None };
        assert_eq!(memory, kept);
        // It opens them again, goes on to the next version, and not back.
        assert_eq!(accept_team_keys(&mut memory, &state, TEAM, &device).unwrap(), held);
        let next = approved(&public, &[0; 5], &[1, 2, 3]);
        assert_eq!(accept_team_keys(&mut memory, &next, TEAM, &device).unwrap().len(), 3);
        assert_eq!(memory.accepted.as_ref().unwrap().version, 3);
        assert!(accept_team_keys(&mut memory, &state, TEAM, &device).is_err());
        assert_eq!(memory.accepted.unwrap().version, 3);
    }

    #[test]
    fn a_code_is_answered_once() {
        let mut memory = TeamMemory::default();
        let (device, public, secret) = waiting(&mut memory);
        let mut state = approved(&public, &[0; 5], &[1]);
        let refused = accept_team_keys(&mut memory, &state, TEAM, &device).unwrap_err().to_string();
        assert!(refused.contains("could not check the team key"), "{refused}");
        assert_eq!(memory, TeamMemory::default());
        let code = code_to_show(&mut memory, &device).unwrap();
        assert_ne!(team_proof::secret_in(&code, &public.to_bytes()).unwrap(), secret);
        // Without an answer, the code it shows stays.
        state["recipients"][0]["confirm"] = Value::Null;
        assert!(accept_team_keys(&mut memory, &state, TEAM, &device).is_err());
        assert_eq!(code_to_show(&mut memory, &device).unwrap(), code);
    }

    #[test]
    fn a_device_reads_only_what_was_approved_for_it() {
        let mut memory = TeamMemory::default();
        let (device, public, secret) = waiting(&mut memory);
        let state = approved(&public, &secret, &[1, 2]);
        let mut refused = |state: &Value, team: &str, id: &str| {
            let device = Device::new(id.into(), device.key.clone());
            accept_team_keys(&mut memory, state, team, &device).unwrap_err().to_string()
        };
        assert!(refused(&state, TEAM, "d2").contains("run `nuphos vault team join`"));
        assert!(refused(&state, TEAM, "d3").contains("run `nuphos vault team join`"));
        assert!(refused(&state, "64b5f1c2e4b0a1d2c3e4f502", "d1").contains("cannot open"));
        let mut older = state.clone();
        older["link"] = Value::Null;
        assert!(refused(&older, TEAM, "d1").contains("needs a new version first"));
        older.as_object_mut().unwrap().remove("link");
        assert!(refused(&older, TEAM, "d1").contains("update the Nuphos server"));
        // None of these used up the code.
        assert!(accept_team_keys(&mut memory, &state, TEAM, &device).is_ok());
    }

    #[test]
    fn a_team_without_a_team_key_is_not_called_not_backed_up() {
        let state = json!({ "recipients": [], "versions": [], "backup": { "satisfied": false } });
        assert_eq!(
            team_summary(&state, &Held::NotAsked),
            ["This team has no team key: it is not end-to-end encrypted."]
        );
    }

    #[test]
    fn a_version_this_device_cannot_open_still_lists_the_rest_of_the_status() {
        let (key, public) = X25519HkdfSha256::gen_keypair();
        let mut state = approved(&public, &[0; 5], &[1, 2]);
        state["versions"][1]["wraps"][0]["recipientId"] = json!("r2");
        state["rotationRequired"] = json!(true);
        state["backup"] = json!({ "satisfied": true });
        let device = Device::new("d1".into(), key);
        let why = accept_team_keys(&mut TeamMemory::default(), &state, TEAM, &device).unwrap_err().to_string();
        assert_eq!(
            team_summary(&state, &Held::No(why)),
            [
                "This device does not hold the team key: version 2 of the team key is not wrapped for this device.",
                "The team key needs a new version: someone who held the latest one no longer does.",
                "Backed up: a verified recovery code or two personal devices hold the team key.",
            ]
        );
    }

    #[test]
    fn an_item_round_trips_through_a_wrapped_key() {
        let (key, public) = X25519HkdfSha256::gen_keypair();
        let item_key = [7u8; 32];
        let wrapped = wrap(&item_key, "github-token", &public).unwrap();
        assert_eq!(unwrap(&wrapped, "github-token", &key).unwrap(), item_key);
        let sealed = seal(&item_key, "github-token", b"ghp_example").unwrap();
        assert_eq!(open(&item_key, "github-token", &sealed).unwrap(), b"ghp_example");
    }

    /// Made by Desktop (`apps/desktop/electron/vault/crypto.ts`) for the
    /// private key 0x11 x 32 and the item key 0x22 x 32.
    #[test]
    fn opens_what_desktop_wrapped_and_sealed() {
        let key = PrivateKey::from_bytes(&[0x11u8; 32]).unwrap();
        let wrapped = "t+xL8fwNZ2wtS3K9/3xHowoAHbiQwAQFhMjYuZ2NLQ3wLbnSZj2UqvcrDYKMbFJma6Lg//iSmYiAcVHFc6L2NAcrITpAnRFkWeIXaB2cn7Q=";
        let item_key = unwrap(wrapped, "github-token", &key).unwrap();
        assert_eq!(item_key, [0x22u8; 32]);
        let sealed = "ydWnj73hmkELeBsotFkEkxEQcIkvwyxYro/Md9+mMlIbMvZSHuXi";
        assert_eq!(open(&item_key, "github-token", sealed).unwrap(), b"ghp_example");
    }

    /// Made by CLI 0.39.2 (hpke 0.12, aes-gcm 0.10) for the private key 0x33 x 32
    /// and the item key 0x44 x 32: what devices already hold must still open.
    #[test]
    fn opens_what_an_earlier_cli_wrapped_and_sealed() {
        let key = PrivateKey::from_bytes(&[0x33u8; 32]).unwrap();
        let wrapped = "+RoRtxszWAc2wo9N5ETpZZNM94s8mnW9OjePz+pLs0KurWyDQ95fdptSkkL/+1sVetoe07PdnKfJ3fnb3JGZrAjKQsTlwGOVxo1ifuPmIr4=";
        let item_key = unwrap(wrapped, "deploy-key", &key).unwrap();
        assert_eq!(item_key, [0x44u8; 32]);
        let sealed = "RrKVC/arZTj6vfniiAhrPWTwm4xLGKTD4ZaJM4CJ64PgHlxODxZtTQ==";
        assert_eq!(open(&item_key, "deploy-key", sealed).unwrap(), b"s3cr3t value");
    }

    /// A saved private key keeps the public key and fingerprint other devices know it by.
    #[test]
    fn a_saved_key_keeps_its_public_key_and_fingerprint() {
        let public = X25519HkdfSha256::sk_to_pk(&PrivateKey::from_bytes(&[0x33u8; 32]).unwrap());
        assert_eq!(B64.encode(public.to_bytes()), "ew1H2TQn+DERYHgcfHM/2J+IlwrvSQ2KoO4ZpMuKGxQ=");
        assert_eq!(fingerprint(&public.to_bytes()), "19BD-195F-8FA9-ECB9-5FDA");
        assert_eq!(fingerprint(&[0u8; 32]), "6668-7AAD-F862-BD77-6C8F");
    }

    #[test]
    fn a_key_or_ciphertext_moved_to_another_name_does_not_open() {
        let (key, public) = X25519HkdfSha256::gen_keypair();
        let item_key = [7u8; 32];
        assert!(unwrap(&wrap(&item_key, "a", &public).unwrap(), "b", &key).is_err());
        assert!(open(&item_key, "b", &seal(&item_key, "a", b"v").unwrap()).is_err());
    }

    #[test]
    fn another_device_cannot_unwrap() {
        let (_, public) = X25519HkdfSha256::gen_keypair();
        let (other, _) = X25519HkdfSha256::gen_keypair();
        assert!(unwrap(&wrap(&[1u8; 32], "a", &public).unwrap(), "a", &other).is_err());
    }

    #[test]
    fn a_name_cannot_leave_its_path_segment() {
        assert!(check_name("github.token-2").is_ok());
        for bad in ["", ".", "..", "-x", "a/b", "a b", &"a".repeat(129)] {
            assert!(check_name(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn keygen_makes_a_key_once_and_never_replaces_an_enrolled_one() {
        let (key, made) = computer_key(None).unwrap();
        assert!(made);
        let again = computer_key(Some(Device::new(String::new(), key.clone()))).unwrap();
        assert_eq!((again.0.to_bytes(), again.1), (key.to_bytes(), false));
        assert!(computer_key(Some(Device::new("d1".into(), key))).is_err());
    }

    #[test]
    fn a_computer_opens_only_the_key_wrapped_for_its_own_device() {
        let (key, public) = X25519HkdfSha256::gen_keypair();
        let item_key = [9u8; 32];
        let found = |device: &str| {
            json!({
                "deviceId": device,
                "item": {
                    "ciphertext": seal(&item_key, "deploy", b"value").unwrap(),
                    "keys": [{ "deviceId": "d1", "wrapped": wrap(&item_key, "deploy", &public).unwrap() }],
                },
            })
        };
        assert_eq!(open_computer_item(&found("d1"), "deploy", key.clone()).unwrap(), b"value");
        assert!(open_computer_item(&found("d2"), "deploy", key).is_err());
        let (other, _) = X25519HkdfSha256::gen_keypair();
        assert!(open_computer_item(&found("d1"), "deploy", other).is_err());
    }

    #[test]
    fn a_new_value_keeps_its_devices_and_a_new_item_goes_to_the_device_saving_it() {
        let devices = vec![
            json!({ "id": "laptop", "state": "enrolled" }),
            json!({ "id": "box", "state": "enrolled" }),
            json!({ "id": "phone", "state": "pending" }),
        ];
        let ids =
            |picked: Vec<&Value>| picked.iter().map(|d| d["id"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        assert_eq!(ids(recipients(&devices, None, "box")), ["box"]);
        let shared = json!({ "name": "deploy", "deviceIds": ["box", "laptop", "gone"] });
        assert_eq!(ids(recipients(&devices, Some(&shared), "box")), ["laptop", "box"]);
    }

    #[test]
    fn a_fingerprint_is_five_groups_of_hex() {
        let print = fingerprint(&[0u8; 32]);
        assert_eq!(print.len(), 24);
        assert_eq!(print.split('-').count(), 5);
    }
}
