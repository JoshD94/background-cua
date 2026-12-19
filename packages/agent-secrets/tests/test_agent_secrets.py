import base64
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from agent_secrets import audit, config, mcp_server, store, targets, totp, uri_match
from agent_secrets.broker import Broker, Refused

PASSWORD = "fake-Pa55word-not-real"
TOTP_SECRET = base64.b32encode(b"12345678901234567890").decode()

HANDS_TREE = """App: Brave Browser (com.brave.Browser, pid 3399), in background
Windows: [0] 'Agent - Sign in' <- this state
0 standard window Agent - Sign in, Secondary Actions: Raise
\t1 text field (settable) Address and search bar, Value: example.com/login
\t2 HTML content Sign in, URL: example.com/login
\t\t3 text field (settable) Email
\t\t4 secure text field (settable) Password
\t\t5 button Sign in
\t\t6 HTML content Ads, URL: evil.example.net/frame
\t\t\t7 secure text field (settable) Password
"""


class FakeVault:
    def __init__(self, items):
        self._items = items
        self.synced = 0

    def items(self, refresh=False):
        if refresh:
            self.synced += 1
        return self._items

    def folder_name(self, fid):
        return {"f1": "Agents"}.get(fid)

    def status(self):
        return {"status": "unlocked"}


class FakeEngine:

    def __init__(self, url="https://example.com/login", kinds=None, app_id="com.brave.Browser", url_after=None):
        self.url, self.app_id, self.url_after = url, app_id, url_after
        self.kinds = kinds or {3: "text", 4: "secure", 9: "other"}
        self.filled = []
        self.inspections = 0

    def inspect(self, target):
        self.inspections += 1
        url = self.url_after if (self.url_after and self.inspections > 1) else self.url
        return {"app_id": self.app_id, "url": url, "url_lossy": False, "url_truncated": False,
                "element_kind": self.kinds.get(int(target["element"]), "other")}

    def fill(self, target, value, kind):
        self.filled.append((target["element"], value))
        return "set_value"


def login(name, uris, username="agent-test-user", password=PASSWORD, totp_value=None, iid=None, folder=None):
    return {"id": iid or name, "type": 1, "name": name, "folderId": folder,
            "login": {"username": username, "password": password, "totp": totp_value,
                      "uris": [{"uri": u, "match": None} for u in uris]}}


