from concurrent.futures import ThreadPoolExecutor
import contextlib
import fcntl
import json
import os
import shutil
import subprocess
import time

from . import brave_store, config, store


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
    def __init__(self, cfg=None, name=None, server_url=None, extra_ca_file=None):
        self.cfg = cfg or config.load()
        self.name = name
        self.server_url = server_url if name else self.cfg.get("server_url")
        self.extra_ca_file = extra_ca_file if name else self.cfg.get("extra_ca_file")
        self.bw = _bw_path(self.cfg)
        self.state = config.ensure_private_dir(config.state_dir())
        suffix = "-" + name if name else ""
        self.session_file = os.path.join(self.state, "session%s.json" % suffix)
        self.lock_file = os.path.join(self.state, "bw%s.lock" % suffix)
        self._items = None
        self._folders = None
        self._last_sync_at = 0

    def _secret_key(self, kind):
        if self.name:
            return "bw-%s-%s" % (self.name, kind)
        return "bw-" + kind

    def configured(self):
        return all(store.has(self._secret_key(k)) for k in ("client-id", "client-secret", "master-password"))

    @contextlib.contextmanager
    def _locked(self):
        with open(self.lock_file, "a") as lf:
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
            "BITWARDENCLI_APPDATA_DIR": config.ensure_private_dir(config.bw_data_dir(self.name)),
            "BW_NOINTERACTION": "true",
            "LANG": "en_US.UTF-8",
        }
        if self.extra_ca_file:
            env["NODE_EXTRA_CA_CERTS"] = os.path.expanduser(self.extra_ca_file)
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

    def raw_status(self, session_key=None):
        env = {"BW_SESSION": session_key} if session_key else None
        out = self._run(["status"], env=env, timeout=30)
        return json.loads(out)

    def status(self):
        sess = self._read_session()
        st = self.raw_status(sess and sess.get("key"))
        return {
            "name": self.name or "personal",
            "status": st.get("status"),
            "server": st.get("serverUrl") or self.server_url or "default",
            "last_sync": st.get("lastSync"),
            "idle_minutes": round((_now() - sess["last_used"]) / 60, 1) if sess else None,
            "lock_after_minutes": self.cfg["lock_after_minutes"],
            "configured": self.configured(),
            "credentials_stored": store.status(),
        }

    def configure_server(self):
        url = self.server_url
        if not url:
            return
        st = self.raw_status()
        if (st.get("serverUrl") or "").rstrip("/") == url.rstrip("/"):
            return
        if st.get("status") != "unauthenticated":
            self._run(["logout"])
        self._run(["config", "server", url])

    def login(self):
        cid = store.get(self._secret_key("client-id"))
        csec = store.get(self._secret_key("client-secret"))
        self._run(["login", "--apikey"], env={"BW_CLIENTID": cid, "BW_CLIENTSECRET": csec}, secrets=(cid, csec))

    def unlock(self):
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
            pw = store.get(self._secret_key("master-password"))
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
        now = _now()
        sess = self._read_session() or {}
        sess["last_sync"] = now
        self._write_session(sess)
        self._last_sync_at = now
        self._items = None
        self._folders = None

    def sync(self):
        key = self.unlock()
        with self._locked():
            self._sync_locked(key)

    def sync_if_stale(self, min_age_seconds=15):
        sess = self._read_session() or {}
        last = max(self._last_sync_at, sess.get("last_sync") or 0)
        if last and (_now() - last) < min_age_seconds:
            return False
        self.sync()
        return True

    def lock(self):
        with self._locked():
            sess = self._read_session()
            try:
                self._run(["lock"], env={"BW_SESSION": sess["key"]} if sess else None, timeout=30)
            finally:
                self._drop_session()
            self._items = None

    def maintain(self):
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

    def _fast_key(self):
        sess = self._read_session()
        if not sess or not sess.get("key"):
            return None
        idle = _now() - sess.get("last_used", 0)
        if idle < max(60, (self.cfg["lock_after_minutes"] - 2) * 60):
            sess["last_used"] = _now()
            self._write_session(sess)
            return sess["key"]
        return None

    def _fetch_items_and_folders(self, key):
        with ThreadPoolExecutor(max_workers=2) as pool:
            f_items = pool.submit(self._run, ["list", "items"], {"BW_SESSION": key}, 120)
            f_folders = pool.submit(self._run, ["list", "folders"], {"BW_SESSION": key}, 60)
            raw = json.loads(f_items.result())
            folders = {f["id"]: f["name"] for f in json.loads(f_folders.result())}
        tag = self.name or "personal"
        for item in raw:
            item["_vault"] = tag
        return raw, folders

    def items(self, refresh=False):
        if self._items is None or refresh:
            key = self._fast_key()
            if key:
                try:
                    with self._locked():
                        self._items, self._folders = self._fetch_items_and_folders(key)
                    return self._items
                except VaultError:
                    pass
            key = self.unlock()
            with self._locked():
                self._items, self._folders = self._fetch_items_and_folders(key)
        return self._items

    def folder_name(self, folder_id):
        if self._folders is None:
            self.items()
        return self._folders.get(folder_id) if folder_id else None

    def totp_via_cli(self, item_id):
        key = self.unlock()
        with self._locked():
            return self._run(["get", "totp", item_id], env={"BW_SESSION": key}).strip()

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


