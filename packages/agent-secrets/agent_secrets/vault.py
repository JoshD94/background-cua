"""Bitwarden CLI wrapper: unattended login (API key), unlock (master password), sync, lock.

The CLI keeps its own data directory under ~/.config/agent-secrets/bw, separate from any desktop app. The
session key is cached in a 0600 file and removed on lock. Every bw call runs under a file lock so parallel
agents do not corrupt the CLI's state file.
"""

import contextlib
import fcntl
import json
import os
import shutil
import subprocess
import time

from . import config, store


class VaultError(Exception):
    pass


def _bw_path(cfg):
    if cfg.get("bw_path"):
        return os.path.expanduser(cfg["bw_path"])
    for p in ("/opt/homebrew/bin/bw", "/usr/local/bin/bw"):
        if os.path.exists(p):
            return p
    found = shutil.which("bw")
    if not found:
        raise VaultError("bw CLI not found; install it (brew install bitwarden-cli) or set bw_path in config.json")
    return found


def _now():
    return time.time()


class Vault:
    def __init__(self, cfg=None):
        self.cfg = cfg or config.load()
        self.bw = _bw_path(self.cfg)
        self.state = config.ensure_private_dir(config.state_dir())
        self.session_file = os.path.join(self.state, "session.json")
        self._items = None
        self._folders = None

    # ---- plumbing -------------------------------------------------------------------------------------

    @contextlib.contextmanager
    def _locked(self):
        with open(os.path.join(self.state, "bw.lock"), "a") as lf:
            fcntl.flock(lf, fcntl.LOCK_EX)
            try:
                yield
            finally:
                fcntl.flock(lf, fcntl.LOCK_UN)

    def _env(self, extra=None):
        bindir = os.path.dirname(os.path.realpath(self.bw))
        env = {
            "HOME": os.path.expanduser("~"),
            "PATH": ":".join([bindir, os.path.dirname(self.bw), "/opt/homebrew/bin", "/usr/local/bin",
                              "/usr/bin", "/bin"]),
            "BITWARDENCLI_APPDATA_DIR": config.ensure_private_dir(config.bw_data_dir()),
            "BW_NOINTERACTION": "true",
            "LANG": "en_US.UTF-8",
        }
        if self.cfg.get("extra_ca_file"):
            env["NODE_EXTRA_CA_CERTS"] = os.path.expanduser(self.cfg["extra_ca_file"])
        if extra:
            env.update(extra)
        return env

    def _run(self, args, env=None, timeout=90, secrets=(), stdin_data=None):
        try:
            r = subprocess.run([self.bw] + args, env=self._env(env), input=stdin_data if stdin_data is not None else "",
                               capture_output=True, text=True, timeout=timeout)
        except subprocess.TimeoutExpired:
            raise VaultError("bw %s timed out" % args[0])
        if r.returncode != 0:
            msg = (r.stderr or r.stdout or "").strip()
            for s in secrets:
                if s:
                    msg = msg.replace(s, "[redacted]")
            raise VaultError("bw %s failed: %s" % (args[0], msg[:300]))
        return r.stdout

    def _read_session(self):
        try:
            with open(self.session_file) as f:
                return json.load(f)
        except (FileNotFoundError, ValueError):
            return None

    def _write_session(self, data):
        tmp = self.session_file + ".tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            json.dump(data, f)
        os.replace(tmp, self.session_file)

    def _drop_session(self):
        with contextlib.suppress(FileNotFoundError):
            os.unlink(self.session_file)

    # ---- state ----------------------------------------------------------------------------------------

    def raw_status(self, session_key=None):
        env = {"BW_SESSION": session_key} if session_key else None
        out = self._run(["status"], env=env, timeout=30)
        return json.loads(out)

    def status(self):
        """Model-safe status: no email, no keys."""
        sess = self._read_session()
        st = self.raw_status(sess and sess.get("key"))
        return {
            "status": st.get("status"),
            "server": st.get("serverUrl") or self.cfg.get("server_url") or "default",
            "last_sync": st.get("lastSync"),
            "idle_minutes": round((_now() - sess["last_used"]) / 60, 1) if sess else None,
            "lock_after_minutes": self.cfg["lock_after_minutes"],
            "credentials_stored": store.status(),
        }

    def configure_server(self):
        url = self.cfg.get("server_url")
        if not url:
            return
        st = self.raw_status()
        if (st.get("serverUrl") or "").rstrip("/") == url.rstrip("/"):
            return
        if st.get("status") != "unauthenticated":
            self._run(["logout"])
        self._run(["config", "server", url])

    def login(self):
        cid, csec = store.get("bw-client-id"), store.get("bw-client-secret")
        self._run(["login", "--apikey"], env={"BW_CLIENTID": cid, "BW_CLIENTSECRET": csec}, secrets=(cid, csec))

    def unlock(self):
        """Return a live session key, logging in and unlocking as needed."""
        with self._locked():
            sess = self._read_session()
            if sess:
                try:
                    if self.raw_status(sess["key"]).get("status") == "unlocked":
                        sess["last_used"] = _now()
                        self._write_session(sess)
                        return sess["key"]
                except VaultError:
                    pass
                self._drop_session()
            self.configure_server()
            if self.raw_status().get("status") == "unauthenticated":
                self.login()
            pw = store.get("bw-master-password")
            key = self._run(["unlock", "--passwordenv", "BW_PASSWORD", "--raw"],
                            env={"BW_PASSWORD": pw}, secrets=(pw,)).strip()
            if not key:
                raise VaultError("bw unlock returned no session")
            now = _now()
            self._write_session({"key": key, "unlocked_at": now, "last_used": now, "last_sync": 0})
            self._sync_locked(key)
            return key

    def _sync_locked(self, key):
        self._run(["sync"], env={"BW_SESSION": key}, timeout=120)
        sess = self._read_session() or {}
        sess["last_sync"] = _now()
        self._write_session(sess)
        self._items = None
        self._folders = None

    def sync(self):
        key = self.unlock()
        with self._locked():
            self._sync_locked(key)

    def lock(self):
        with self._locked():
            sess = self._read_session()
            try:
                self._run(["lock"], env={"BW_SESSION": sess["key"]} if sess else None, timeout=30)
            finally:
                self._drop_session()
            self._items = None

    def maintain(self):
        """Run from launchd every few minutes: lock when idle, sync when stale."""
        sess = self._read_session()
        if not sess:
            return "locked"
        idle = _now() - sess.get("last_used", 0)
        if idle > self.cfg["lock_after_minutes"] * 60:
            self.lock()
            return "locked after %d idle minutes" % (idle // 60)
        if _now() - sess.get("last_sync", 0) > self.cfg["sync_every_minutes"] * 60:
            with self._locked():
                self._sync_locked(sess["key"])
            return "synced"
        return "unlocked, idle %d min" % (idle // 60)

    # ---- items (decrypted values stay in this process) ------------------------------------------------

    def items(self, refresh=False):
        if self._items is None or refresh:
            key = self.unlock()
            with self._locked():
                self._items = json.loads(self._run(["list", "items"], env={"BW_SESSION": key}, timeout=120))
                self._folders = {f["id"]: f["name"] for f in json.loads(
                    self._run(["list", "folders"], env={"BW_SESSION": key}))}
        return self._items

    def folder_name(self, folder_id):
        if self._folders is None:
            self.items()
        return self._folders.get(folder_id) if folder_id else None

    def totp_via_cli(self, item_id):
        key = self.unlock()
        with self._locked():
            return self._run(["get", "totp", item_id], env={"BW_SESSION": key}).strip()

    # ---- test helpers (used only by the dummy-item self test) -----------------------------------------

    def create_login_item(self, name, username, password, uris, totp=None, notes=None):
        key = self.unlock()
        import base64
        item = {
            "type": 1, "name": name, "notes": notes, "favorite": False, "folderId": None,
            "login": {"username": username, "password": password, "totp": totp,
                      "uris": [{"match": None, "uri": u} for u in uris]},
        }
        enc = base64.b64encode(json.dumps(item).encode()).decode()
        with self._locked():
            out = self._run(["create", "item"], env={"BW_SESSION": key}, secrets=(password, enc), stdin_data=enc)
        self._items = None
        return json.loads(out)["id"]

    def delete_item(self, item_id, permanent=True):
        key = self.unlock()
        with self._locked():
            self._run(["delete", "item", item_id] + (["--permanent"] if permanent else []),
                      env={"BW_SESSION": key})
        self._items = None
