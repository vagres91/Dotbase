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

from pynicotine.config import config
from pynicotine.core import core
from pynicotine.events import events
from pynicotine.pluginsystem import BasePlugin

LOSSLESS = {"flac", "wav", "aiff", "aif"}
LOSSY = {"mp3", "m4a", "ogg", "opus", "wma", "aac"}
# Other versions of a song: only wanted when the search asks for them.
VARIANTS = {"live", "remix", "cover", "karaoke", "instrumental", "acoustic", "demo", "slowed", "reverb", "sped",
            "nightcore", "edit", "mashup", "acapella", "tribute", "8d", "canlı", "akustik"}
WAITING = {"Queued", "Getting status"}
IDLE_QUIT = 90       # seconds without a word from DotBase: it was closed
SEARCH_TIME = 15     # answers keep coming for about this long
TRY_NEXT = 60        # seconds in someone's queue before trying the next person
MAX_REQUEST = 64 * 1024


def words(text):
    return re.findall(r"\w+", text.casefold())


def key_of(user, path):
    return hashlib.sha256(f"{user}\0{path}".encode("utf-8", "replace")).hexdigest()[:20]


def base_name(path):
    return path.rpartition("\\")[2]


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
        self.server = None

    def init(self):
        config.sections["searches"]["enable_history"] = False
        for option in ("notification_popup_file", "notification_popup_folder"):
            config.sections["notifications"][option] = False

        for name, callback in (
            ("server-login", self.on_login),
            ("server-disconnect", self.on_disconnect),
            ("file-search-response", self.on_result),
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
            "downloads": [self.describe(t) for t in core.downloads.transfers.values()],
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
        if search is None or not msg.list or len(search["found"]) > 1500:
            return
        for _code, path, size, _ext, attrs in msg.list:
            ext = path.rpartition(".")[2].lower()
            if ext in LOSSY:
                search["lossy"] += 1
            if ext not in LOSSLESS or not size:
                continue
            attrs = attrs if isinstance(attrs, dict) else {}
            item = {
                "id": key_of(msg.username, path), "user": msg.username, "path": path, "size": size, "ext": ext,
                "attrs": attrs, "duration": attrs.get(1), "rate": attrs.get(4), "bits": attrs.get(5),
                "free": bool(msg.freeulslots), "queue": msg.inqueue or 0, "speed": msg.ulspeed or 0,
            }
            name = set(words(base_name(path)))
            item["variants"] = (name & VARIANTS) - search["words"]
            item["score"] = (
                (40 if item["free"] else 0) - min(30, item["queue"] / 2) + min(20, item["speed"] / 200000)
                + 25 * len(name & search["words"]) / max(1, len(search["words"]))
                - 50 * bool(item["variants"]) + (5 if ext == "flac" else 0)
            )
            search["found"][item["id"]] = item

    @staticmethod
    def best_first(search):
        return sorted(search["found"].values(), key=lambda i: -i["score"])

    def op_results(self, request):
        search = self.searches.get(request.get("search"))
        if search is None:
            raise ValueError("Search again")
        shown = ("id", "user", "size", "ext", "duration", "rate", "bits", "free", "queue", "speed")
        found = []
        for item in self.best_first(search)[:40]:
            folder = item["path"].split("\\")[-3:-1]
            found.append({**{k: item[k] for k in shown}, "name": base_name(item["path"]).rpartition(".")[0],
                          "folder": " / ".join(folder)})
        return {"found": found, "total": len(search["found"]), "lossy": search["lossy"],
                "done": time.monotonic() - search["at"] > SEARCH_TIME}

    # ---------- downloads ----------

    @staticmethod
    def transfer(key):
        for item in core.downloads.transfers.values():
            if key_of(item.username, item.virtual_path) == key:
                return item
        return None

    def op_download(self, request):
        self.need_online()
        search = self.searches.get(request.get("search"))
        item = search and search["found"].get(request.get("id"))
        folder = str(request.get("folder") or "")
        if not item:
            raise ValueError("Search again")
        if not os.path.isabs(folder):
            raise ValueError("No Music folder")
        others, users = [], {item["user"]}
        for other in self.best_first(search):
            same_length = (not item["duration"] or not other["duration"]
                           or abs(item["duration"] - other["duration"]) <= 4)
            same_song = set(words(base_name(other["path"]))) >= (search["words"] & set(words(base_name(item["path"]))))
            if other["user"] not in users and same_length and same_song and other["variants"] == item["variants"]:
                users.add(other["user"])
                others.append(other)
        self.enqueue(item, others[:6], folder, item["id"])

    def enqueue(self, item, others, folder, origin):
        self.origin[item["id"]] = origin
        old = self.transfer(item["id"])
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
            for job in self.jobs.values():
                job["at"] = time.monotonic()
            return
        for key, job in list(self.jobs.items()):
            transfer = self.transfer(key)
            if transfer is None or transfer.status == "Finished" or not job["others"]:
                del self.jobs[key]
            elif transfer.status == "Transferring":
                job["at"] = time.monotonic()
            elif transfer.status not in WAITING or time.monotonic() - job["at"] > TRY_NEXT:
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
        }
        if transfer.status == "Finished":
            path, exists = core.downloads.get_complete_download_file_path(
                transfer.username, transfer.virtual_path, transfer.size, transfer.folder_path)
            out["path"] = path if exists else ""
        return out

    def op_retry(self, request):
        self.need_online()
        transfer = self.transfer(request.get("id"))
        if transfer is not None:
            core.downloads.retry_download(transfer)

    def op_remove(self, request):
        """Stops a download, or takes a finished one off the list. Finished files stay."""
        transfer = self.transfer(request.get("id"))
        if transfer is not None:
            self.jobs.pop(request.get("id"), None)
            core.downloads.clear_downloads([transfer])

    def op_clear(self, _request):
        core.downloads.clear_downloads(statuses={"Finished"})
