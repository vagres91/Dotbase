//! "Secret": a password-protected section. Pages in it are encrypted on disk
//! (XChaCha20-Poly1305) together with their titles and addresses; the key only
//! lives in memory while the section is unlocked.
//!
//! Layout in the data folder:
//! - `vault.json`  salt + the data key, wrapped with a key derived from the password (Argon2id)
//! - `vault.idx`   the encrypted list of secret pages
//! - `pages/<id>.lock`  each secret page, encrypted

use std::fs;
use std::path::PathBuf;

use argon2::{Algorithm, Argon2, Params, Version};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use chacha20poly1305::aead::{Aead, KeyInit};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use serde::{Deserialize, Serialize};
use tauri::State;

use super::{LinkState, Page};

pub const SECRET: &str = "secret";

pub struct Unlocked {
    key: [u8; 32],
    pub pages: Vec<Page>,
}

impl Drop for Unlocked {
    fn drop(&mut self) {
        // Best effort: don't leave the data key lying around after locking.
        for b in self.key.iter_mut() {
            unsafe { std::ptr::write_volatile(b, 0) };
        }
    }
}

#[derive(Serialize, Deserialize)]
struct Header {
    version: u32,
    salt: String,
    /// The random data key, encrypted with the password key (nonce ‖ ciphertext).
    wrapped: String,
    m_cost: u32,
    t_cost: u32,
}

#[derive(Serialize)]
pub struct VaultStatus {
    exists: bool,
    unlocked: bool,
}

fn random<const N: usize>() -> Result<[u8; N], String> {
    let mut b = [0u8; N];
    getrandom::getrandom(&mut b).map_err(|e| e.to_string())?;
    Ok(b)
}

fn seal(key: &[u8; 32], plain: &[u8]) -> Result<Vec<u8>, String> {
    let nonce = random::<24>()?;
    let ct = XChaCha20Poly1305::new(key.into())
        .encrypt(XNonce::from_slice(&nonce), plain)
        .map_err(|_| "Encryption failed".to_string())?;
    Ok([nonce.as_slice(), &ct].concat())
}

fn open(key: &[u8; 32], sealed: &[u8]) -> Option<Vec<u8>> {
    if sealed.len() < 24 {
        return None;
    }
    let (nonce, ct) = sealed.split_at(24);
    XChaCha20Poly1305::new(key.into()).decrypt(XNonce::from_slice(nonce), ct).ok()
}

fn password_key(password: &str, salt: &[u8], m_cost: u32, t_cost: u32) -> Result<[u8; 32], String> {
    let params = Params::new(m_cost, t_cost, 1, Some(32)).map_err(|e| e.to_string())?;
    let mut out = [0u8; 32];
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(password.as_bytes(), salt, &mut out)
        .map_err(|e| e.to_string())?;
    Ok(out)
}

impl LinkState {
    fn header_path(&self) -> PathBuf {
        self.dir.join("vault.json")
    }
    pub fn locked_file(&self, id: &str) -> PathBuf {
        self.pages_dir().join(format!("{id}.lock"))
    }

    /// Writes the encrypted page list.
    pub fn persist_vault(&self, v: &Unlocked) -> Result<(), String> {
        let json = serde_json::to_vec(&v.pages).map_err(|e| e.to_string())?;
        let tmp = self.dir.join("vault.idx.tmp");
        fs::write(&tmp, seal(&v.key, &json)?).map_err(|e| e.to_string())?;
        fs::rename(&tmp, self.dir.join("vault.idx")).map_err(|e| e.to_string())
    }

    pub fn write_secret_page(&self, v: &Unlocked, id: &str, html: &[u8]) -> Result<(), String> {
        fs::create_dir_all(self.pages_dir()).map_err(|e| e.to_string())?;
        fs::write(self.locked_file(id), seal(&v.key, html)?).map_err(|e| format!("Could not write the file: {e}"))
    }

    pub fn read_secret_page(&self, id: &str) -> Option<Vec<u8>> {
        let guard = self.vault.lock().unwrap();
        let v = guard.as_ref()?;
        open(&v.key, &fs::read(self.locked_file(id)).ok()?)
    }
}

/// Overwrites a plain file with zeros before removing it, so a page moved into
/// Secret does not stay readable on disk (best effort on SSDs / copy-on-write).
fn shred(path: &PathBuf) {
    if let Ok(meta) = fs::metadata(path) {
        let _ = fs::write(path, vec![0u8; meta.len() as usize]);
    }
    let _ = fs::remove_file(path);
}

fn check_password(p: &str) -> Result<(), String> {
    if p.chars().count() < 4 {
        return Err("The password needs at least 4 characters".into());
    }
    Ok(())
}

fn wrap_header(password: &str, dek: &[u8; 32]) -> Result<Header, String> {
    let (m_cost, t_cost) = (65_536, 3); // 64 MiB, 3 passes
    let salt = random::<16>()?;
    let kek = password_key(password, &salt, m_cost, t_cost)?;
    Ok(Header {
        version: 1,
        salt: B64.encode(salt),
        wrapped: B64.encode(seal(&kek, dek)?),
        m_cost,
        t_cost,
    })
}

