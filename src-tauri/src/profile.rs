//! Profile sync: what the computer and the iPhone signed in to the same profile share.
//! The computer is the hub (lan.rs serves `/api/profile/…`); the phone runs the sync
//! (pc.rs `pc_sync_profile`): Edu's YouTube lists, Link's pages (Secret included, still
//! encrypted), and the IPTV lists. Films and series are only copied when you say so.
//!
//! This file holds the YouTube merge, used on both sides.

use serde_json::{json, Map, Value};

/// A YouTube item is the same item when kind, list and video match (as in app.js).
pub fn yt_key(it: &Value) -> String {
    format!("{}|{}|{}", it["kind"].as_str().unwrap_or(""), it["list"].as_str().unwrap_or(""), it["video"].as_str().unwrap_or(""))
}

fn gone_map(lists: &[&Value]) -> Map<String, Value> {
    let mut out = Map::new();
    for l in lists {
        for g in l.as_array().into_iter().flatten() {
            let (Some(k), Some(at)) = (g["key"].as_str(), g["at"].as_u64()) else { continue };
            if out.get(k).and_then(Value::as_u64).map_or(true, |old| old < at) {
                out.insert(k.to_string(), at.into());
            }
        }
    }
    out
}

/// Both sides' YouTube lists and removals ({ key, at }, milliseconds) → the shared ones.
/// An item stays unless it was removed after it was added.
pub fn yt_merge(mine: &Value, mine_gone: &Value, theirs: &Value, theirs_gone: &Value) -> (Value, Value) {
    let gone = gone_map(&[mine_gone, theirs_gone]);
    let mut seen = std::collections::HashSet::new();
    let mut items: Vec<Value> = Vec::new();
    for it in mine.as_array().into_iter().flatten().chain(theirs.as_array().into_iter().flatten()) {
        let key = yt_key(it);
        if key == "||" || !seen.insert(key.clone()) {
            continue;
        }
        let added = it["addedAt"].as_u64().unwrap_or(0);
        if gone.get(&key).and_then(Value::as_u64).is_some_and(|at| at >= added) {
            continue;
        }
        items.push(it.clone());
    }
    items.sort_by(|a, b| b["addedAt"].as_u64().unwrap_or(0).cmp(&a["addedAt"].as_u64().unwrap_or(0)));
    let mut gone: Vec<Value> = gone.into_iter().map(|(k, at)| json!({ "key": k, "at": at })).collect();
    gone.sort_by(|a, b| b["at"].as_u64().cmp(&a["at"].as_u64()));
    gone.truncate(500);
    (Value::Array(items), Value::Array(gone))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn youtube_lists_merge_and_removals_win() {
        let pc = json!([{ "id": "a", "kind": "playlist", "list": "PL1", "video": null, "addedAt": 10 },
                        { "id": "b", "kind": "video", "list": null, "video": "v2", "addedAt": 20 }]);
        let phone = json!([{ "id": "c", "kind": "playlist", "list": "PL3", "video": null, "addedAt": 30 },
                           { "id": "a2", "kind": "playlist", "list": "PL1", "video": null, "addedAt": 11 }]);
        let phone_gone = json!([{ "key": "video||v2", "at": 25 }]);
        let (items, gone) = yt_merge(&pc, &json!([]), &phone, &phone_gone);
        let ids: Vec<&str> = items.as_array().unwrap().iter().map(|i| i["id"].as_str().unwrap()).collect();
        assert_eq!(ids, vec!["c", "a"]);
        assert_eq!(gone.as_array().unwrap().len(), 1);
        // added again after the removal: it stays
        let again = json!([{ "id": "b3", "kind": "video", "list": null, "video": "v2", "addedAt": 40 }]);
        let (items, _) = yt_merge(&again, &json!([]), &json!([]), &phone_gone);
        assert_eq!(items.as_array().unwrap().len(), 1);
    }
}