class TempHome(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["AGENT_SECRETS_HOME"] = os.path.join(self.tmp.name, "home")
        os.environ["AGENT_SECRETS_STATE"] = os.path.join(self.tmp.name, "state")

    def tearDown(self):
        self.tmp.cleanup()

    def broker(self, items, engine=None, **cfg):
        c = dict(config.DEFAULTS)
        c.update(cfg)
        return Broker(cfg=c, vault=FakeVault(items), engine=engine or FakeEngine())

    def audit_text(self):
        with open(audit.log_path()) as f:
            return f.read()


class UriMatchTests(unittest.TestCase):
    def m(self, uri, url, match=None, **t):
        return uri_match.uri_matches({"uri": uri, "match": match}, dict({"url": url}, **t))

    def test_domain_match_allows_subdomains_and_rejects_lookalikes(self):
        self.assertTrue(self.m("https://example.com", "https://accounts.example.com/login"))
        self.assertTrue(self.m("example.com", "https://example.com/"))
        self.assertFalse(self.m("https://example.com", "https://example.com.evil.io/login"))
        self.assertFalse(self.m("https://example.com", "https://evil-example.com/"))
        self.assertFalse(self.m("https://example.com", "https://examp1e.com/"))

    def test_multi_label_suffixes(self):
        self.assertTrue(self.m("https://shop.example.co.uk", "https://www.example.co.uk/"))
        self.assertFalse(self.m("https://a.co.uk", "https://b.co.uk/"))
        self.assertFalse(self.m("https://one.github.io", "https://two.github.io/"))

    def test_host_exact_startswith_regex_never(self):
        self.assertFalse(self.m("https://example.com", "https://a.example.com/", match=uri_match.HOST))
        self.assertTrue(self.m("https://example.com:8443", "https://example.com:8443/x", match=uri_match.HOST))
        self.assertFalse(self.m("https://example.com", "https://example.com:8443/x", match=uri_match.HOST))
        self.assertTrue(self.m("https://example.com/login", "https://example.com/login/", match=uri_match.EXACT))
        self.assertTrue(self.m("https://example.com/app", "https://example.com/app/x", match=uri_match.STARTS_WITH))
        self.assertTrue(self.m(r"^https://example\.com/", "https://example.com/a", match=uri_match.REGEX))
        self.assertFalse(self.m("https://example.com", "https://example.com/", match=uri_match.NEVER))

    def test_non_web_schemes_never_match_domain(self):
        self.assertFalse(self.m("example.com", "file://example.com/login.html"))
        self.assertFalse(self.m("example.com", "javascript://example.com/"))

    def test_lossy_urls_from_engines_that_hide_scheme_and_www(self):
        self.assertTrue(self.m("https://www.example.com", "https://example.com/", match=uri_match.HOST, lossy=True))
        self.assertTrue(self.m("https://www.example.com/login", "https://example.com/login", match=uri_match.EXACT,
                               lossy=True))
        self.assertFalse(self.m("https://example.com/login", "https://example.com/log", match=uri_match.EXACT,
                                lossy=True, truncated=True))

    def test_app_ids(self):
        u = {"uri": "macapp://com.example.Mail", "match": None}
        self.assertTrue(uri_match.uri_matches(u, {"app_id": "com.example.mail"}))
        self.assertFalse(uri_match.uri_matches(u, {"app_id": "com.example.mailer"}))
        self.assertFalse(uri_match.uri_matches(u, {"url": "https://com.example.mail/"}))


class TreeTests(unittest.TestCase):
    def test_parse_and_locate_uses_nearest_web_area(self):
        info, nodes = targets.parse_tree(HANDS_TREE)
        self.assertEqual(info["bundle_id"], "com.brave.Browser")
        node, url = targets.locate(nodes, 4)
        self.assertEqual((node["kind"], url), ("secure", "example.com/login"))
        node, url = targets.locate(nodes, 7)
        self.assertEqual((node["kind"], url), ("secure", "evil.example.net/frame"))
        node, url = targets.locate(nodes, 1)
        self.assertEqual((node["kind"], url), ("text", None))
        self.assertEqual(targets.locate(nodes, 99), (None, None))
        self.assertEqual(targets.locate(nodes, 6)[1], "evil.example.net/frame")

    def test_hands_url_normalization(self):
        self.assertEqual(targets.normalize_hands_url("example.com/a…"), ("https://example.com/a", True))


class TotpTests(unittest.TestCase):
    def test_rfc6238_vectors(self):
        uri = "otpauth://totp/x?secret=%s&digits=8" % TOTP_SECRET
        self.assertEqual(totp.code(uri, at=59), "94287082")
        self.assertEqual(totp.code(uri, at=1111111109), "07081804")
        self.assertEqual(totp.code(TOTP_SECRET, at=59), "287082")


class BrokerTests(TempHome):
    def test_fills_password_into_masked_field_on_matching_page(self):
        eng = FakeEngine()
        b = self.broker([login("Example", ["https://example.com"])], eng)
        self.assertEqual(b.fill("password", "Brave", 4), "filled")
        self.assertEqual(eng.filled, [(4, PASSWORD)])
        log = self.audit_text()
        self.assertIn('"result": "filled"', log)
        self.assertNotIn(PASSWORD, log)

    def test_refuses_lookalike_domain_even_when_item_named(self):
        eng = FakeEngine(url="https://example.com.evil.io/login")
        b = self.broker([login("Example", ["https://example.com"])], eng)
        with self.assertRaises(Refused) as cm:
            b.fill("password", "Brave", 4, item="Example")
        self.assertIn("phishing guard", str(cm.exception))
        self.assertEqual(eng.filled, [])
        self.assertIn('"result": "refused"', self.audit_text())

    def test_refuses_password_into_plain_text_field(self):
        eng = FakeEngine()
        b = self.broker([login("Example", ["https://example.com"])], eng)
        with self.assertRaises(Refused):
            b.fill("password", "Brave", 3)
        self.assertEqual(eng.filled, [])

    def test_username_into_text_field_and_not_into_buttons(self):
        eng = FakeEngine()
        b = self.broker([login("Example", ["https://example.com"])], eng)
        self.assertEqual(b.fill("username", "Brave", 3), "filled")
        with self.assertRaises(Refused):
            b.fill("username", "Brave", 9)
        self.assertEqual(eng.filled, [(3, "agent-test-user")])

    def test_totp_is_computed_and_filled(self):
        eng = FakeEngine(kinds={3: "text"})
        b = self.broker([login("Example", ["https://example.com"], totp_value=TOTP_SECRET)], eng)
        self.assertEqual(b.fill("totp", "Brave", 3), "filled")
        self.assertRegex(eng.filled[0][1], r"^\d{6}$")
        self.assertNotIn(eng.filled[0][1], self.audit_text())

    def test_ambiguous_items_need_an_id(self):
        eng = FakeEngine()
        items = [login("A", ["https://example.com"], iid="id-a"), login("B", ["https://example.com"], iid="id-b")]
        b = self.broker(items, eng)
        with self.assertRaises(Refused) as cm:
            b.fill("password", "Brave", 4)
        self.assertIn("several items", str(cm.exception))
        self.assertEqual(b.fill("password", "Brave", 4, item="id-b"), "filled")

    def test_native_app_needs_macapp_uri(self):
        eng = FakeEngine(url=None, app_id="com.example.Mail")
        items = [login("Web", ["https://example.com"]), login("Mail", ["macapp://com.example.Mail"])]
        b = self.broker(items, eng)
        self.assertEqual(b.fill("password", "Mail", 4), "filled")
        eng2 = FakeEngine(url=None, app_id="com.other.App")
        with self.assertRaises(Refused):
            self.broker(items, eng2).fill("password", "Other", 4, item="Mail")

    def test_browser_app_id_never_matches_web_content(self):
        eng = FakeEngine(url="https://evil.test/", app_id="com.brave.Browser")
        b = self.broker([login("Browser", ["macapp://com.brave.Browser"])], eng)
        with self.assertRaises(Refused):
            b.fill("password", "Brave", 4)

    def test_policy_folders_and_denylist(self):
        items = [login("Agent", ["https://example.com"], folder="f1", iid="i1"),
                 login("Bank", ["https://bank.test"], iid="i2")]
        b = self.broker(items, FakeEngine(), allowed_folders=["Agents"])
        self.assertEqual([i["name"] for i in b.list_credentials()], ["Agent"])
        b = self.broker(items, FakeEngine(url="https://bank.test/"), denied_items=["bank"])
        with self.assertRaises(Refused):
            b.fill("password", "Brave", 4)

    def test_list_never_contains_secrets(self):
        b = self.broker([login("Example", ["https://example.com"], totp_value=TOTP_SECRET)])
        out = json.dumps(b.list_credentials())
        self.assertNotIn(PASSWORD, out)
        self.assertNotIn(TOTP_SECRET, out)
        self.assertNotIn("agent-test-user", out)
        self.assertIn("https://example.com", out)

    def test_rate_limit(self):
        b = self.broker([login("Example", ["https://example.com"])], FakeEngine(), max_fills_per_minute=2)
        b.fill("password", "Brave", 4)
        b.fill("password", "Brave", 4)
        with self.assertRaises(Refused):
            b.fill("password", "Brave", 4)

    def test_page_change_during_fill_is_reported(self):
        eng = FakeEngine(url_after="https://evil.test/")
        b = self.broker([login("Example", ["https://example.com"])], eng)
        with self.assertRaises(Refused) as cm:
            b.fill("password", "Brave", 4)
        self.assertIn("page changed", str(cm.exception))
        self.assertIn("filled_but_page_changed", self.audit_text())

    def test_mcp_results_never_carry_values(self):
        eng = FakeEngine()
        b = self.broker([login("Example", ["https://example.com"], totp_value=TOTP_SECRET)], eng)
        for name, args in [("fill_credential", {"app": "Brave", "element": 4, "field": "password"}),
                           ("get_totp", {"app": "Brave", "element": 3}),
                           ("list_credentials", {})]:
            out = mcp_server.run_tool(b, name, args)
            for v in [x[1] for x in eng.filled] + [PASSWORD]:
                self.assertNotIn(v, out)


class ResolveTests(TempHome):
    def test_resolve_applies_the_same_guards(self):
        b = self.broker([login("Example", ["https://example.com"])])
        ok = {"url": "https://example.com/login", "app_id": "com.brave.Browser", "element_kind": "secure"}
        self.assertEqual(b.resolve("password", ok, context={"engine": "test"}), PASSWORD)
        with self.assertRaises(Refused):
            b.resolve("password", dict(ok, url="https://example.com.evil.io/"))
        with self.assertRaises(Refused):
            b.resolve("password", dict(ok, element_kind="text"))
        log = self.audit_text()
        self.assertIn("released_to_engine", log)
        self.assertNotIn(PASSWORD, log)


class StoreTests(TempHome):
    def test_put_get_and_permissions(self):
        store.put("bw-master-password", "x-not-real")
        p = os.path.join(config.secrets_dir(), "bw-master-password")
        self.assertEqual(oct(os.stat(p).st_mode & 0o777), "0o600")
        self.assertEqual(oct(os.stat(config.secrets_dir()).st_mode & 0o777), "0o700")
        self.assertEqual(store.get("bw-master-password"), "x-not-real")
        os.chmod(p, 0o644)
        with self.assertRaises(store.StoreError):
            store.get("bw-master-password")

    def test_unknown_names_rejected(self):
        with self.assertRaises(store.StoreError):
            store.get("../../.ssh/id_ed25519")

    def test_audit_refuses_secret_fields(self):
        with self.assertRaises(ValueError):
            audit.record("x", password="nope")

    def test_extra_vault_secret_names_and_brave_key(self):
        store.put("bw-alora-client-id", "user.test")
        store.put("bw-alora-client-secret", "sec-test")
        store.put("bw-alora-master-password", "mp-test")
        store.put("brave-safe-storage", "bss-test")
        self.assertEqual(store.get("bw-alora-client-id"), "user.test")
        self.assertEqual(store.get("brave-safe-storage"), "bss-test")
        st = store.status(["alora"])
        self.assertTrue(st["bw-alora-client-id"])
        self.assertTrue(st["brave-safe-storage"])
        with self.assertRaises(store.StoreError):
            store.put("bw-../evil-master-password", "nope")


class MultiVaultAndBraveTests(TempHome):
    def _make_brave_db(self, rows):
        import sqlite3
        db = os.path.join(self.tmp.name, "Login Data")
        conn = sqlite3.connect(db)
        conn.execute(
            "CREATE TABLE logins (origin_url TEXT, action_url TEXT, username_value TEXT, "
            "password_value BLOB, blacklisted_by_user INTEGER, times_used INTEGER, date_last_used INTEGER)"
        )
        for origin, action, user, pw, bl in rows:
            conn.execute("INSERT INTO logins VALUES (?, ?, ?, ?, ?, 1, 100)", (origin, action, user, pw, bl))
        conn.commit()
        conn.close()
        return db

    def test_vault_pool_merges_configured_vaults_and_skips_unconfigured(self):
        from agent_secrets.vault import VaultPool

        class DummyNamedVault(FakeVault):
            def __init__(self, name, items, is_configured=True):
                super().__init__(items)
                self.name = name
                self._configured = is_configured

            def configured(self):
                return self._configured

        primary = DummyNamedVault(None, [dict(login("PersonalSite", ["https://personal.example.com"]), _vault="personal")], True)
        alora = DummyNamedVault("alora", [dict(login("AloraSite", ["https://board.alorawork.com"]), _vault="alora")], True)
        unconfigured = DummyNamedVault("unused", [dict(login("ShouldNotAppear", ["https://nope.example.com"]), _vault="unused")], False)
        pool = VaultPool(cfg=dict(config.DEFAULTS, brave_passwords=False), primary=primary, extras=[alora, unconfigured])
        b = Broker(cfg=dict(config.DEFAULTS, brave_passwords=False), vault=pool, engine=FakeEngine())
        listed = b.list_credentials()
        names = [x["name"] for x in listed]
        self.assertEqual(names, ["AloraSite", "PersonalSite"])
        by_name = {x["name"]: x["vault"] for x in listed}
        self.assertEqual(by_name["AloraSite"], "alora")
        self.assertEqual(by_name["PersonalSite"], "personal")

    def test_brave_saved_passwords_dedup_lazy_fill_and_phishing_guard(self):
        db = self._make_brave_db([
            ("https://example.com/login", "", "agent-test-user", b"plain-dup", 0),
            ("https://sub.example.com/login", "", "agent-test-user", b"sub-secret", 0),
            ("https://braveonly.example.org/sign-in", "", "josh@example.org", b"brave-secret-123", 0),
            ("https://blocked.example.org/", "", "x", b"ignored", 1),
        ])
        b = self.broker(
            [login("Example", ["https://example.com"], username="agent-test-user")],
            engine=FakeEngine(url="https://braveonly.example.org/sign-in"),
            brave_passwords=True,
            brave_login_data_path=db,
        )
        listed = b.list_credentials()
        self.assertEqual(len(listed), 3)
        brave_entry = next(x for x in listed if "braveonly.example.org" in x["name"])
        self.assertEqual(brave_entry["vault"], "brave")
        self.assertNotIn("brave-secret-123", json.dumps(listed))
        ok = {"url": "https://braveonly.example.org/sign-in", "app_id": "com.brave.Browser", "element_kind": "secure"}
        self.assertEqual(b.resolve("password", ok, context={"engine": "test"}), "brave-secret-123")
        with self.assertRaises(Refused):
            b.resolve("password", dict(ok, url="https://braveonly.example.org.evil.io/"))
        self.assertNotIn("brave-secret-123", self.audit_text())


class VaultHardeningRegressionTests(TempHome):
    def test_regression_blocker1_no_concurrent_data_json_access(self):
        import stat
        import threading
        import time
        from unittest.mock import patch
        from agent_secrets.vault import Vault

        v = Vault(cfg=dict(config.DEFAULTS, bw_path="/bin/true"))
        now = time.time()
        v._write_session({"key": "k1", "unlocked_at": now, "last_used": now, "last_sync": now})
        live_dir = config.ensure_private_dir(config.bw_data_dir(None))
        live_data = os.path.join(live_dir, "data.json")
        with open(live_data, "w") as f:
            f.write('{"global": {"ok": true}}')
        os.chmod(live_data, 0o664)

        items_started = threading.Event()
        seen = {}

        def fake_run(self_v, args, env=None, timeout=90, secrets=(), stdin_data=None):
            appdata = (env or {}).get("BITWARDENCLI_APPDATA_DIR") or live_dir
            if args == ["list", "items"]:
                with open(live_data, "w") as f:
                    f.write('{"global":')
                items_started.set()
                time.sleep(0.06)
                with open(live_data, "w") as f:
                    f.write('{"global": {"ok": true}}')
                return json.dumps([login("Example", ["https://example.com"], folder="f1")])
            if args == ["list", "folders"]:
                items_started.wait(0.5)
                target_data = os.path.join(appdata, "data.json")
                with open(target_data) as f:
                    seen["payload"] = json.loads(f.read())
                seen["appdata"] = appdata
                seen["dir_mode"] = stat.S_IMODE(os.stat(appdata).st_mode)
                seen["file_mode"] = stat.S_IMODE(os.stat(target_data).st_mode)
                return json.dumps([{"id": "f1", "name": "Agents"}])
            return "{}"

        with patch.object(Vault, "_run", fake_run):
            items = v.items(include_folders=True)
        self.assertEqual(len(items), 1)
        self.assertEqual(seen["payload"], {"global": {"ok": True}})
        self.assertNotEqual(os.path.realpath(seen["appdata"]), os.path.realpath(live_dir))
        self.assertTrue(os.path.realpath(seen["appdata"]).startswith(os.path.realpath(v.state)))
        self.assertEqual(seen["dir_mode"], 0o700)
        self.assertEqual(seen["file_mode"], 0o600)
        self.assertFalse(os.path.exists(seen["appdata"]))

    def test_regression_blocker2_session_json_no_toctou_lost_update(self):
        import fcntl
        import threading
        import time
        from unittest.mock import patch
        from agent_secrets.vault import Vault

        v = Vault(cfg=dict(config.DEFAULTS, bw_path="/bin/true"))
        now = time.time()
        old_used = now - 10
        v._write_session({"key": "k1", "unlocked_at": old_used, "last_used": old_used, "last_sync": 100})

        def fake_run(self_v, args, env=None, timeout=90, secrets=(), stdin_data=None):
            if args == ["list", "items"]:
                return json.dumps([login("Example", ["https://example.com"])])
            if args == ["list", "folders"]:
                return "[]"
            return "{}"

        err = []

        def worker():
            try:
                with patch.object(Vault, "_run", fake_run):
                    v.items()
            except BaseException as e:
                err.append(e)

        with open(v.lock_file, "a") as lf:
            fcntl.flock(lf, fcntl.LOCK_EX)
            t = threading.Thread(target=worker)
            t.start()
            time.sleep(0.06)
            mid = v._read_session()
            v._write_session({"key": "k1", "unlocked_at": old_used, "last_used": now, "last_sync": 99999})
            fcntl.flock(lf, fcntl.LOCK_UN)
        t.join(timeout=5)
        self.assertEqual(err, [])
        self.assertEqual(mid["last_used"], old_used)
        self.assertEqual(v._read_session()["last_sync"], 99999)

    def test_regression_shouldfix3_status_acquires_lock(self):
        import fcntl
        import threading
        import time
        from unittest.mock import patch
        from agent_secrets.vault import Vault

        v = Vault(cfg=dict(config.DEFAULTS, bw_path="/bin/true"))
        called_at = []

        def fake_run(self_v, args, env=None, timeout=90, secrets=(), stdin_data=None):
            called_at.append(time.monotonic())
            return json.dumps({"status": "locked", "serverUrl": "https://vault.test", "lastSync": None})

        def worker():
            with patch.object(Vault, "_run", fake_run):
                v.status()

        with open(v.lock_file, "a") as lf:
            fcntl.flock(lf, fcntl.LOCK_EX)
            t = threading.Thread(target=worker)
            t.start()
            time.sleep(0.06)
            released_at = time.monotonic()
            fcntl.flock(lf, fcntl.LOCK_UN)
        t.join(timeout=5)
        self.assertEqual(len(called_at), 1)
        self.assertGreaterEqual(called_at[0], released_at - 0.005)

    def test_regression_shouldfix4_non_session_errors_do_not_retry_and_locked_drops_session(self):
        import time
        from unittest.mock import patch
        from agent_secrets.vault import Vault, VaultError

        v = Vault(cfg=dict(config.DEFAULTS, bw_path="/bin/true"))
        now = time.time()
        v._write_session({"key": "k1", "unlocked_at": now, "last_used": now, "last_sync": now})
        calls = []

        def timeout_run(self_v, args, env=None, timeout=90, secrets=(), stdin_data=None):
            calls.append(tuple(args))
            raise VaultError("bw get timed out")

        with patch.object(Vault, "_run", timeout_run), patch.object(Vault, "unlock") as mock_unlock:
            with self.assertRaises(VaultError):
                v.totp_via_cli("item-1")
        self.assertEqual(calls, [("get", "totp", "item-1")])
        mock_unlock.assert_not_called()

        calls.clear()

        def not_found_run(self_v, args, env=None, timeout=90, secrets=(), stdin_data=None):
            calls.append(tuple(args))
            raise VaultError("bw get failed: Not found.")

        with patch.object(Vault, "_run", not_found_run), patch.object(Vault, "unlock") as mock_unlock:
            with self.assertRaises(VaultError):
                v.totp_via_cli("item-1")
        self.assertEqual(calls, [("get", "totp", "item-1")])
        mock_unlock.assert_not_called()

        calls.clear()
        v2 = Vault(cfg=dict(config.DEFAULTS, bw_path="/bin/true"))
        v2._write_session({"key": "stale", "unlocked_at": now, "last_used": now, "last_sync": now})
        session_existed_in_unlock = []

        def locked_run(self_v, args, env=None, timeout=90, secrets=(), stdin_data=None):
            calls.append((tuple(args), (env or {}).get("BW_SESSION")))
            if (env or {}).get("BW_SESSION") == "stale":
                raise VaultError("bw list failed: Vault is locked.")
            return json.dumps([login("Example", ["https://example.com"])])

        def fake_unlock(self_v):
            session_existed_in_unlock.append(os.path.exists(self_v.session_file))
            self_v._write_session({"key": "renewed", "unlocked_at": now, "last_used": now, "last_sync": now})
            return "renewed"

        with patch.object(Vault, "_run", locked_run), patch.object(Vault, "unlock", fake_unlock):
            items = v2.items()
        self.assertEqual(len(items), 1)
        self.assertEqual(session_existed_in_unlock, [False])
        self.assertEqual(calls, [(("list", "items"), "stale"), (("list", "items"), "renewed")])

    def test_regression_shouldfix5_internal_typeerror_not_swallowed(self):
        import time
        from unittest.mock import patch
        from agent_secrets.vault import Vault, VaultPool

        calls = []

        def null_folders_run(self_v, args, env=None, timeout=90, secrets=(), stdin_data=None):
            calls.append(tuple(args))
            if args == ["list", "items"]:
                return json.dumps([login("Example", ["https://example.com"], folder="f1")])
            if args == ["list", "folders"]:
                return "null"
            return "{}"

        v = Vault(cfg=dict(config.DEFAULTS, bw_path="/bin/true"))
        now = time.time()
        v._write_session({"key": "k1", "unlocked_at": now, "last_used": now, "last_sync": now})
        pool = VaultPool(cfg=dict(config.DEFAULTS, bw_path="/bin/true", brave_passwords=False), primary=v, extras=[])
        b = Broker(cfg=dict(config.DEFAULTS, bw_path="/bin/true", brave_passwords=False), vault=pool, engine=FakeEngine())
        with patch.object(Vault, "_run", null_folders_run):
            with self.assertRaises(TypeError):
                b.list_credentials()
        self.assertEqual(calls.count(("list", "items")), 1)

    def test_regression_shouldfix6_lock_clears_folders_and_external_lock_invalidates_memory(self):
        import time
        from unittest.mock import patch
        from agent_secrets.vault import Vault, VaultError

        now = time.time()
        v = Vault(cfg=dict(config.DEFAULTS, bw_path="/bin/true"))
        v._write_session({"key": "k1", "unlocked_at": now, "last_used": now, "last_sync": now})

        def ok_run(self_v, args, env=None, timeout=90, secrets=(), stdin_data=None):
            if args == ["list", "items"]:
                return json.dumps([login("Example", ["https://example.com"], folder="f1")])
            if args == ["list", "folders"]:
                return json.dumps([{"id": "f1", "name": "Agents"}])
            if args == ["lock"]:
                return ""
            return "{}"

        with patch.object(Vault, "_run", ok_run):
            v.items(include_folders=True)
            self.assertEqual(v.folder_name("f1"), "Agents")
            v.lock()
        self.assertIsNone(v._items)
        self.assertIsNone(v._folders)

        v2 = Vault(cfg=dict(config.DEFAULTS, bw_path="/bin/true"))
        v2._write_session({"key": "k1", "unlocked_at": now, "last_used": now, "last_sync": now})
        with patch.object(Vault, "_run", ok_run):
            self.assertEqual(len(v2.items(include_folders=True)), 1)
            self.assertEqual(v2.folder_name("f1"), "Agents")
        os.unlink(v2.session_file)

        def fail_unlock(self_v):
            raise VaultError("locked externally")

        with patch.object(Vault, "unlock", fail_unlock):
            with self.assertRaises(VaultError):
                v2.items()
            with self.assertRaises(VaultError):
                v2.folder_name("f1")

    def test_regression_nits_private_tmp_idle_and_redaction(self):
        import subprocess
        import time
        from unittest.mock import patch
        from agent_secrets.vault import Vault, VaultError

        v = Vault(cfg=dict(config.DEFAULTS, bw_path="/bin/true"))
        stale_tmp = os.path.join(v.state, "bw-tmp.personal.stale")
        os.makedirs(stale_tmp, mode=0o700)
        self.assertEqual(v.maintain(), "locked")
        self.assertFalse(os.path.exists(stale_tmp))

        def echo_err(*a, **kw):
            return subprocess.CompletedProcess(a[0], 1, "", "failed with session-secret-xyz")

        with patch("subprocess.run", echo_err):
            with self.assertRaises(VaultError) as cm:
                v._run(["list", "items"], env={"BW_SESSION": "session-secret-xyz"})
        self.assertNotIn("session-secret-xyz", str(cm.exception))
        self.assertIn("[redacted]", str(cm.exception))

        v_idle = Vault(cfg=dict(config.DEFAULTS, bw_path="/bin/true", lock_after_minutes=30))
        old = time.time() - 3600
        v_idle._write_session({"key": "old-key", "unlocked_at": old, "last_used": old, "last_sync": old})
        calls = []

        def idle_run(self_v, args, env=None, timeout=90, secrets=(), stdin_data=None):
            calls.append((tuple(args), (env or {}).get("BW_SESSION")))
            return json.dumps([login("Example", ["https://example.com"])])

        with patch.object(Vault, "_run", idle_run), patch.object(Vault, "unlock", return_value="fresh-key") as mock_unlock:
            v_idle.items()
        mock_unlock.assert_called_once()
        self.assertEqual(calls, [(("list", "items"), "fresh-key")])


class LiveParityMultiVaultTests(TempHome):
    def _fixture_pool(self, primary_items, alora_items, primary_locked=False,
                      alora_offline_sync=False, primary_after_sync=None, alora_delay=0.0):
        import time
        from agent_secrets.vault import Vault, VaultError, VaultPool

        now = time.time()
        cfg = dict(config.DEFAULTS, bw_path="/bin/true", brave_passwords=False)
        p = Vault(cfg=cfg)
        a = Vault(cfg=cfg, name="alora", server_url="https://vault.alora.test")
        if not primary_locked:
            p._write_session({"key": "pk", "unlocked_at": now, "last_used": now, "last_sync": now - 60})
        a._write_session({"key": "ak", "unlocked_at": now, "last_used": now, "last_sync": now - 60})

        state = {
            "p_items": list(primary_items),
            "a_items": list(alora_items),
            "calls": [],
            "p_unlocked": not primary_locked,
        }

        def fake_run(self_v, args, env=None, timeout=90, secrets=(), stdin_data=None):
            vname = self_v.name or "personal"
            state["calls"].append((vname, tuple(args)))
            if vname == "alora" and alora_delay:
                time.sleep(alora_delay)
            if args == ["status"]:
                st = "unlocked" if (vname == "alora" or state["p_unlocked"]) else "locked"
                return json.dumps({"status": st, "serverUrl": "https://vault.test", "lastSync": "2026-12-19"})
            if args[:1] == ["unlock"]:
                state["p_unlocked"] = True
                return "pk-new"
            if args == ["sync"]:
                if vname == "alora" and alora_offline_sync:
                    raise VaultError("bw sync failed: network offline")
                if vname == "personal" and primary_after_sync is not None:
                    state["p_items"] = list(primary_after_sync)
                return ""
            if args == ["list", "items"]:
                return json.dumps(state["a_items"] if vname == "alora" else state["p_items"])
            if args == ["list", "folders"]:
                return json.dumps([{"id": "f1", "name": "Agents"}])
            return "{}"

        pool = VaultPool(cfg=cfg, primary=p, extras=[a])
        return cfg, pool, fake_run, state

    def test_parity_equivalent_domains_uriless_and_multi_vault_ranking(self):
        from unittest.mock import patch
        from agent_secrets.vault import Vault

        p_items = [
            login("Apple Personal", ["https://icloud.com"], password="pw-apple", iid="id-apple", folder="f1"),
            login("X Personal", ["https://twitter.com"], password="pw-x", iid="id-x"),
            login("Acme", [], password="pw-acme-uriless", iid="id-acme-name"),
            login("portal.example.org", [], password="pw-portal-dom", iid="id-portal"),
            login("GitHub Personal", ["https://github.com"], password="pw-gh-p", iid="id-gh-p"),
            login("Alora Board Personal", ["https://board.alorawork.com"], password="pw-alora-p", iid="id-alora-p"),
            login("Dup One", ["https://dup.example.com"], password="pw-dup1", iid="id-dup1"),
            login("Dup Two", ["https://dup.example.com"], password="pw-dup2", iid="id-dup2"),
            login("Base Example", ["https://example.com"], password="pw-base", iid="id-base"),
        ]
        a_items = [
            login("GitHub Work", ["https://github.com"], password="pw-gh-a", iid="id-gh-a"),
            login("Alora Board Work", ["https://board.alorawork.com"], password="pw-alora-a", iid="id-alora-a"),
            login("Exact Sub Example", ["https://app.example.com"], password="pw-sub-a", iid="id-sub-a"),
        ]
        cfg, pool, fake_run, state = self._fixture_pool(p_items, a_items)
        b = Broker(cfg=cfg, vault=pool, engine=FakeEngine())
        facts = lambda url: {"url": url, "app_id": "com.brave.Browser", "element_kind": "secure"}

        with patch.object(Vault, "_run", fake_run), patch.object(Vault, "configured", return_value=True):
            self.assertEqual(b.resolve("password", facts("https://idmsa.apple.com/auth")), "pw-apple")
            self.assertEqual(b.resolve("password", facts("https://x.com/i/flow/login")), "pw-x")
            self.assertEqual(b.resolve("password", facts("https://acme.com/login")), "pw-acme-uriless")
            self.assertEqual(b.resolve("password", facts("https://portal.example.org/signin")), "pw-portal-dom")
            self.assertEqual(b.resolve("password", facts("https://github.com/login")), "pw-gh-p")
            self.assertEqual(b.resolve("password", facts("https://board.alorawork.com/login")), "pw-alora-a")
            self.assertEqual(b.resolve("password", facts("https://app.example.com/login")), "pw-sub-a")

            with self.assertRaises(Refused):
                b.resolve("password", facts("https://acme.evil/login"))
            with self.assertRaises(Refused):
                b.resolve("password", facts("https://sub.acme.com/login"))
            with self.assertRaises(Refused) as cm:
                b.resolve("password", facts("https://dup.example.com/login"))
            self.assertIn("several items match", str(cm.exception))

            self.assertEqual([c for c in state["calls"] if c[1] == ("list", "folders")], [])

            gh_list = b.list_credentials(url="https://github.com")
            self.assertEqual([x["id"] for x in gh_list], ["id-gh-p", "id-gh-a"])
            alora_list = b.list_credentials(url="https://board.alorawork.com")
            self.assertEqual([x["id"] for x in alora_list], ["id-alora-a", "id-alora-p"])
            apple_list = b.list_credentials(query="apple")
            self.assertEqual([x["id"] for x in apple_list], ["id-apple"])
            self.assertEqual(apple_list[0]["folder"], "Agents")
            tw_list = b.list_credentials(query="twitter")
            self.assertEqual([x["id"] for x in tw_list], ["id-x"])

    def test_parity_locked_vault_auto_resync_and_offline_vault(self):
        from unittest.mock import patch
        from agent_secrets.vault import Vault

        store.put("bw-client-id", "cid")
        store.put("bw-client-secret", "csec")
        store.put("bw-master-password", "mpw")
        initial_p = [login("OldSite", ["https://old.example.com"], password="pw-old", iid="id-old")]
        synced_p = initial_p + [login("FreshSite", ["https://fresh.example.com"], password="pw-fresh", iid="id-fresh")]
        a_items = [login("WorkOnly", ["https://work.example.com"], password="pw-work", iid="id-work")]

        cfg, pool, fake_run, state = self._fixture_pool(
            initial_p, a_items, primary_locked=True, alora_offline_sync=True, primary_after_sync=synced_p, alora_delay=0.02
        )
        b = Broker(cfg=cfg, vault=pool, engine=FakeEngine())
        facts = lambda url: {"url": url, "app_id": "com.brave.Browser", "element_kind": "secure"}

        with patch.object(Vault, "_run", fake_run), patch.object(Vault, "configured", return_value=True):
            self.assertEqual(b.resolve("password", facts("https://fresh.example.com/login")), "pw-fresh")
            self.assertEqual(b.resolve("password", facts("https://work.example.com/login")), "pw-work")
            self.assertTrue(any(c == ("personal", ("sync",)) for c in state["calls"]))

    def test_r2_blocker1_cache_token_none_after_external_lock_race(self):
        import time
        from unittest.mock import patch
        from agent_secrets.vault import Vault, VaultError

        now = time.time()
        v = Vault(cfg=dict(config.DEFAULTS, bw_path="/bin/true"))

        def fake_unlock(self_v):
            self_v._write_session({"key": "k1", "unlocked_at": now, "last_used": now, "last_sync": now})
            os.unlink(self_v.session_file)
            return "k1"

        def ok_run(self_v, args, env=None, timeout=90, secrets=(), stdin_data=None):
            if args == ["list", "items"]:
                return json.dumps([login("Example", ["https://example.com"], password="pw1", folder="f1")])
            if args == ["list", "folders"]:
                return json.dumps([{"id": "f1", "name": "SecretFolder"}])
            return "{}"

        with patch.object(Vault, "unlock", fake_unlock), patch.object(Vault, "_run", ok_run):
            v.items(include_folders=True)

        def fail_unlock(self_v):
            raise VaultError("locked externally")

        with patch.object(Vault, "unlock", fail_unlock):
            with self.assertRaises(VaultError):
                v.items()
            with self.assertRaises(VaultError):
                v.folder_name("f1")

    def test_r2_blocker1_delete_and_create_clear_folders_cache(self):
        import time
        from unittest.mock import patch
        from agent_secrets.vault import Vault, VaultError

        now = time.time()

        def ok_run(self_v, args, env=None, timeout=90, secrets=(), stdin_data=None):
            if args == ["list", "items"]:
                return json.dumps([login("Example", ["https://example.com"], folder="f1")])
            if args == ["list", "folders"]:
                return json.dumps([{"id": "f1", "name": "SecretFolder"}])
            if args[:2] == ["create", "item"]:
                return json.dumps({"id": "new-1"})
            return "{}"

        def fail_unlock(self_v):
            raise VaultError("locked externally")

        for op in ("delete", "create"):
            v = Vault(cfg=dict(config.DEFAULTS, bw_path="/bin/true"))
            v._write_session({"key": "k1", "unlocked_at": now, "last_used": now, "last_sync": now})
            with patch.object(Vault, "_run", ok_run), patch.object(Vault, "unlock", return_value="k1"):
                v.items(include_folders=True)
                self.assertEqual(v.folder_name("f1"), "SecretFolder")
                if op == "delete":
                    v.delete_item("item-1")
                else:
                    v.create_login_item("New", "u", "p", ["https://example.com"])
            os.unlink(v.session_file)
            with patch.object(Vault, "unlock", fail_unlock):
                with self.assertRaises(VaultError):
                    v.folder_name("f1")

    def test_r2_blocker2_cleanup_stale_tmp_no_cross_vault_prefix_collision(self):
        import threading
        import time
        from unittest.mock import patch
        from agent_secrets.vault import Vault

        now = time.time()
        v_alora = Vault(cfg=dict(config.DEFAULTS, bw_path="/bin/true"), name="alora")
        v_dev = Vault(cfg=dict(config.DEFAULTS, bw_path="/bin/true"), name="alora-dev")
        v_dev._write_session({"key": "kd", "unlocked_at": now, "last_used": now, "last_sync": now})
        dev_dir = config.ensure_private_dir(config.bw_data_dir("alora-dev"))
        with open(os.path.join(dev_dir, "data.json"), "w") as f:
            f.write('{"ok": true}')

        stale_alora = os.path.join(v_alora.state, v_alora._tmp_prefix() + "stale")
        os.makedirs(stale_alora, mode=0o700)

        folders_ready = threading.Event()
        maintain_done = threading.Event()
        err = []

        def fake_run(self_v, args, env=None, timeout=90, secrets=(), stdin_data=None):
            if args == ["list", "items"]:
                return json.dumps([login("DevSite", ["https://dev.example.com"], folder="f1")])
            if args == ["list", "folders"]:
                folders_ready.set()
                maintain_done.wait(2.0)
                appdata = (env or {}).get("BITWARDENCLI_APPDATA_DIR")
                with open(os.path.join(appdata, "data.json")) as f:
                    json.load(f)
                return json.dumps([{"id": "f1", "name": "DevFolder"}])
            return "{}"

        def dev_worker():
            try:
                with patch.object(Vault, "_run", fake_run):
                    v_dev.items(include_folders=True)
            except BaseException as e:
                err.append(e)

        t = threading.Thread(target=dev_worker)
        t.start()
        self.assertTrue(folders_ready.wait(2.0))
        self.assertEqual(v_alora.maintain(), "locked")
        maintain_done.set()
        t.join(timeout=5)
        self.assertEqual(err, [])
        self.assertFalse(os.path.exists(stale_alora))

    def test_r2_shouldfix3_long_bw_error_still_triggers_session_recovery(self):
        import subprocess
        import time
        from unittest.mock import patch
        from agent_secrets.vault import Vault, _is_session_error

        now = time.time()
        v = Vault(cfg=dict(config.DEFAULTS, bw_path="/bin/true"))
        v._write_session({"key": "stale", "unlocked_at": now, "last_used": now, "last_sync": now})
        long_stderr = (
            'Error creating lowdb storage adapter, "Malformed JSON in file: /tmp/x/data.json\n'
            'Unexpected end of JSON input"; emptying data file.\n'
            'Writing backup of data file to /tmp/x/data.json.bak\n'
            'Error while creating data file backup, "Malformed JSON in file: /tmp/x/data.json\n'
            'Unexpected end of JSON input"; continuing.\n'
            'You are not logged in.\n'
        )
        self.assertGreater(len(long_stderr), 320)

        calls = []

        def fake_sp_run(cmd, env=None, input=None, capture_output=True, text=True, timeout=90):
            calls.append((tuple(cmd[1:]), (env or {}).get("BW_SESSION")))
            if (env or {}).get("BW_SESSION") == "stale":
                return subprocess.CompletedProcess(cmd, 1, "", long_stderr)
            return subprocess.CompletedProcess(cmd, 0, json.dumps([login("Example", ["https://example.com"])]), "")

        def fake_unlock(self_v):
            self_v._write_session({"key": "fresh", "unlocked_at": now, "last_used": now, "last_sync": now})
            return "fresh"

        with patch("subprocess.run", fake_sp_run):
            with self.assertRaises(Exception) as cm:
                v._run(["list", "items"], env={"BW_SESSION": "stale"})
        self.assertTrue(_is_session_error(cm.exception))

        calls.clear()
        with patch("subprocess.run", fake_sp_run), patch.object(Vault, "unlock", fake_unlock):
            items = v.items()
        self.assertEqual(len(items), 1)
        self.assertEqual(calls, [(("list", "items"), "stale"), (("list", "items"), "fresh")])

    def test_r2_shouldfix4_maintain_idle_lock_no_toctou(self):
        import fcntl
        import threading
        import time
        from unittest.mock import patch
        from agent_secrets.vault import Vault

        now = time.time()
        v = Vault(cfg=dict(config.DEFAULTS, bw_path="/bin/true", lock_after_minutes=30, sync_every_minutes=60))
        v._write_session({"key": "old", "unlocked_at": now - 3600, "last_used": now - 3600, "last_sync": now - 3600})
        res = []
        lock_calls = []

        def fake_run(self_v, args, env=None, timeout=90, secrets=(), stdin_data=None):
            if args == ["lock"]:
                lock_calls.append(env)
            return ""

        def worker():
            with patch.object(Vault, "_run", fake_run):
                res.append(v.maintain())

        with open(v.lock_file, "a") as lf:
            fcntl.flock(lf, fcntl.LOCK_EX)
            t = threading.Thread(target=worker)
            t.start()
            time.sleep(0.06)
            v._write_session({"key": "fresh", "unlocked_at": now, "last_used": now, "last_sync": now})
            fcntl.flock(lf, fcntl.LOCK_UN)
        t.join(timeout=5)
        self.assertEqual(lock_calls, [])
        self.assertEqual(v._read_session()["key"], "fresh")
        self.assertTrue(res and res[0].startswith("unlocked"))

    def test_r2_shouldfix4_maintain_sync_preserves_last_used_and_honors_zero_lock_after(self):
        import time
        from unittest.mock import patch
        from agent_secrets.vault import Vault

        now = time.time()
        old_used = now - 1500
        v = Vault(cfg=dict(config.DEFAULTS, bw_path="/bin/true", lock_after_minutes=30, sync_every_minutes=60))
        v._write_session({"key": "k1", "unlocked_at": old_used, "last_used": old_used, "last_sync": now - 7200})

        with patch.object(Vault, "_run", return_value=""):
            self.assertEqual(v.maintain(), "synced")
        sess = v._read_session()
        self.assertEqual(sess["last_used"], old_used)

        v0 = Vault(cfg=dict(config.DEFAULTS, bw_path="/bin/true", lock_after_minutes=0, sync_every_minutes=60))
        v0._write_session({"key": "k0", "unlocked_at": now - 99999, "last_used": now - 99999, "last_sync": now})
        with patch.object(Vault, "_run", return_value=""):
            out = v0.maintain()
        self.assertTrue(out.startswith("unlocked"))
        self.assertEqual(v0._read_session()["key"], "k0")

    def test_r2_shouldfix5_sync_locked_does_not_resurrect_keyless_session(self):
        import time
        from unittest.mock import patch
        from agent_secrets.vault import Vault

        now = time.time()
        v = Vault(cfg=dict(config.DEFAULTS, bw_path="/bin/true"))
        with patch.object(Vault, "_run", return_value=""):
            v._sync_locked("k1")
        self.assertIsNone(v._read_session())

        v._write_session({"key": "k2", "unlocked_at": now, "last_used": now, "last_sync": 1})
        with patch.object(Vault, "_run", return_value=""):
            v._sync_locked("k1")
        self.assertEqual(v._read_session()["key"], "k2")
        self.assertEqual(v._read_session()["last_sync"], 1)

        v._write_session({"last_sync": now})
        with patch.object(Vault, "_run", return_value=""):
            v.lock()
        self.assertIsNone(v._read_session())

    def test_r2_nit6_session_tmp_cleaned_by_lock_and_maintain(self):
        from unittest.mock import patch
        from agent_secrets.vault import Vault

        v = Vault(cfg=dict(config.DEFAULTS, bw_path="/bin/true"))
        tmp_path = v.session_file + ".tmp"
        with open(tmp_path, "w") as f:
            f.write('{"key": "leftover"}')
        with patch.object(Vault, "_run", return_value=""):
            v.lock()
        self.assertFalse(os.path.exists(tmp_path))

        with open(tmp_path, "w") as f:
            f.write('{"key": "leftover"}')
        self.assertEqual(v.maintain(), "locked")
        self.assertFalse(os.path.exists(tmp_path))

    def test_r2_nit7_parallel_waits_for_workers_no_orphaned_threads(self):
        import threading
        import time
        from agent_secrets.vault import VaultError, VaultPool

        started = threading.Event()
        done = []

        class FastFailVault:
            name = None

            def configured(self):
                return True

            def items(self, refresh=False, include_folders=False):
                started.wait(1.0)
                raise VaultError("boom")

        class SlowVault:
            name = "slow"

            def configured(self):
                return True

            def items(self, refresh=False, include_folders=False):
                started.set()
                time.sleep(0.15)
                done.append(True)
                return []

        pool = VaultPool(cfg=dict(config.DEFAULTS, bw_path="/bin/true", brave_passwords=False),
                         primary=FastFailVault(), extras=[SlowVault()])
        with self.assertRaises(VaultError):
            pool.items()
        self.assertEqual(done, [True])

    def test_r2_nit8_memory_cache_hit_refreshes_last_used_and_resync_offline_extra(self):
        import time
        from unittest.mock import patch
        from agent_secrets.vault import Vault

        now = time.time()
        v = Vault(cfg=dict(config.DEFAULTS, bw_path="/bin/true", lock_after_minutes=30))
        v._write_session({"key": "k1", "unlocked_at": now - 600, "last_used": now - 600, "last_sync": now})
        calls = []

        def ok_run(self_v, args, env=None, timeout=90, secrets=(), stdin_data=None):
            calls.append(tuple(args))
            return json.dumps([login("Example", ["https://example.com"])])

        with patch.object(Vault, "_run", ok_run):
            v.items()
            v._write_session({"key": "k1", "unlocked_at": now - 600, "last_used": now - 600, "last_sync": now})
            v.items()
        self.assertEqual(calls, [("list", "items")])
        self.assertGreater(v._read_session()["last_used"], now - 10)

        initial_p = [login("OldSite", ["https://old.test"], password="pw-old", iid="id-old")]
        synced_p = initial_p + [login("FreshSite", ["https://fresh.test"], password="pw-fresh", iid="id-fresh")]
        a_items = [login("WorkOnly", ["https://work.test"], password="pw-work", iid="id-work")]
        cfg, pool, fake_run, state = self._fixture_pool(
            initial_p, a_items, primary_locked=False, alora_offline_sync=True, primary_after_sync=synced_p
        )
        b = Broker(cfg=cfg, vault=pool, engine=FakeEngine())
        facts = lambda url: {"url": url, "app_id": "com.brave.Browser", "element_kind": "secure"}
        with patch.object(Vault, "_run", fake_run), patch.object(Vault, "configured", return_value=True):
            self.assertEqual(b.resolve("password", facts("https://fresh.test/login")), "pw-fresh")
        self.assertIn(("personal", ("sync",)), state["calls"])
        self.assertIn(("alora", ("sync",)), state["calls"])

    def test_parity_cli_oserror_exits_2(self):
        import io
        from unittest.mock import patch
        from agent_secrets import cli

        buf = io.StringIO()
        with patch.object(sys, "argv", ["agent-secrets", "unlock-keychain"]), \
                patch.object(cli.privileged, "unlock_keychain", side_effect=OSError("keychain locked")), \
                patch.object(sys, "stderr", buf):
            with self.assertRaises(SystemExit) as cm:
                cli.main()
        self.assertEqual(cm.exception.code, 2)
        self.assertIn("refused: keychain locked", buf.getvalue())


if __name__ == "__main__":
    unittest.main()
