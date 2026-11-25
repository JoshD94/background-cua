import json
import os
import stat

DEFAULTS = {
    "server_url": None,
    "extra_ca_file": None,
    "bw_path": None,
    "fill_backend": "tabs",
    "hands_socket": None,
    "agent_tabs_path": "~/.local/share/open-browser-use/agent_tabs.py",
    "lock_after_minutes": 30,
    "sync_every_minutes": 60,
    "default_match": "domain",
    "allowed_folders": None,
    "denied_items": [],
    "max_fills_per_minute": 20,
    "allow_password_in_plain_field": False,
    "list_show_usernames": False,
}


def home():
    return os.path.expanduser(os.environ.get("AGENT_SECRETS_HOME", "~/.config/agent-secrets"))


def state_dir():
    return os.path.expanduser(os.environ.get("AGENT_SECRETS_STATE", "~/.local/state/agent-secrets"))


def secrets_dir():
    return os.path.join(home(), "secrets")


def bw_data_dir():
    return os.path.join(home(), "bw")


def config_path():
    return os.path.join(home(), "config.json")


def ensure_private_dir(path):
    os.makedirs(path, mode=0o700, exist_ok=True)
    st = os.stat(path)
    if stat.S_IMODE(st.st_mode) & 0o077:
        os.chmod(path, 0o700)
    return path


def load():
    cfg = dict(DEFAULTS)
    p = config_path()
    if os.path.exists(p):
        with open(p) as f:
            user = json.load(f)
        unknown = set(user) - set(DEFAULTS) - {"_comment"}
        if unknown:
            raise ValueError("unknown config keys in %s: %s" % (p, ", ".join(sorted(unknown))))
        cfg.update(user)
    return cfg
