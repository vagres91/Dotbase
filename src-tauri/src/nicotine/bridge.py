# DotBase bridge: runs inside the hidden Nicotine+ that DotBase starts (see nicotine/mod.rs).
# DotBase asks one JSON line per connection on 127.0.0.1 and gets one JSON line back.
# Everything that touches Nicotine+ runs on its main thread.

import hashlib
import hmac
import json
import os
import re
import secrets
import socket
import threading
import time
import unicodedata

from pynicotine.config import config
from pynicotine.core import core
from pynicotine.events import events
from pynicotine.pluginsystem import BasePlugin
from pynicotine.slskmessages import FolderContentsRequest, FolderContentsResponse
from pynicotine.utils import safe_path_join

try:
    from pynicotine.slskmessages import AddAllowedResponse
except ImportError:      # an older Nicotine+ (Windows uses the installed one)
    AddAllowedResponse = None

LOSSLESS = {"flac", "wav", "aiff", "aif"}
LOSSY = {"mp3", "m4a", "ogg", "opus", "wma", "aac"}
# Other versions of a song: only wanted when the search asks for them.
VARIANTS = {"live", "remix", "cover", "karaoke", "instrumental", "acoustic", "demo", "slowed", "reverb", "sped",
            "nightcore", "edit", "mashup", "acapella", "tribute", "8d", "canlı", "akustik"}
WAITING = {"Queued", "Getting status"}
NO_CONNECTION = {"Connection timeout", "Connection closed"}
IDLE_QUIT = 90       # seconds without a word from DotBase: it was closed
SEARCH_TIME = 15     # answers keep coming for about this long
TRY_NEXT = 60        # seconds in someone's queue before trying the next person
FOLDER_TIME = 20     # seconds for a sender to list an album folder, asked twice
MAX_REQUEST = 64 * 1024
MAX_FOUND = 4000
ARTIST_SONGS = 5        # this many different songs with the words only in their folders: an artist search
MAX_ARTIST_SONGS = 150
ALBUM_SONGS = range(3, 81)
HOME = "Nicotine+"   # the folder in Music; each album gets its own folder in it
COVERS = {"cover", "folder", "front"}
IMAGES = {"jpg", "jpeg", "png"}
DISC = re.compile(r"(cd|dis[ck])[\s._-]*\d+\b", re.IGNORECASE)
# Shared folders that say nothing about the artist.
PLAIN = {"music", "muzik", "müzik", "flac", "lossless", "albums", "album", "shared", "share", "downloads", "complete",
         "soulseek", "audio", "various", "discography", "studio"}


def words(text):
    return re.findall(r"\w+", text.casefold())


def key_of(user, path):
    return hashlib.sha256(f"{user}\0{path}".encode("utf-8", "replace")).hexdigest()[:20]


def folded(text):
    """Words without accents, so "ebru gundes" matches "Ebru Gündeş"."""
    plain = unicodedata.normalize("NFKD", text.casefold().replace("ı", "i"))
    return set(words("".join(c for c in plain if not unicodedata.combining(c))))


def song_name(path):
    """'01 - Ferdi Tayfur - Bana Sor.mp3' → 'Bana Sor'."""
    stem = base_name(path).rpartition(".")[0]
    stem = re.sub(r"^\s*(\d{1,2}-)?\d{1,3}(?=\D)[\s._)-]*", "", stem) or stem
    return (stem.rpartition(" - ")[2] or stem).strip() or stem


def base_name(path):
    return path.rpartition("\\")[2]


def extension(path):
    return base_name(path).rpartition(".")[2].lower()


def title_of(path):
    """'01 - Artist - Song.flac' and '1. Song.flac' are the same song."""
    stem = base_name(path).rpartition(".")[0]
    stem = re.sub(r"^\s*(\d{1,2}-)?\d{1,3}(?=\D)[\s._)-]*", "", stem) or stem
    return " ".join(words(stem.rpartition(" - ")[2] or stem))


