"""Unit tests with a fake vault and a fake fill engine. Run: python3 -m unittest discover -s tests"""

import base64
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from agent_secrets import audit, config, mcp_server, store, targets, totp, uri_match  # noqa: E402
from agent_secrets.broker import Broker, Refused  # noqa: E402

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
    """Reports a page URL and field kinds like the hands backend; records what was typed."""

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
        self.assertEqual((node["kind"], url), ("text", None))  # the address bar is not web content
        self.assertEqual(targets.locate(nodes, 99), (None, None))
        self.assertEqual(targets.locate(nodes, 6)[1], "evil.example.net/frame")  # a web area is its own origin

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


if __name__ == "__main__":
    unittest.main()
