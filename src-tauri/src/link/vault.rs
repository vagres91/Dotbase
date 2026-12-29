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

pub(super) fn seal(key: &[u8; 32], plain: &[u8]) -> Result<Vec<u8>, String> {
    let nonce = random::<24>()?;
    let ct = XChaCha20Poly1305::new(key.into())
        .encrypt(XNonce::from_slice(&nonce), plain)
        .map_err(|_| "Encryption failed".to_string())?;
    Ok([nonce.as_slice(), &ct].concat())
}

pub(super) fn open(key: &[u8; 32], sealed: &[u8]) -> Option<Vec<u8>> {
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
    // Profile sync may have removed a page's file (deleted on the other device): forget it.
    let mut pages = pages;
    pages.retain(|p| state.locked_file(&p.id).is_file());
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
    page.changed_at = super::now();
    v.pages.insert(0, page.clone());
    super::sync::note_removed(&mut lib, &id, false);
    super::sync::forget_removed(&mut lib, &id, true);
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
    page.changed_at = super::now() + 1; // a moment after the removal note made this second
    lib.pages.insert(0, page.clone());
    super::sync::note_removed(&mut lib, &id, true);
    super::sync::forget_removed(&mut lib, &id, false);
    state.persist(&lib)?;
    state.persist_vault(v)?;
    let _ = fs::remove_file(state.locked_file(&id));
    Ok(page)
}

/* ---------- Profile sync of Secret ----------
 * Secret travels exactly as it is on disk: the key file (wrapped with the password), the
 * encrypted list and the encrypted pages. Nothing in it can be read without the password, so
 * the computer and the phone signed in to the same profile simply share the same Secret. When
 * both sides added pages, the side that is unlocked merges the two lists (it has the key). */

/// How the phone's Secret ended up after a sync.
#[derive(Serialize, Debug, PartialEq)]
pub struct VaultOut {
    /// "none" (no Secret anywhere), "same", "copied", "merged", "waiting" (locked here with
    /// pages the computer lacks: merged at the next sync after unlocking), "backup" (another
    /// password: the phone's old Secret was kept in a backup folder), "sent" (the computer had
    /// no Secret: the phone's was sent there).
    pub status: &'static str,
    #[serde(skip)]
    pub push_header: Option<String>,
    #[serde(skip)]
    pub push_idx: Option<Vec<u8>>,
    #[serde(skip)]
    pub push_locks: Vec<String>,
}

fn same_header(a: &str, b: &str) -> bool {
    match (serde_json::from_str::<serde_json::Value>(a), serde_json::from_str::<serde_json::Value>(b)) {
        (Ok(x), Ok(y)) => x == y,
        _ => a.trim() == b.trim(),
    }
}

fn write_atomic(path: &std::path::Path, data: &[u8]) -> Result<(), String> {
    let tmp = path.with_extension("sync-tmp");
    fs::write(&tmp, data).map_err(|e| e.to_string())?;
    fs::rename(&tmp, path).map_err(|e| e.to_string())
}

