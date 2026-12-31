//! Profile sync for DotBase Link: the computer and the iPhone signed in to the same profile
//! keep the same saved pages. Pages saved on either side are copied to the other; a page
//! deleted on one side (or moved in or out of Secret) is deleted on the other too, thanks to
//! the small `removed` list kept in `library.json`; the newest title, category, favorite and
//! note win. Secret is handled in `vault.rs` (`vault_export`, `vault_take`, `vault_receive`):
//! it travels encrypted, so nothing in it can be read without the Secret password.

use std::fs;

use serde::{Deserialize, Serialize};

use super::vault::SECRET;
use super::{now, valid_id, write_page, Category, Library, LinkState, Page, Removed};

/// How many removals are remembered (oldest are forgotten first).
const KEEP_REMOVED: usize = 3000;

pub(super) fn note_removed(lib: &mut Library, id: &str, secret: bool) {
    lib.removed.retain(|r| !(r.id == id && r.secret == secret));
    lib.removed.push(Removed { id: id.to_string(), at: now(), secret });
    if lib.removed.len() > KEEP_REMOVED {
        let extra = lib.removed.len() - KEEP_REMOVED;
        lib.removed.drain(..extra);
    }
}

pub(super) fn forget_removed(lib: &mut Library, id: &str, secret: bool) {
    lib.removed.retain(|r| !(r.id == id && r.secret == secret));
}

/// When a page was last saved or changed.
fn alive(p: &Page) -> u64 {
    p.saved_at.max(p.changed_at)
}

/// When `id` was last removed (from Secret if `secret`), if it was.
pub(super) fn removed_at(removed: &[Removed], id: &str, secret: bool) -> Option<u64> {
    removed.iter().filter(|r| r.id == id && r.secret == secret).map(|r| r.at).max()
}

fn is_gone(removed: &[Removed], p: &Page) -> bool {
    removed_at(removed, &p.id, false).is_some_and(|at| at >= alive(p))
}

/// What one device has outside Secret, and what was removed there.
#[derive(Serialize, Deserialize, Default, Clone)]
pub struct Snapshot {
    #[serde(default)]
    pub categories: Vec<Category>,
    #[serde(default)]
    pub pages: Vec<Page>,
    #[serde(default)]
    pub removed: Vec<Removed>,
}

/// After merging: the other device's pages to copy here, and ours that it lacks.
#[derive(Serialize, Default, Debug, PartialEq)]
pub struct Plan {
    pub fetch: Vec<String>,
    pub push: Vec<String>,
}

impl LinkState {
    pub fn sync_snapshot(&self) -> Snapshot {
        let lib = self.lib.lock().unwrap();
        Snapshot {
            categories: lib.categories.iter().filter(|c| c.id != SECRET).cloned().collect(),
            pages: lib.pages.iter().filter(|p| p.category.as_deref() != Some(SECRET)).cloned().collect(),
            removed: lib.removed.clone(),
        }
    }

    /// Takes in the other device's snapshot: its removals and newer edits apply here.
    pub fn sync_merge(&self, other: &Snapshot) -> Result<Plan, String> {
        let mut lib = self.lib.lock().unwrap();
        for r in &other.removed {
            if !valid_id(&r.id) {
                continue;
            }
            let newer_here = lib.removed.iter().any(|x| x.id == r.id && x.secret == r.secret && x.at >= r.at);
            if !newer_here {
                lib.removed.retain(|x| !(x.id == r.id && x.secret == r.secret));
                lib.removed.push(r.clone());
            }
        }
        if lib.removed.len() > KEEP_REMOVED {
            lib.removed.sort_by_key(|r| r.at);
            let extra = lib.removed.len() - KEEP_REMOVED;
            lib.removed.drain(..extra);
        }

        // Pages removed on the other side after their last change here.
        let gone: Vec<String> = lib.pages.iter().filter(|p| is_gone(&lib.removed, p)).map(|p| p.id.clone()).collect();
        for id in &gone {
            lib.pages.retain(|p| &p.id != id);
            let _ = fs::remove_file(self.page_file(id));
        }
        // Secret pages removed on the other side: drop their encrypted file here (the list
        // forgets them at the next unlock). A file written after the removal stays.
        let secret_gone: Vec<(String, u64)> =
            lib.removed.iter().filter(|r| r.secret).map(|r| (r.id.clone(), r.at)).collect();
        for (id, at) in secret_gone {
            let file = self.locked_file(&id);
            let written = fs::metadata(&file)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs());
            if written.is_some_and(|w| w <= at) {
                let _ = fs::remove_file(file);
            }
        }

        for c in &other.categories {
            if c.id != SECRET && !lib.categories.iter().any(|x| x.id == c.id) {
                lib.categories.push(c.clone());
            }
        }

