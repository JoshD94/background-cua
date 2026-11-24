"""The credential broker: the only code path that turns a vault item into keystrokes.

Guards, in order:
1. rate limit (max_fills_per_minute);
2. the fill engine reports the real page URL (or app bundle id) and field type; the model's words are not trusted;
3. passwords and hidden fields only go into masked (secure) text fields, so they cannot be read back from the UI;
4. the vault item must match that page or app (Bitwarden URI rules), and pass folder/deny policy;
5. the value goes engine-side only; the model gets "filled" or a refusal; every attempt is audited.
"""

import time

from . import audit, config, targets, totp, uri_match
from .vault import Vault, VaultError

FIELDS = ("username", "password", "totp")


class Refused(Exception):
    """A guard said no. The message is safe to show the model."""


def _is_url(s):
    return "://" in s or ("." in s and " " not in s and "/" in s)


class Broker:
    def __init__(self, cfg=None, vault=None, engine=None, client=None):
        self.cfg = cfg or config.load()
        self.vault = vault or Vault(self.cfg)
        self.engine = engine
        self.client = client or {}

    def _engine(self, target=None):
        if target and target.get("tab") is not None:
            if getattr(self, "_tabs_engine", None) is None:
                self._tabs_engine = self.engine if getattr(self.engine, "name", None) == "tabs" \
                    else targets.backend(self.cfg, "tabs")
            return self._tabs_engine
        if self.engine is None:
            self.engine = targets.backend(self.cfg)
        return self.engine

    # ---- policy ---------------------------------------------------------------------------------------

    def _allowed(self, item):
        if item.get("type") != 1 or item.get("deletedDate"):
            return False
        denied = {d.lower() for d in self.cfg.get("denied_items") or []}
        if item.get("id", "").lower() in denied or item.get("name", "").lower() in denied:
            return False
        folders = self.cfg.get("allowed_folders")
        if folders is not None:
            return self.vault.folder_name(item.get("folderId")) in folders
        return True

    def _logins(self, refresh=False):
        return [i for i in self.vault.items(refresh=refresh) if self._allowed(i)]

    def _public(self, item):
        login = item.get("login") or {}
        out = {
            "id": item["id"],
            "name": item.get("name"),
            "uris": [u.get("uri") for u in login.get("uris") or [] if u.get("uri")],
            "has_totp": bool(login.get("totp")),
            "folder": self.vault.folder_name(item.get("folderId")),
        }
        if self.cfg.get("list_show_usernames"):
            out["username"] = login.get("username")
        return out

    # ---- tools ----------------------------------------------------------------------------------------

    def list_credentials(self, query=None, url=None):
        items = self._logins()
        if query:
            q = query.lower()
            items = [i for i in items if q in (i.get("name") or "").lower()
                     or any(q in (u.get("uri") or "").lower() for u in (i.get("login") or {}).get("uris") or [])]
        if url:
            t = {"url": url if "://" in url else "https://" + url}
            items = [i for i in items if uri_match.item_matches(i, t, self.cfg["default_match"])]
        return [self._public(i) for i in sorted(items, key=lambda i: (i.get("name") or "").lower())]

    def _select(self, selector, match_target):
        default = self.cfg["default_match"]
        for refresh in (False, True):
            items = self._logins(refresh=refresh)
            if selector and not _is_url(selector):
                s = selector.lower()
                cands = [i for i in items if i["id"].lower() == s] or \
                        [i for i in items if (i.get("name") or "").lower() == s]
            elif selector:
                sel_t = {"url": selector if "://" in selector else "https://" + selector}
                cands = [i for i in items if uri_match.item_matches(i, sel_t, default)]
            else:
                cands = list(items)
            if cands or not selector:
                break
        if not cands:
            raise Refused("no vault item matches %r" % selector if selector else "the vault has no login items")
        matching = [i for i in cands if uri_match.item_matches(i, match_target, default)]
        where = match_target.get("url") or ("app " + str(match_target.get("app_id")))
        if not matching:
            if selector and len(cands) == 1:
                raise Refused("item %r is not registered for %s; refused (phishing guard)"
                              % (cands[0].get("name"), _host(where)))
            raise Refused("no vault item is registered for %s" % _host(where))
        if len(matching) > 1:
            names = ", ".join(sorted("%s (%s)" % (i.get("name"), i["id"]) for i in matching))
            raise Refused("several items match %s: %s. Pass item=<id>." % (_host(where), names))
        return matching[0]

    def _guard(self, field, t, item, element, log):
        """All checks between "the engine reports this target" and "this value may be typed there"."""
        field = (field or "password").strip()
        if field not in FIELDS and not field.startswith("field:"):
            raise Refused("field must be username, password, totp or field:<custom field name>")
        limit = int(self.cfg["max_fills_per_minute"])
        if audit.count_since("fill", 60) >= limit:
            raise Refused("rate limit: more than %d fills in the last minute" % limit)
        log.update(target_app=t.get("app_id"), target_origin=_origin(t.get("url")),
                   element_kind=t.get("element_kind"))
        match_target = {"url": t["url"], "lossy": t.get("url_lossy"), "truncated": t.get("url_truncated")} \
            if t.get("url") else {"app_id": t.get("app_id")}
        chosen = self._select(item, match_target)
        log.update(item_id=chosen["id"], item_name=chosen.get("name"))
        value, secret_kind = self._value(chosen, field)
        kind = t.get("element_kind")
        if secret_kind and kind != "secure" and not self.cfg.get("allow_password_in_plain_field"):
            raise Refused("a %s only goes into a masked password field; element %s is a %s field"
                          % (field, element, kind))
        if kind not in ("secure", "text"):
            raise Refused("element %s is not a text field" % element)
        return value

    def fill(self, field, app=None, element=None, item=None, window=None, tab=None, session=None):
        """Inspect the target with the fill engine, guard, fill, re-check. Returns "filled".

        Target: app + element (+ window) for native/accessibility engines, or tab + element (+ session)
        for the browser-tab engine."""
        if element is None or (app is None and tab is None):
            raise Refused("need element and either app or tab")
        target = {"app": app, "element": element, "window": window, "tab": tab, "session": session}
        log = {"field": field, "app": app, "tab": tab, "element": element, "window": window, "selector": item,
               "caller": dict(audit.caller(), **self.client)}
        eng = self._engine(target)
        try:
            t = eng.inspect(target)
            value = self._guard(field, t, item, element, log)
            log["method"] = eng.fill(target, value, t.get("element_kind"))
            del value
            after = eng.inspect(target)
            if t.get("url") and (not after.get("url") or uri_match.base_domain(_hostname(after["url"]))
                                 != uri_match.base_domain(_hostname(t["url"]))):
                log["result"] = "filled_but_page_changed"
                audit.record("fill", **log)
                raise Refused("filled, but the page changed during the fill; check the page before continuing")
            log["result"] = "filled"
            audit.record("fill", **log)
            return "filled"
        except Refused as e:
            if "result" not in log:
                log.update(result="refused", reason=str(e))
                audit.record("fill", **log)
            raise
        except (VaultError, targets.TargetError, totp.TotpError) as e:
            log.update(result="error", reason=str(e)[:300])
            audit.record("fill", **log)
            raise Refused(str(e))

    def resolve(self, field, facts, item=None, context=None):
        """For engines that type through their own session (for example the unified cua server).

        `facts` must come from the engine's own reading of the UI, never from the model:
        {"url": page URL of the frame holding the element or None, "app_id": bundle id,
         "element_kind": "secure" | "text" | "other", "url_lossy": bool}.
        Returns the value for the engine to type. The engine must not show it to the model.
        """
        context = context or {}
        element = context.get("element")
        log = {"field": field, "app": context.get("app"), "element": element, "selector": item,
               "engine": context.get("engine", "?"), "caller": dict(audit.caller(), **self.client)}
        try:
            value = self._guard(field, facts, item, element, log)
        except Refused as e:
            log.update(result="refused", reason=str(e))
            audit.record("fill", **log)
            raise
        except (VaultError, totp.TotpError) as e:
            log.update(result="error", reason=str(e)[:300])
            audit.record("fill", **log)
            raise Refused(str(e))
        log["result"] = "filled"  # counted for the rate limit; the engine reports failures separately
        log["method"] = "released_to_engine"
        audit.record("fill", **log)
        return value

    def _value(self, item, field):
        """Return (value, is_secret_field). is_secret_field fields must land in masked inputs."""
        login = item.get("login") or {}
        if field == "username":
            v = login.get("username")
            secret = False
        elif field == "password":
            v = login.get("password")
            secret = True
        elif field == "totp":
            raw = login.get("totp")
            if not raw:
                raise Refused("item %r has no TOTP" % item.get("name"))
            try:
                if totp.seconds_left(raw) < 3:
                    time.sleep(totp.seconds_left(raw) + 0.5)
                v = totp.code(raw)
            except totp.TotpError as e:
                if str(e) != "steam":
                    raise
                v = self.vault.totp_via_cli(item["id"])
            secret = False
        else:
            name = field.split(":", 1)[1]
            f = next((x for x in item.get("fields") or [] if x.get("name") == name), None)
            if f is None:
                raise Refused("item %r has no custom field %r" % (item.get("name"), name))
            v = f.get("value")
            secret = f.get("type") == 1  # hidden
        if not v:
            raise Refused("item %r has an empty %s" % (item.get("name"), field))
        return v, secret

    def status(self):
        return self.vault.status()


def _origin(url):
    """Audit only the origin: paths and queries can hold private ids (mail, documents)."""
    p = uri_match.parse(url) if url else None
    if not p:
        return None
    return "%s://%s%s" % (p["scheme"], p["host"], ":%d" % p["port"] if p["port"] else "")


def _hostname(url):
    p = uri_match.parse(url)
    return p["host"] if p else ""


def _host(where):
    return _hostname(where) or where if "://" in str(where) else where