class VaultPool:
    def __init__(self, cfg=None, primary=None, extras=None):
        self.cfg = cfg or config.load()
        self.primary = primary or Vault(self.cfg)
        if extras is not None:
            self.extras = list(extras)
        else:
            self.extras = [
                Vault(
                    self.cfg,
                    name=entry["name"],
                    server_url=entry.get("server_url"),
                    extra_ca_file=entry.get("extra_ca_file"),
                )
                for entry in (self.cfg.get("extra_vaults") or [])
                if isinstance(entry, dict) and entry.get("name")
            ]

    def _by_name(self, name):
        if not name or name == "personal":
            return self.primary
        for v in self.extras:
            if v.name == name:
                return v
        return self.primary

    def _active_vaults(self):
        active = []
        if self.primary.configured() or not self.extras:
            active.append(self.primary)
        for v in self.extras:
            if v.configured():
                active.append(v)
        return active

    def items(self, refresh=False):
        active = self._active_vaults()
        if len(active) <= 1:
            return active[0].items(refresh=refresh) if active else []
        merged = []
        with ThreadPoolExecutor(max_workers=len(active)) as pool:
            for chunk in pool.map(lambda v: v.items(refresh=refresh), active):
                merged.extend(chunk)
        return merged

    def folder_name(self, folder_id, vault_name=None):
        if not folder_id:
            return None
        return self._by_name(vault_name).folder_name(folder_id)

    def totp_via_cli(self, item_id, vault_name=None):
        return self._by_name(vault_name).totp_via_cli(item_id)

    def unlock(self):
        active = self._active_vaults()
        if len(active) <= 1:
            for v in active:
                v.unlock()
            return
        with ThreadPoolExecutor(max_workers=len(active)) as pool:
            list(pool.map(lambda v: v.unlock(), active))

    def sync(self):
        active = self._active_vaults()
        if len(active) <= 1:
            for v in active:
                v.sync()
            return
        with ThreadPoolExecutor(max_workers=len(active)) as pool:
            list(pool.map(lambda v: v.sync(), active))

    def sync_if_stale(self, min_age_seconds=15):
        active = self._active_vaults()
        if not active:
            return False

        def _one(v):
            try:
                return v.sync_if_stale(min_age_seconds), None
            except VaultError as e:
                return False, e

        if len(active) == 1:
            synced, err = _one(active[0])
            if err:
                raise err
            return synced
        with ThreadPoolExecutor(max_workers=len(active)) as pool:
            results = list(pool.map(_one, active))
        if all(err is not None for _, err in results):
            raise results[0][1]
        return any(synced for synced, _ in results)

    def lock(self):
        for v in [self.primary] + self.extras:
            if v.configured() or v is self.primary:
                with contextlib.suppress(VaultError):
                    v.lock()

    def maintain(self):
        parts = []
        for v in self._active_vaults():
            parts.append("%s: %s" % (v.name or "personal", v.maintain()))
        return "; ".join(parts)

    def status(self):
        configured_extras = [v for v in self.extras if v.configured()]
        with ThreadPoolExecutor(max_workers=1 + len(configured_extras)) as pool:
            f_primary = pool.submit(self.primary.status)
            f_extras = {v.name: pool.submit(v.status) for v in configured_extras}
            st = f_primary.result()
            extra_names = [v.name for v in self.extras]
            st["credentials_stored"] = store.status(extra_names)
            extra_status = []
            for v in self.extras:
                if v.configured():
                    try:
                        vs = f_extras[v.name].result()
                        extra_status.append({
                            "name": v.name,
                            "status": vs.get("status"),
                            "server": vs.get("server"),
                            "last_sync": vs.get("last_sync"),
                            "configured": True,
                        })
                    except VaultError as e:
                        extra_status.append({"name": v.name, "server": v.server_url, "configured": True, "error": str(e)})
                else:
                    extra_status.append({"name": v.name, "server": v.server_url, "configured": False, "status": "not_configured"})
        st["extra_vaults"] = extra_status
        st["brave_passwords"] = brave_store.status(self.cfg)
        return st