        let mut fetch = Vec::new();
        for p in &other.pages {
            if !valid_id(&p.id) || p.category.as_deref() == Some(SECRET) || is_gone(&lib.removed, p) {
                continue;
            }
            match lib.pages.iter_mut().find(|x| x.id == p.id) {
                Some(mine) => {
                    if p.changed_at > mine.changed_at {
                        let (size, opened) = (mine.size, mine.opened_at);
                        *mine = p.clone();
                        mine.size = size;
                        mine.opened_at = opened.max(p.opened_at);
                    }
                }
                None => fetch.push(p.id.clone()),
            }
        }
        let push = lib
            .pages
            .iter()
            .filter(|p| p.category.as_deref() != Some(SECRET) && !other.pages.iter().any(|o| o.id == p.id))
            .map(|p| p.id.clone())
            .collect();
        self.persist(&lib)?;
        Ok(Plan { fetch, push })
    }

    /// A page copied from the other device, under the same id.
    pub fn sync_add_page(&self, mut page: Page, html: &[u8]) -> Result<(), String> {
        if !valid_id(&page.id) || page.category.as_deref() == Some(SECRET) {
            return Err("Invalid page".into());
        }
        let mut lib = self.lib.lock().unwrap();
        if lib.pages.iter().any(|p| p.id == page.id) || is_gone(&lib.removed, &page) {
            return Ok(());
        }
        write_page(self, &page.id, html)?;
        page.size = html.len() as u64;
        let at = lib.pages.iter().position(|p| p.saved_at < page.saved_at).unwrap_or(lib.pages.len());
        lib.pages.insert(at, page);
        self.persist(&lib)
    }

    /// One page outside Secret, with its HTML, for the other device.
    pub fn sync_page(&self, id: &str) -> Option<(Page, Vec<u8>)> {
        if !valid_id(id) {
            return None;
        }
        let page = self.lib.lock().unwrap().pages.iter().find(|p| p.id == id && p.category.as_deref() != Some(SECRET)).cloned()?;
        let html = fs::read(self.page_file(id)).ok()?;
        Some((page, html))
    }

    /// The Secret removals, for `vault_take` / `vault_receive`.
    pub(super) fn secret_removed(&self) -> Vec<Removed> {
        self.lib.lock().unwrap().removed.iter().filter(|r| r.secret).cloned().collect()
    }
}

#[cfg(test)]
pub(super) fn tests_page(id: &str) -> Page {
    Page {
        id: id.into(),
        title: format!("T{id}"),
        url: format!("https://example.com/{id}"),
        category: None,
        favorite: false,
        note: String::new(),
        saved_at: 100,
        opened_at: 0,
        size: 0,
        favicon: None,
        changed_at: 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state(name: &str) -> (LinkState, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("dotlink-sync-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        (LinkState::new(dir.clone()), dir)
    }
    fn page(id: &str, saved: u64) -> Page {
        Page {
            id: id.into(),
            title: format!("T{id}"),
            url: format!("https://example.com/{id}"),
            category: None,
            favorite: false,
            note: String::new(),
            saved_at: saved,
            opened_at: 0,
            size: 0,
            favicon: None,
            changed_at: 0,
        }
    }

    #[test]
    fn copies_both_ways_and_keeps_deletions() {
        let (pc, d1) = state("pc");
        let (phone, d2) = state("phone");
        pc.sync_add_page(page("aa1", 100), b"<p>pc</p>").unwrap();
        phone.sync_add_page(page("bb2", 200), b"<p>phone</p>").unwrap();

        // phone → computer: the computer merges the phone's snapshot
        let plan_pc = pc.sync_merge(&phone.sync_snapshot()).unwrap();
        assert_eq!(plan_pc, Plan { fetch: vec!["bb2".into()], push: vec!["aa1".into()] });
        // the phone merges the computer's snapshot, fetches aa1, pushes bb2
        let plan_phone = phone.sync_merge(&pc.sync_snapshot()).unwrap();
        assert_eq!(plan_phone.fetch, vec!["aa1".to_string()]);
        let (p, html) = pc.sync_page("aa1").unwrap();
        phone.sync_add_page(p, &html).unwrap();
        let (p, html) = phone.sync_page("bb2").unwrap();
        pc.sync_add_page(p, &html).unwrap();
        assert_eq!(pc.sync_snapshot().pages.len(), 2);
        assert_eq!(phone.sync_snapshot().pages.len(), 2);

        // deleted on the phone → deleted on the computer, not copied back
        {
            let mut lib = phone.lib.lock().unwrap();
            lib.pages.retain(|p| p.id != "aa1");
            note_removed(&mut lib, "aa1", false);
        }
        let plan = pc.sync_merge(&phone.sync_snapshot()).unwrap();
        assert!(plan.push.is_empty() && plan.fetch.is_empty());
        assert!(pc.sync_page("aa1").is_none());
        let plan = phone.sync_merge(&pc.sync_snapshot()).unwrap();
        assert!(plan.fetch.is_empty());

        // a newer edit wins
        {
            let mut lib = pc.lib.lock().unwrap();
            let p = lib.pages.iter_mut().find(|p| p.id == "bb2").unwrap();
            p.title = "Renamed".into();
            p.changed_at = 500;
        }
        phone.sync_merge(&pc.sync_snapshot()).unwrap();
        assert_eq!(phone.sync_page("bb2").unwrap().0.title, "Renamed");

        fs::remove_dir_all(d1).unwrap();
        fs::remove_dir_all(d2).unwrap();
    }
}

#[cfg(test)]
impl LinkState {
    /// Deletes a page like the Delete button does (for other modules' tests).
    pub fn delete_for_test(&self, id: &str) {
        let mut lib = self.lib.lock().unwrap();
        lib.pages.retain(|p| p.id != id);
        note_removed(&mut lib, id, false);
        self.persist(&lib).unwrap();
        let _ = fs::remove_file(self.page_file(id));
    }
}