impl LinkState {
    /// The ids of the encrypted pages on disk.
    pub fn lock_ids(&self) -> Vec<String> {
        let mut ids: Vec<String> = fs::read_dir(self.pages_dir())
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|e| e.file_name().to_str()?.strip_suffix(".lock").map(str::to_string))
            .filter(|id| super::valid_id(id))
            .collect();
        ids.sort();
        ids
    }

    pub fn lock_bytes(&self, id: &str) -> Option<Vec<u8>> {
        if !super::valid_id(id) {
            return None;
        }
        fs::read(self.locked_file(id)).ok()
    }

    /// Secret as it is on disk (all encrypted), for the other device.
    pub fn vault_export(&self) -> serde_json::Value {
        let header = fs::read_to_string(self.header_path()).ok();
        let idx = fs::read(self.dir.join("vault.idx")).map(|b| B64.encode(b)).unwrap_or_default();
        serde_json::json!({ "header": header, "idx": idx, "ids": self.lock_ids() })
    }

    fn adopt(&self, header: &str, idx: &[u8], ids: &[String], fetch: &dyn Fn(&str) -> Result<Vec<u8>, String>) -> Result<(), String> {
        for id in ids {
            if !self.locked_file(id).is_file() {
                let data = fetch(id)?;
                write_atomic(&self.locked_file(id), &data)?;
            }
        }
        *self.vault.lock().unwrap() = None; // unlock again with the profile's Secret password
        if !idx.is_empty() {
            write_atomic(&self.dir.join("vault.idx"), idx)?;
        }
        write_atomic(&self.header_path(), header.as_bytes())?;
        for id in self.lock_ids() {
            if !ids.contains(&id) {
                let _ = fs::remove_file(self.locked_file(&id));
            }
        }
        Ok(())
    }

    fn backup_vault(&self) -> Result<(), String> {
        let dir = self.dir.join(format!("vault-backup-{}", super::now()));
        fs::create_dir_all(dir.join("pages")).map_err(|e| e.to_string())?;
        for f in ["vault.json", "vault.idx"] {
            let _ = fs::copy(self.dir.join(f), dir.join(f));
        }
        for id in self.lock_ids() {
            fs::copy(self.locked_file(&id), dir.join("pages").join(format!("{id}.lock"))).map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// The phone: brings its Secret in step with the computer's (`remote` = `vault_export()`
    /// there). Returns what to send back.
    pub fn vault_take(&self, remote: &serde_json::Value, fetch: &dyn Fn(&str) -> Result<Vec<u8>, String>) -> Result<VaultOut, String> {
        let out = |status| VaultOut { status, push_header: None, push_idx: None, push_locks: vec![] };
        let removed = self.secret_removed();
        let local_header = fs::read_to_string(self.header_path()).ok();
        let local_ids = self.lock_ids();
        let Some(r_header) = remote["header"].as_str().filter(|h| !h.trim().is_empty()) else {
            // The computer has no Secret yet: give it this phone's.
            return Ok(match local_header {
                Some(h) => VaultOut {
                    status: "sent",
                    push_header: Some(h),
                    push_idx: fs::read(self.dir.join("vault.idx")).ok(),
                    push_locks: local_ids,
                },
                None => out("none"),
            });
        };
        let r_idx = B64.decode(remote["idx"].as_str().unwrap_or("")).map_err(|e| e.to_string())?;
        let r_ids: Vec<String> = remote["ids"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| v.as_str().map(str::to_string))
            .filter(|id| super::valid_id(id) && super::sync::removed_at(&removed, id, true).is_none())
            .collect();
        let extra: Vec<String> = local_ids
            .iter()
            .filter(|id| !r_ids.contains(id) && super::sync::removed_at(&removed, id, true).is_none())
            .cloned()
            .collect();

        let Some(local_header) = local_header else {
            self.adopt(r_header, &r_idx, &r_ids, fetch)?;
            return Ok(out("copied"));
        };
        if !same_header(&local_header, r_header) {
            if extra.is_empty() {
                self.adopt(r_header, &r_idx, &r_ids, fetch)?;
                return Ok(out("copied"));
            }
            self.backup_vault()?;
            self.adopt(r_header, &r_idx, &r_ids, fetch)?;
            return Ok(out("backup"));
        }

        // Same Secret. Unlocked here: merge the two lists with the key.
        let mut guard = self.vault.lock().unwrap();
        if let Some(v) = guard.as_mut() {
            let theirs: Vec<Page> = if r_idx.is_empty() {
                vec![]
            } else {
                let plain = open(&v.key, &r_idx).ok_or("The computer's Secret list could not be read")?;
                serde_json::from_slice(&plain).map_err(|e| e.to_string())?
            };
            let before: Vec<String> = v.pages.iter().map(|p| p.id.clone()).collect();
            for p in theirs {
                if super::sync::removed_at(&removed, &p.id, true).is_some() || !r_ids.contains(&p.id) {
                    continue;
                }
                match v.pages.iter_mut().find(|x| x.id == p.id) {
                    Some(mine) => {
                        if p.changed_at > mine.changed_at {
                            *mine = p;
                        }
                    }
                    None => v.pages.push(p),
                }
            }
            v.pages.retain(|p| super::sync::removed_at(&removed, &p.id, true).is_none());
            v.pages.sort_by(|a, b| b.saved_at.cmp(&a.saved_at));
            for p in &v.pages {
                if !self.locked_file(&p.id).is_file() && r_ids.contains(&p.id) {
                    let data = fetch(&p.id)?;
                    write_atomic(&self.locked_file(&p.id), &data)?;
                }
            }
            v.pages.retain(|p| self.locked_file(&p.id).is_file());
            self.persist_vault(v)?;
            let ids: Vec<String> = v.pages.iter().map(|p| p.id.clone()).collect();
            let changed = ids != before || !r_ids.iter().all(|id| ids.contains(id)) || ids.iter().any(|id| !r_ids.contains(id));
            return Ok(VaultOut {
                status: if changed { "merged" } else { "same" },
                push_header: None,
                push_idx: Some(fs::read(self.dir.join("vault.idx")).map_err(|e| e.to_string())?),
                push_locks: ids.into_iter().filter(|id| !r_ids.contains(id)).collect(),
            });
        }
        drop(guard);
        // Locked here and nothing new here: take the computer's Secret as it is.
        if extra.is_empty() {
            let changed = r_ids != local_ids || fs::read(self.dir.join("vault.idx")).ok().as_deref() != Some(&r_idx[..]);
            self.adopt(r_header, &r_idx, &r_ids, fetch)?;
            return Ok(out(if changed { "copied" } else { "same" }));
        }
        // Locked, with pages the computer lacks: copy what's missing both ways now, merge the
        // lists after the next unlock.
        for id in &r_ids {
            if !self.locked_file(id).is_file() {
                let data = fetch(id)?;
                write_atomic(&self.locked_file(id), &data)?;
            }
        }
        Ok(VaultOut { status: "waiting", push_header: None, push_idx: None, push_locks: extra })
    }

    /// The computer: the phone sent its Secret list (merged) or, when the computer had none,
    /// its whole Secret.
    pub fn vault_receive(&self, header: Option<&str>, idx: Option<&[u8]>) -> Result<(), String> {
        let local = fs::read_to_string(self.header_path()).ok();
        match (local.as_deref(), header) {
            (None, Some(h)) => {
                if let Some(i) = idx {
                    write_atomic(&self.dir.join("vault.idx"), i)?;
                }
                return write_atomic(&self.header_path(), h.as_bytes());
            }
            (None, None) => return Err("There is no Secret on the computer yet".into()),
            (Some(l), Some(h)) if !same_header(l, h) => return Err("Secret uses another password on the computer".into()),
            _ => {}
        }
        let Some(idx) = idx else { return Ok(()) };
        let removed = self.secret_removed();
        let mut guard = self.vault.lock().unwrap();
        match guard.as_mut() {
            // Unlocked here: merge, so a page saved here a moment ago isn't lost.
            Some(v) => {
                let plain = open(&v.key, idx).ok_or("The phone's Secret list could not be read")?;
                let theirs: Vec<Page> = serde_json::from_slice(&plain).map_err(|e| e.to_string())?;
                for p in theirs {
                    match v.pages.iter_mut().find(|x| x.id == p.id) {
                        Some(mine) => {
                            if p.changed_at > mine.changed_at {
                                *mine = p;
                            }
                        }
                        None => v.pages.push(p),
                    }
                }
                v.pages.retain(|p| super::sync::removed_at(&removed, &p.id, true).is_none() && self.locked_file(&p.id).is_file());
                v.pages.sort_by(|a, b| b.saved_at.cmp(&a.saved_at));
                self.persist_vault(v)
            }
            None => write_atomic(&self.dir.join("vault.idx"), idx),
        }
    }

    /// The computer: one encrypted page from the phone.
    pub fn vault_receive_lock(&self, id: &str, data: &[u8]) -> Result<(), String> {
        if !super::valid_id(id) || data.len() < 24 {
            return Err("Invalid page".into());
        }
        fs::create_dir_all(self.pages_dir()).map_err(|e| e.to_string())?;
        write_atomic(&self.locked_file(id), data)
    }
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
    #[test]
    fn secret_travels_encrypted_and_merges() {
        let base = std::env::temp_dir().join(format!("dotlink-vsync-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let pc = LinkState::new(base.join("pc"));
        let phone = LinkState::new(base.join("phone"));
        // Secret on the computer, one page
        let dek = [9u8; 32];
        write_header(&pc, &wrap_header("gizli123", &dek).unwrap()).unwrap();
        let mut p = super::super::sync::tests_page("cc3");
        p.category = Some(SECRET.into());
        let v = Unlocked { key: dek, pages: vec![p] };
        pc.write_secret_page(&v, "cc3", b"<p>secret</p>").unwrap();
        pc.persist_vault(&v).unwrap();
        // the phone has none: it copies it, still encrypted
        let fetch = |id: &str| pc.lock_bytes(id).ok_or_else(|| "missing".to_string());
        let out = phone.vault_take(&pc.vault_export(), &fetch).unwrap();
        assert_eq!(out.status, "copied");
        assert_eq!(phone.lock_ids(), vec!["cc3".to_string()]);
        assert_eq!(unwrap_key(&base.join("phone"), "gizli123").unwrap(), dek);
        // unlocked on the phone, a page added there goes to the computer
        *phone.vault.lock().unwrap() = Some(Unlocked { key: dek, pages: vec![] });
        {
            let mut g = phone.vault.lock().unwrap();
            let v = g.as_mut().unwrap();
            let mut q = super::super::sync::tests_page("dd4");
            q.category = Some(SECRET.into());
            phone.write_secret_page(v, "dd4", b"<p>phone secret</p>").unwrap();
            v.pages.push(q);
        }
        let out = phone.vault_take(&pc.vault_export(), &fetch).unwrap();
        assert_eq!(out.status, "merged");
        assert_eq!(out.push_locks, vec!["dd4".to_string()]);
        for id in &out.push_locks {
            pc.vault_receive_lock(id, &phone.lock_bytes(id).unwrap()).unwrap();
        }
        pc.vault_receive(None, out.push_idx.as_deref()).unwrap();
        let ids: Vec<String> = {
            let plain = open(&dek, &fs::read(base.join("pc").join("vault.idx")).unwrap()).unwrap();
            serde_json::from_slice::<Vec<Page>>(&plain).unwrap().into_iter().map(|p| p.id).collect()
        };
        assert!(ids.contains(&"cc3".to_string()) && ids.contains(&"dd4".to_string()));
        // another password on the phone with its own pages: kept in a backup, then copied
        let other = LinkState::new(base.join("other"));
        write_header(&other, &wrap_header("baska12", &[1u8; 32]).unwrap()).unwrap();
        let w = Unlocked { key: [1u8; 32], pages: vec![] };
        other.write_secret_page(&w, "ee5", b"x").unwrap();
        let out = other.vault_take(&pc.vault_export(), &fetch).unwrap();
        assert_eq!(out.status, "backup");
        assert!(fs::read_dir(base.join("other")).unwrap().flatten().any(|e| e.file_name().to_string_lossy().starts_with("vault-backup-")));
        fs::remove_dir_all(base).unwrap();
    }

}