fn write_header(state: &LinkState, h: &Header) -> Result<(), String> {
    let tmp = state.dir.join("vault.json.tmp");
    fs::write(&tmp, serde_json::to_vec_pretty(h).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    fs::rename(&tmp, state.header_path()).map_err(|e| e.to_string())
}

fn unwrap_key(dir: &std::path::Path, password: &str) -> Result<[u8; 32], String> {
    let raw = fs::read(dir.join("vault.json")).map_err(|_| "Secret has not been set up yet".to_string())?;
    let h: Header = serde_json::from_slice(&raw).map_err(|e| e.to_string())?;
    let salt = B64.decode(&h.salt).map_err(|e| e.to_string())?;
    let wrapped = B64.decode(&h.wrapped).map_err(|e| e.to_string())?;
    let kek = password_key(password, &salt, h.m_cost, h.t_cost)?;
    let dek = open(&kek, &wrapped).ok_or("Wrong password")?;
    dek.try_into().map_err(|_| "The key file is damaged".into())
}

#[tauri::command]
pub fn link_vault_status(state: State<LinkState>) -> VaultStatus {
    VaultStatus {
        exists: state.header_path().is_file(),
        unlocked: state.vault.lock().unwrap().is_some(),
    }
}

#[tauri::command]
pub async fn link_vault_setup(state: State<'_, LinkState>, password: String) -> Result<Vec<Page>, String> {
    check_password(&password)?;
    if state.header_path().is_file() {
        return Err("Secret is already set up".into());
    }
    let dek = random::<32>()?;
    let pw = password.clone();
    let header = tauri::async_runtime::spawn_blocking(move || wrap_header(&pw, &dek))
        .await
        .map_err(|e| e.to_string())??;
    let v = Unlocked { key: dek, pages: vec![] };
    state.persist_vault(&v)?;
    write_header(&state, &header)?;
    *state.vault.lock().unwrap() = Some(v);
    Ok(vec![])
}

#[tauri::command]
pub async fn link_vault_unlock(state: State<'_, LinkState>, password: String) -> Result<Vec<Page>, String> {
    let dir = state.dir.clone();
    let key = tauri::async_runtime::spawn_blocking(move || unwrap_key(&dir, &password))
        .await
        .map_err(|e| e.to_string())??;
    let pages: Vec<Page> = match fs::read(state.dir.join("vault.idx")) {
        Ok(b) => {
            let plain = open(&key, &b).ok_or("Could not decrypt the Secret list")?;
            serde_json::from_slice(&plain).map_err(|e| e.to_string())?
        }
        Err(_) => vec![],
    };
    *state.vault.lock().unwrap() = Some(Unlocked { key, pages: pages.clone() });
    Ok(pages)
}

#[tauri::command]
pub fn link_vault_lock(state: State<LinkState>) {
    *state.vault.lock().unwrap() = None;
}

#[tauri::command]
pub fn link_vault_pages(state: State<LinkState>) -> Result<Vec<Page>, String> {
    let guard = state.vault.lock().unwrap();
    Ok(guard.as_ref().ok_or("Secret is locked")?.pages.clone())
}

#[tauri::command]
pub async fn link_vault_change_password(
    state: State<'_, LinkState>,
    old: String,
    new: String,
) -> Result<(), String> {
    check_password(&new)?;
    let dir = state.dir.clone();
    let header = tauri::async_runtime::spawn_blocking(move || {
        let dek = unwrap_key(&dir, &old)?;
        wrap_header(&new, &dek)
    })
    .await
    .map_err(|e| e.to_string())??;
    write_header(&state, &header)
}

/// Moves a normal page into Secret: encrypts its file and its details.
#[tauri::command]
pub fn link_vault_move_in(state: State<LinkState>, id: String) -> Result<Page, String> {
    let mut lib = state.lib.lock().unwrap();
    let mut guard = state.vault.lock().unwrap();
    let v = guard.as_mut().ok_or("Unlock Secret first")?;
    let idx = lib.pages.iter().position(|p| p.id == id).ok_or("Page not found")?;
    let plain_path = state.page_file(&id);
    let html = fs::read(&plain_path).map_err(|e| e.to_string())?;
    state.write_secret_page(v, &id, &html)?;
    let mut page = lib.pages.remove(idx);
    page.category = Some(SECRET.into());
    v.pages.insert(0, page.clone());
    state.persist_vault(v)?;
    state.persist(&lib)?;
    shred(&plain_path);
    Ok(page)
}

/// Takes a page out of Secret back into the normal library (uncategorized).
#[tauri::command]
pub fn link_vault_move_out(state: State<LinkState>, id: String) -> Result<Page, String> {
    let mut lib = state.lib.lock().unwrap();
    let mut guard = state.vault.lock().unwrap();
    let v = guard.as_mut().ok_or("Secret is locked")?;
    let idx = v.pages.iter().position(|p| p.id == id).ok_or("Page not found")?;
    let html = open(&v.key, &fs::read(state.locked_file(&id)).map_err(|e| e.to_string())?)
        .ok_or("Could not decrypt the page")?;
    fs::write(state.page_file(&id), &html).map_err(|e| e.to_string())?;
    let mut page = v.pages.remove(idx);
    page.category = None;
    lib.pages.insert(0, page.clone());
    state.persist(&lib)?;
    state.persist_vault(v)?;
    let _ = fs::remove_file(state.locked_file(&id));
    Ok(page)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seal_roundtrip_and_wrong_key() {
        let k = [7u8; 32];
        let sealed = seal(&k, b"merhaba").unwrap();
        assert_eq!(open(&k, &sealed).unwrap(), b"merhaba");
        assert!(open(&[8u8; 32], &sealed).is_none());
        assert!(!sealed.windows(7).any(|w| w == b"merhaba"));
    }

    #[test]
    fn password_wraps_key() {
        let dir = std::env::temp_dir().join(format!("dotlink-vault-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let st = LinkState::new(dir.clone());
        let dek = [3u8; 32];
        write_header(&st, &wrap_header("gizli123", &dek).unwrap()).unwrap();
        assert_eq!(unwrap_key(&dir, "gizli123").unwrap(), dek);
        assert_eq!(unwrap_key(&dir, "yanlis").unwrap_err(), "Wrong password");
        fs::remove_dir_all(dir).unwrap();
    }
}