def album_root(path):
    """The album's folder: the one above for 'CD1' and 'Disc 2'."""
    folder = path.rpartition("\\")[0]
    above, _sep, last = folder.rpartition("\\")
    return above if above and DISC.match(last) else folder


def album_name(root):
    """What the album's folder is called in Music/Nicotine+."""
    above, _sep, last = root.rpartition("\\")
    artist = above.rpartition("\\")[2]
    plain = not above.count("\\") or len(artist) < 2 or artist.startswith("@") or set(words(artist)) <= PLAIN
    name = last if plain or set(words(artist)) <= set(words(last)) else f"{artist} - {last}"
    name = name.encode("utf-8", "replace")[:150].decode("utf-8", "ignore").strip(" .")
    return name or "Album"


def album_of(folder):
    """The album that a download's folder belongs to, or '' for a single song."""
    parts = re.split(r"[\\/]", folder)
    if HOME not in parts:
        return ""
    at = len(parts) - 1 - parts[::-1].index(HOME)
    return parts[at + 1] if len(parts) > at + 1 else ""


def make_item(user, path, size, attrs):
    attrs = attrs if isinstance(attrs, dict) else {}
    return {"id": key_of(user, path), "user": user, "path": path, "size": size, "ext": extension(path), "attrs": attrs,
            "duration": attrs.get(1), "bitrate": attrs.get(0), "rate": attrs.get(4), "bits": attrs.get(5), "title": title_of(path),
            "lossless": extension(path) in LOSSLESS}


