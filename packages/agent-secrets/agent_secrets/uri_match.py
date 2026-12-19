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

EQUIVALENT_DOMAINS = (
    frozenset({"apple.com", "icloud.com", "me.com"}),
    frozenset({"x.com", "twitter.com"}),
)

SAFE_NAME_TLDS = frozenset({
    "com", "org", "net", "edu", "gov", "co", "io", "ai", "app", "me", "tv",
    "co.uk", "org.uk", "co.id", "com.au", "co.jp", "com.sg", "com.my", "co.nz",
    "com.hk", "com.tw", "co.in", "com.br", "com.mx",
})

GENERIC_SUBDOMAINS = frozenset({
    "", "www", "m", "mobile", "login", "signin", "sign-in", "auth", "sso",
    "id", "account", "accounts", "my", "myaccount", "secure", "portal",
    "app", "shop", "store", "ap", "pay", "checkout", "privacy", "appleid", "idmsa",
})

DOMAIN_NAME_RE = re.compile(r"^[a-z0-9-]+(?:\.[a-z0-9-]+)+$")
TRAILING_QUALIFIER_RE = re.compile(r"(?:\s+(?:personal|account|login))+$", re.IGNORECASE)
NON_ALNUM_RE = re.compile(r"[^a-z0-9]+")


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


def equivalent_domains(domain):
    bd = base_domain((domain or "").lower().rstrip("."))
    if not bd:
        return frozenset()
    for group in EQUIVALENT_DOMAINS:
        if bd in group:
            return group
    return frozenset({bd})


def same_base_domain(host_a, host_b):
    da = base_domain((host_a or "").lower().rstrip("."))
    db = base_domain((host_b or "").lower().rstrip("."))
    if not da or not db:
        return False
    return da == db or db in equivalent_domains(da)


def domain_label(host):
    bd = base_domain((host or "").lower().rstrip("."))
    if not bd or _is_ip(bd) or "." not in bd:
        return ""
    return bd.split(".", 1)[0]


def domain_suffix(host):
    bd = base_domain((host or "").lower().rstrip("."))
    if not bd or _is_ip(bd) or "." not in bd:
        return ""
    return bd.split(".", 1)[1]


def subdomain_labels(host):
    h = (host or "").lower().rstrip(".")
    bd = base_domain(h)
    if not h or not bd or h == bd or not h.endswith("." + bd):
        return ()
    prefix = h[:-(len(bd) + 1)]
    return tuple(p for p in prefix.split(".") if p)


def _strip(u):
    u = u.split("://", 1)[1] if "://" in u else u
    return u[4:] if u.startswith("www.") else u


def _match_type(uri_obj, default):
    m = uri_obj.get("match")
    if m is None:
        return NAMES.get(default, DOMAIN)
    return int(m)


def uri_match_strength(uri_obj, target, default="domain"):
    raw = (uri_obj.get("uri") or "").strip()
    if not raw:
        return 0
    mtype = _match_type(uri_obj, default)
    if mtype == NEVER:
        return 0

    scheme = raw.split("://", 1)[0].lower() if "://" in raw else ""
    if scheme in APP_SCHEMES:
        app_id = target.get("app_id")
        return 4 if (bool(app_id) and raw.split("://", 1)[1].strip("/").lower() == app_id.lower()) else 0

    url = target.get("url")
    if not url:
        return 0
    if mtype == REGEX:
        try:
            return 4 if re.search(raw, url, re.IGNORECASE) is not None else 0
        except re.error:
            return 0
    lossy = bool(target.get("lossy"))
    if mtype == EXACT:
        if target.get("truncated"):
            return 0
        if lossy:
            return 4 if _strip(raw).rstrip("/") == _strip(url).rstrip("/") else 0
        return 4 if raw.rstrip("/") == url.rstrip("/") else 0
    if mtype == STARTS_WITH:
        matched = _strip(url).startswith(_strip(raw)) if lossy else url.startswith(raw)
        return 4 if matched else 0

    a, b = parse(raw, assume_scheme="http"), parse(url)
    if not a or not b or not a["host"] or not b["host"]:
        return 0
    if b["scheme"] not in ("http", "https"):
        return 0
    if mtype == HOST:
        ha, hb = (_strip(a["host"]), _strip(b["host"])) if lossy else (a["host"], b["host"])
        return 4 if (ha == hb and a["port"] == b["port"]) else 0
    if not same_base_domain(a["host"], b["host"]):
        return 0
    if _strip(a["host"]) == _strip(b["host"]):
        return 4
    subs_a = [s for s in subdomain_labels(a["host"]) if s not in GENERIC_SUBDOMAINS]
    subs_b = [s for s in subdomain_labels(b["host"]) if s not in GENERIC_SUBDOMAINS]
    if not subs_a:
        return 3
    if subs_b and set(subs_a) & set(subs_b):
        return 3
    return 1


def uri_matches(uri_obj, target, default="domain"):
    return uri_match_strength(uri_obj, target, default) > 0


def name_matches_target(item, target):
    url = target.get("url")
    if not url:
        return False
    b = parse(url)
    if not b or not b["host"] or b["scheme"] not in ("http", "https") or _is_ip(b["host"]) or "." not in b["host"]:
        return False
    raw_name = (item.get("name") or "").strip()
    if not raw_name:
        return False
    low = raw_name.lower()
    if DOMAIN_NAME_RE.match(low):
        return same_base_domain(low, b["host"])
    if domain_suffix(b["host"]) not in SAFE_NAME_TLDS:
        return False
    if any(s not in GENERIC_SUBDOMAINS for s in subdomain_labels(b["host"])):
        return False
    sld = NON_ALNUM_RE.sub("", domain_label(b["host"]).lower())
    if len(sld) < 3:
        return False
    cleaned = TRAILING_QUALIFIER_RE.sub("", raw_name).strip()
    norm_name = NON_ALNUM_RE.sub("", cleaned.lower())
    return norm_name == sld


def match_strength(item, target, default="domain"):
    uris = [u for u in ((item.get("login") or {}).get("uris")) or [] if (u.get("uri") or "").strip()]
    if uris:
        return max((uri_match_strength(u, target, default) for u in uris), default=0)
    return 2 if name_matches_target(item, target) else 0


def item_matches(item, target, default="domain"):
    return match_strength(item, target, default) > 0
