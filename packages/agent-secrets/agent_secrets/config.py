"""Paths and configuration. Nothing personal lives in code: everything comes from ~/.config/agent-secrets."""

import json
import os
import stat

DEFAULTS = {
    # Bitwarden or Vaultwarden server. None keeps the CLI default (bitwarden.com, US).
    "server_url": None,
    # PEM file with an extra CA for a self-hosted server behind a private CA (NODE_EXTRA_CA_CERTS).
    "extra_ca_file": None,
    # Path to the bw CLI. None searches Homebrew prefixes and PATH.
    "bw_path": None,
    # Fill engine: "hands" (Agent Hands socket). Other engines plug in through agent_secrets.targets.
    "fill_backend": "hands",
    "hands_socket": "~/Library/Application Support/AgentHands/hands.sock",
    # Browser-tab engine (used when a fill names a tab): the Open Browser Use agent-tabs SDK.
    "agent_tabs_path": "~/.local/share/open-browser-use/agent_tabs.py",
    # Lock the vault after this many idle minutes; sync at most this often while unlocked.
    "lock_after_minutes": 30,
    "sync_every_minutes": 60,
    # Default Bitwarden URI match when an item URI has none: domain | host | starts_with | exact.
    "default_match": "domain",
    # Optional item restrictions. allowed_folders: folder names; null allows every folder.
    "allowed_folders": None,
    "denied_items": [],
    # Brake on runaway or injected loops.
    "max_fills_per_minute": 20,
    # A password may only go into a secure (masked) text field, so nobody can read it back from the UI tree.
    "allow_password_in_plain_field": False,
    # list_credentials shows item names and URIs only, unless this is true.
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