class Plugin(BasePlugin):

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.token = secrets.token_hex(24)
        self.last_word = time.monotonic()
        self.state = "signed_out"     # signed_out, connecting, online, offline, elsewhere, refused
        self.leaving = False          # a disconnect that we asked for
        self.connect_after = False
        self.searches = {}
        self.jobs = {}
        self.origin = {}              # download → the copy that was picked at first
        self.lists = {}               # (user, folder) → an album folder that the sender should list
        self.partial = set()          # albums whose sender didn't list the folder
        self.server = None

    def init(self):
        config.sections["searches"]["enable_history"] = False
        for option in ("notification_popup_file", "notification_popup_folder"):
            config.sections["notifications"][option] = False

        for name, callback in (
            ("server-login", self.on_login),
            ("server-disconnect", self.on_disconnect),
            ("file-search-response", self.on_result),
            ("folder-contents-response", self.on_folder),
        ):
            events.connect(name, callback)
        events.schedule(delay=3, callback=self.tick, repeat=True)

        self.server = socket.create_server(("127.0.0.1", 0))
        threading.Thread(target=self.listen, name="DotBaseBridge", daemon=True).start()
        self.announce(self.server.getsockname()[1])

    def loaded_notification(self):
        if not config.need_config():
            self.connect()

    def disable(self):
        if self.server:
            self.server.close()

    def announce(self, port):
        """bridge.json tells DotBase (and only this user) where to ask."""
        path = os.path.join(config.data_folder_path, "bridge.json")
        tmp = f"{path}.{os.getpid()}"
        with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as file:
            json.dump({"port": port, "token": self.token}, file)
        os.replace(tmp, path)

    # ---------- the socket (its own threads) ----------

    def listen(self):
        while True:
            try:
                conn, _addr = self.server.accept()
            except OSError:
                return
            threading.Thread(target=self.serve, args=(conn,), daemon=True).start()

    def serve(self, conn):
        try:
            with conn:
                conn.settimeout(5)
                line = conn.makefile("rb").readline(MAX_REQUEST)
                conn.sendall(json.dumps(self.answer(line)).encode("utf-8") + b"\n")
        except OSError:
            pass

    def answer(self, line):
        try:
            request = json.loads(line)
            token, op = str(request["token"]), str(request["op"])
        except (ValueError, KeyError, TypeError):
            return {"error": "Bad request"}
        if not hmac.compare_digest(token.encode(), self.token.encode()):
            return {"error": "Not allowed"}
        handler = getattr(self, f"op_{op}", None)
        if handler is None:
            return {"error": "Unknown request"}

        done, out = threading.Event(), {}

        def run():
            self.last_word = time.monotonic()
            try:
                out["ok"] = handler(request)
            except ValueError as error:
                out["error"] = str(error)
            except Exception as error:      # an error here would otherwise close Nicotine+
                out["error"] = f"{type(error).__name__}: {error}"
            done.set()

        events.invoke_main_thread(run)
        if not done.wait(6):
            return {"error": "Nicotine+ is busy"}
        return out

    # ---------- account ----------

    def connect(self):
        self.leaving = False
        self.state = "connecting"
        core.connect()

    def op_login(self, request):
        user, password = str(request.get("user") or "").strip(), str(request.get("password") or "")
        if not user or len(user) > 30 or not user.isascii() or not user.isprintable():
            raise ValueError("The username can have up to 30 English letters, numbers and signs")
        if not password or not password.isprintable() or password != password.strip():
            raise ValueError("Type a password, without spaces at its start or end")
        config.sections["server"]["login"] = user
        config.sections["server"]["passw"] = password
        config.write_configuration()
        self.reconnect()

    def op_connect(self, _request):
        if config.need_config():
            raise ValueError("Sign in first")
        self.reconnect()

    def reconnect(self):
        if self.state in {"online", "connecting", "offline"}:
            self.leaving = self.connect_after = True
            self.state = "connecting"
            core.disconnect()
            events.schedule(delay=2, callback=self.connect_late)
        else:
            self.connect()

    def connect_late(self):
        """When there was nothing to disconnect from, no disconnect is reported."""
        if self.connect_after:
            self.connect_after = False
            self.connect()

    def op_logout(self, _request):
        config.sections["server"]["login"] = config.sections["server"]["passw"] = ""
        config.write_configuration()
        self.leaving, self.connect_after = True, False
        self.state = "signed_out"
        core.disconnect()

    def on_login(self, msg):
        if msg.success:
            self.state = "online"
        else:
            self.state = "refused"

    def on_disconnect(self, msg):
        if self.connect_after:
            self.connect_after = False
            self.connect()
        elif self.leaving or self.state in {"refused", "signed_out"}:
            return
        elif getattr(msg, "manual_disconnect", False):
            self.state = "elsewhere"
        else:
            self.state = "offline"      # Nicotine+ tries again by itself

    def op_state(self, _request):
        return {
            "state": self.state,
            "user": config.sections["server"]["login"],
            "downloads": [self.describe(t) for t in core.downloads.transfers.values()
                          if extension(t.virtual_path) not in IMAGES],
            "listing": sorted({job["name"] for job in self.lists.values()}),
            "partial": sorted(self.partial),
        }

    # ---------- search ----------

    def need_online(self):
        if self.state != "online":
            raise ValueError("Not connected to Soulseek")

    def op_search(self, request):
        self.need_online()
        text = " ".join(str(request.get("text") or "").split())[:200]
        if len(text) < 2:
            raise ValueError("Type a longer name")
        while len(self.searches) >= 3:
            old = next(iter(self.searches))
            del self.searches[old]
            core.search.remove_search(old)
        core.search.do_search(text, "global", switch_page=False)
        token = core.search.token
        self.searches[token] = {"words": set(words(text)), "at": time.monotonic(), "found": {}, "lossy": 0}
        return token

    def on_result(self, msg):
        search = self.searches.get(msg.token)
        if search is None or not msg.list or len(search["found"]) > MAX_FOUND:
            return
        for _code, path, size, _ext, attrs in msg.list:
            ext = path.rpartition(".")[2].lower()
            if ext not in LOSSLESS | LOSSY or not size:
                continue
            search["lossy"] += ext in LOSSY
            item = make_item(msg.username, path, size, attrs)
            item.update(free=bool(msg.freeulslots), queue=msg.inqueue or 0, speed=msg.ulspeed or 0)
            name = set(words(base_name(path)))
            item["variants"] = (name & VARIANTS) - search["words"]
            item["ready"] = (40 if item["free"] else 0) - min(30, item["queue"] / 2) + min(20, item["speed"] / 200000)
            item["score"] = (
                item["ready"] + 25 * len(name & search["words"]) / max(1, len(search["words"]))
                - 50 * bool(item["variants"]) + self.quality(item)
            )
            search["found"][item["id"]] = item

    @staticmethod
    def quality(item):
        """When everything is searched, lossless still comes first, then the highest bitrate."""
        if item["lossless"]:
            return 45 if item["ext"] == "flac" else 40
        return min(320, item["bitrate"] or 128) / 16

    @staticmethod
    def best_first(search, everything=False):
        return sorted((i for i in search["found"].values() if everything or i["lossless"]), key=lambda i: -i["score"])

    @staticmethod
    def quality_name(items):
        return "lossless" if items[0]["lossless"] else "lossy"

    def albums(self, search, everything=False):
        """Folders that match the search, best first. Copies of the same album stand together in "copies"."""
        folders = {}
        for item in search["found"].values():
            if everything or item["lossless"]:
                folders.setdefault((item["user"], album_root(item["path"]), item["lossless"]), []).append(item)
        found = []
        for (user, root, lossless), items in folders.items():
            name = set(words(" ".join(root.split("\\")[-3:])))
            titles = {i["title"] for i in items}
            # The artist is often only in the file names: "Music\\Night Boats\\01. Artist - Song.flac".
            missing = search["words"] - name
            if len(titles) not in ALBUM_SONGS or not all(missing <= set(words(base_name(i["path"]))) for i in items):
                continue
            last = set(words(root.rpartition("\\")[2]))
            found.append({
                "id": key_of(user, f"{root}\0{lossless}"), "lossless": lossless, "user": user, "root": root,
                "items": items, "titles": titles,
                "score": items[0]["ready"] - 50 * bool((last & VARIANTS) - search["words"])
                         + min(self.quality(i) for i in items) - min(15, len(last - search["words"])),
            })
        found.sort(key=lambda a: -a["score"])
        groups = []
        for album in found:
            for group in groups:
                both = len(group[0]["titles"] & album["titles"])
                if group[0]["lossless"] == album["lossless"] and both >= 0.6 * len(group[0]["titles"] | album["titles"]):
                    group.append(album)
                    break
            else:
                groups.append([album])
        out = []
        for group in groups:
            # Someone may have only a part of it: the usual number of songs counts most.
            counts = [len(a["titles"]) for a in group]
            usual = max(set(counts), key=lambda n: (counts.count(n), n))
            group.sort(key=lambda a: -a["score"] - 60 * min(1, len(a["titles"]) / usual))
            out.append({**group[0], "copies": group[1:]})
        out.sort(key=lambda a: -a["score"] - 5 * min(6, len(a["copies"])))
        return out

    @staticmethod
    def same(items, key):
        """The value that all files share, or None."""
        values = {i[key] for i in items}
        return values.pop() if len(values) == 1 else None

    def show_album(self, album):
        items = album["items"]
        lengths = [i["duration"] for i in items]
        return {
            "id": album["id"], "name": album["root"].rpartition("\\")[2], "user": album["user"],
            "folder": " / ".join(album["root"].split("\\")[-3:-1]), "songs": len(items),
            "size": sum(i["size"] for i in items), "duration": sum(lengths) if all(lengths) else None,
            "ext": self.same(items, "ext") or self.quality_name(items),
            "bitrate": min((i["bitrate"] or 0 for i in items), default=0), "lossless": album["lossless"], "rate": self.same(items, "rate"), "bits": self.same(items, "bits"),
            "free": items[0]["free"], "queue": items[0]["queue"], "copies": len(album["copies"]),
        }

    def artist_songs(self, search, everything=False):
        """For a search like "ferdi tayfur": each song once (its best copy), the most shared songs first.
        It counts as an artist search when the words are in the folders, not in most song names."""
        best = {}
        for item in self.best_first(search, everything):
            title = item["title"]
            if not title:
                continue
            if title in best:
                best[title]["copies"] += 1
            else:
                best[title] = {"item": item, "copies": 0}
        songs = sorted(best.values(), key=lambda s: (-s["copies"], -s["item"]["score"]))
        want = folded(" ".join(search["words"]))
        named = sum(1 for s in songs if want <= folded(s["item"]["title"]))
        artist = len(songs) >= ARTIST_SONGS and named * 4 <= len(songs)
        return songs if artist else []

    def op_results(self, request):
        search = self.searches.get(request.get("search"))
        if search is None:
            raise ValueError("Search again")
        everything = bool(request.get("everything"))
        shown = ("id", "user", "size", "ext", "duration", "bitrate", "rate", "bits", "lossless", "free", "queue", "speed")
        found = []
        for item in self.best_first(search, everything)[:40]:
            folder = item["path"].split("\\")[-3:-1]
            found.append({**{k: item[k] for k in shown}, "name": base_name(item["path"]).rpartition(".")[0],
                          "folder": " / ".join(folder)})
        albums = [self.show_album(a) for a in self.albums(search, everything)[:12]]
        songs = []
        for s in self.artist_songs(search, everything)[:MAX_ARTIST_SONGS]:
            item = s["item"]
            songs.append({**{k: item[k] for k in shown}, "name": song_name(item["path"]), "copies": s["copies"],
                          "folder": " / ".join(item["path"].split("\\")[-3:-1])})
        # "artist album" → the album first; a search for a song that is also an album's name → the song first.
        song = any(search["words"] <= set(words(f["name"])) for f in found[:5])
        return {"found": found, "albums": albums, "first": "album" if albums and not song else "song",
                "songs": songs, "artist": bool(songs),
                "total": len(search["found"]) - search["lossy"], "lossy": search["lossy"],
                "done": time.monotonic() - search["at"] > SEARCH_TIME}

    # ---------- downloads ----------

    @staticmethod
    def transfer(key):
        for item in core.downloads.transfers.values():
            if key_of(item.username, item.virtual_path) == key:
                return item
        return None

    @staticmethod
    def of_album(name):
        return [t for t in core.downloads.transfers.values() if name and album_of(t.folder_path) == name]

    def op_download(self, request):
        """One song ("id"), the album that a song is from ("id" and "whole"), or a found album ("album")."""
        self.need_online()
        search = self.searches.get(request.get("search"))
        folder = str(request.get("folder") or "")
        if not search:
            raise ValueError("Search again")
        if not os.path.isabs(folder):
            raise ValueError("No Music folder")
        if request.get("album"):
            for best in self.albums(search, True):
                copies = [best, *best["copies"]]
                for album in copies:
                    if album["id"] == request["album"]:
                        return self.get_album(album["user"], album["root"], album["items"], copies, folder)
            raise ValueError("Search again")
        item = search["found"].get(request.get("id"))
        if not item:
            raise ValueError("Search again")
        if request.get("whole"):
            root = album_root(item["path"])
            items = [i for i in search["found"].values() if i["user"] == item["user"] and album_root(i["path"]) == root
                     and i["lossless"] == item["lossless"]]
            name = self.get_album(item["user"], root, items, [], folder)
            if len({i["path"].rpartition("\\")[0] for i in items}) == 1 and item["path"].rpartition("\\")[0] != root:
                self.partial.add(name)      # "CD1" is known, the other discs aren't
            return name
        others, users = [], {item["user"]}
        for other in self.best_first(search, True):
            same_song = set(words(base_name(other["path"]))) >= (search["words"] & set(words(base_name(item["path"]))))
            alike = all(other[k] == item[k] for k in ("lossless", "variants"))
            if other["user"] not in users and alike and same_song and self.same_length(item, other):
                users.add(other["user"])
                others.append(other)
        self.enqueue(item, others[:6], folder, item["id"])
        return None

    @staticmethod
    def same_length(one, two):
        return not one["duration"] or not two["duration"] or abs(one["duration"] - two["duration"]) <= 4

    def get_album(self, user, root, items, copies, folder):
        """Starts with the songs that the search found, then asks the sender for the rest of the folder."""
        name = album_name(root)
        target = safe_path_join(folder, name)
        name = album_of(target)
        others = [c["items"] for c in copies if c["user"] != user][:6]
        job = {"name": name, "root": root, "target": target, "others": others, "at": time.monotonic(), "asked": 0,
               "kinds": LOSSLESS if items[0]["lossless"] else {i["ext"] for i in items}}
        for item in sorted(items, key=lambda i: i["path"]):
            self.enqueue_song(item, job)
        self.partial.discard(name)
        for path in {root, *(i["path"].rpartition("\\")[0] for i in items)}:
            # The folder above "CD1" and "CD2" is only asked for its cover: many have no files there.
            job_here = {**job, "extra": path == root and all(i["path"].rpartition("\\")[0] != root for i in items)}
            self.lists[user, path] = job_here
            # Asked a moment later, over the connection that the first song opened.
            job_here["at"] = time.monotonic() - FOLDER_TIME + 3
        return name

    def enqueue_song(self, item, job):
        others = []
        for items in job["others"]:
            match = next((o for o in items if o["title"] == item["title"] and self.same_length(item, o)), None)
            if match:
                others.append(match)
        disc = item["path"].rpartition("\\")[0][len(job["root"]):].strip("\\")
        self.enqueue(item, others, safe_path_join(job["target"], disc) if disc else job["target"], item["id"])

    @staticmethod
    def ask_folder(user, path, job):
        job["at"] = time.monotonic()
        job["asked"] += 1
        if AddAllowedResponse is not None:
            core.send_message_to_network_thread(AddAllowedResponse(FolderContentsResponse, user + path))
        core.send_message_to_peer(user, FolderContentsRequest(path, secrets.randbelow(2 ** 31)))

    def on_folder(self, msg):
        for path, files in (msg.list or {}).items():
            job = self.lists.pop((msg.username, path), None)
            if job is None:
                continue
            files = [(name, size, attrs) for _code, name, size, _ext, attrs in files if size]
            songs = [f for f in files if extension(f[0]) in job["kinds"]]
            if len(songs) > ALBUM_SONGS[-1]:      # not an album: someone keeps everything in one folder
                self.partial.add(job["name"])
                continue
            for name, size, attrs in songs:
                item = make_item(msg.username, f"{path}\\{name}", size, attrs)
                if not self.have(item, job):
                    self.enqueue_song(item, job)
            for name, size, _attrs in files:
                if name.rpartition(".")[0].lower() in COVERS and extension(name) in IMAGES and size < 20_000_000:
                    core.downloads.enqueue_download(msg.username, f"{path}\\{name}", folder_path=job["target"], size=size)
                    break

    def have(self, item, job):
        """The song is already on its way, perhaps from another person by now."""
        return any(self.origin.get(key_of(t.username, t.virtual_path)) == item["id"] for t in self.of_album(job["name"]))

    def enqueue(self, item, others, folder, origin):
        self.origin[item["id"]] = origin
        old = core.downloads.transfers.get(item["user"] + item["path"])
        if old is not None:
            core.downloads.clear_downloads([old])
        self.jobs[item["id"]] = {"others": others, "folder": folder, "at": time.monotonic()}
        core.downloads.enqueue_download(item["user"], item["path"], folder_path=folder, size=item["size"],
                                        file_attributes=item["attrs"])

    def tick(self):
        """Moves a download on to the next person when this one can't send it."""
        if time.monotonic() - self.last_word > IDLE_QUIT:
            core.quit()
            return
        if self.state != "online":
            for job in [*self.jobs.values(), *self.lists.values()]:
                job["at"] = time.monotonic()
            return
        for (user, path), job in list(self.lists.items()):
            gone = core.users.statuses.get(user) == 0
            if time.monotonic() - job["at"] < FOLDER_TIME and not gone:
                continue
            if job["asked"] < 3 and not gone:
                self.ask_folder(user, path, job)
            else:
                del self.lists[user, path]
                if not job["extra"]:
                    self.partial.add(job["name"])
        transfers = {key_of(t.username, t.virtual_path): t for t in core.downloads.transfers.values()}
        # Songs of an album wait for each other: that person is not too slow.
        sending = {t.username for t in transfers.values() if t.status == "Transferring"}
        for key, job in list(self.jobs.items()):
            transfer = transfers.get(key)
            if transfer is None or transfer.status == "Finished":
                del self.jobs[key]
            elif not job["others"]:
                # Nobody else has it: a connection that failed is tried once more by itself.
                if transfer.status in NO_CONNECTION and not job.get("again") and time.monotonic() - job["at"] > 8:
                    job["again"] = True
                    core.downloads.retry_download(transfer)
                elif transfer.status not in WAITING | NO_CONNECTION:
                    job["at"] = time.monotonic()
            elif transfer.status == "Transferring" or (transfer.status in WAITING and transfer.username in sending):
                job["at"] = time.monotonic()
            elif (transfer.status not in WAITING or time.monotonic() - job["at"] > TRY_NEXT
                  or core.users.statuses.get(transfer.username) == 0):      # the sender went offline
                del self.jobs[key]
                core.downloads.clear_downloads([transfer])
                self.enqueue(job["others"][0], job["others"][1:], job["folder"], self.origin.get(key, key))

    def describe(self, transfer):
        key = key_of(transfer.username, transfer.virtual_path)
        out = {
            "id": key, "name": base_name(transfer.virtual_path), "user": transfer.username, "size": transfer.size,
            "done": transfer.current_byte_offset or 0, "speed": transfer.speed or 0, "left": transfer.time_left or 0,
            "queue": transfer.queue_position or 0, "status": transfer.status or "Queued",
            "origin": self.origin.get(key, key), "others": len(self.jobs.get(key, {}).get("others", ())),
            "album": album_of(transfer.folder_path),
        }
        if transfer.status == "Finished":
            path, exists = core.downloads.get_complete_download_file_path(
                transfer.username, transfer.virtual_path, transfer.size, transfer.folder_path)
            out["path"] = path if exists else ""
        return out

    def picked(self, request):
        """The songs of "album", or the one with "id"."""
        if request.get("album"):
            return self.of_album(str(request["album"]))
        transfer = self.transfer(request.get("id"))
        return [transfer] if transfer is not None else []

    def op_retry(self, request):
        self.need_online()
        for transfer in self.picked(request):
            if transfer.status not in WAITING | {"Finished", "Transferring"}:
                core.downloads.retry_download(transfer)

    def op_remove(self, request):
        """Stops a download, or takes a finished one off the list. Finished files stay."""
        gone = self.picked(request)
        for transfer in gone:
            self.jobs.pop(key_of(transfer.username, transfer.virtual_path), None)
        if request.get("album"):
            self.lists = {k: job for k, job in self.lists.items() if job["name"] != request["album"]}
            self.partial.discard(request["album"])
        if gone:
            core.downloads.clear_downloads(gone)

    def op_clear(self, _request):
        """Finished songs and whole finished albums leave the list."""
        items = list(core.downloads.transfers.values())
        going = {album_of(t.folder_path) for t in items
                 if t.status != "Finished" and extension(t.virtual_path) not in IMAGES} - {""}
        going |= {job["name"] for job in self.lists.values()}
        gone = [t for t in items if album_of(t.folder_path) not in going
                and (t.status == "Finished" or (album_of(t.folder_path) and extension(t.virtual_path) in IMAGES))]
        self.partial -= {album_of(t.folder_path) for t in gone}
        if gone:
            core.downloads.clear_downloads(gone)
