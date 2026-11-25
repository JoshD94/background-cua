import ipaddress
import re
from urllib.parse import urlsplit

DOMAIN, HOST, STARTS_WITH, EXACT, REGEX, NEVER = range(6)
NAMES = {"domain": DOMAIN, "host": HOST, "starts_with": STARTS_WITH, "exact": EXACT, "regex": REGEX,
         "never": NEVER}
APP_SCHEMES = ("macapp", "iosapp")

MULTI_SUFFIXES = {
    "co.uk", "org.uk", "ac.uk", "gov.uk", "ltd.uk", "plc.uk", "me.uk", "net.uk",
    "com.au", "net.au", "org.au", "edu.au", "gov.au", "co.nz", "org.nz", "net.nz",
    "co.id", "or.id", "ac.id", "go.id", "web.id", "my.id", "biz.id",
    "co.jp", "ne.jp", "or.jp", "ac.jp", "go.jp", "co.kr", "or.kr", "com.cn", "net.cn", "org.cn",
    "com.hk", "com.sg", "com.my", "com.ph", "com.tw", "co.in", "net.in", "org.in", "co.za",
    "com.br", "net.br", "org.br", "com.mx", "com.ar", "com.co", "com.tr", "com.sa", "com.eg",
    "github.io", "gitlab.io", "vercel.app", "netlify.app", "pages.dev", "herokuapp.com",
    "web.app", "firebaseapp.com", "azurewebsites.net", "cloudfront.net", "ts.net",
}


def parse(url, assume_scheme="https"):
    if not url:
        return None
    if "://" not in url:
        url = assume_scheme + "://" + url
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        return None
    return {"scheme": parts.scheme.lower(), "host": (parts.hostname or "").lower().rstrip("."),
            "port": port, "url": url}


def _is_ip(host):
    try:
        ipaddress.ip_address(host)
        return True
    except ValueError:
        return False


def base_domain(host):
    if not host or _is_ip(host) or "." not in host:
        return host
    labels = host.split(".")
    for n in (3, 2):
        if len(labels) > n and ".".join(labels[-n:]) in MULTI_SUFFIXES:
            return ".".join(labels[-(n + 1):])
    return ".".join(labels[-2:])


def _strip(u):
    u = u.split("://", 1)[1] if "://" in u else u
    return u[4:] if u.startswith("www.") else u


def _match_type(uri_obj, default):
    m = uri_obj.get("match")
    if m is None:
        return NAMES.get(default, DOMAIN)
    return int(m)


def uri_matches(uri_obj, target, default="domain"):
    raw = (uri_obj.get("uri") or "").strip()
    if not raw:
        return False
    mtype = _match_type(uri_obj, default)
    if mtype == NEVER:
        return False

    scheme = raw.split("://", 1)[0].lower() if "://" in raw else ""
    if scheme in APP_SCHEMES:
        app_id = target.get("app_id")
        return bool(app_id) and raw.split("://", 1)[1].strip("/").lower() == app_id.lower()

    url = target.get("url")
    if not url:
        return False
    if mtype == REGEX:
        try:
            return re.search(raw, url, re.IGNORECASE) is not None
        except re.error:
            return False
    lossy = bool(target.get("lossy"))
    if mtype == EXACT:
        if target.get("truncated"):
            return False
        if lossy:
            return _strip(raw).rstrip("/") == _strip(url).rstrip("/")
        return raw.rstrip("/") == url.rstrip("/")
    if mtype == STARTS_WITH:
        return _strip(url).startswith(_strip(raw)) if lossy else url.startswith(raw)

    a, b = parse(raw, assume_scheme="http"), parse(url)
    if not a or not b or not a["host"] or not b["host"]:
        return False
    if b["scheme"] not in ("http", "https"):
        return False
    if mtype == HOST:
        ha, hb = (_strip(a["host"]), _strip(b["host"])) if lossy else (a["host"], b["host"])
        return ha == hb and a["port"] == b["port"]
    return base_domain(a["host"]) == base_domain(b["host"])


def item_matches(item, target, default="domain"):
    uris = ((item.get("login") or {}).get("uris")) or []
    return any(uri_matches(u, target, default) for u in uris)
