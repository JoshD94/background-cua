"""Local secret store: one 0600 file per secret in a 0700 directory.

Same-user processes can read these files; that is the honest boundary of any unattended unlock. The store
exists so that secrets never sit in argv, environment files, shell history, logs or the model's context.
Names are fixed so a caller cannot use the store as a general file reader.
"""

import os
import stat
import tempfile

from . import config

KNOWN = {
    "bw-master-password": "Bitwarden master password (vault unlock)",
    "bw-client-id": "Bitwarden personal API key client_id (login without 2FA prompt)",
    "bw-client-secret": "Bitwarden personal API key client_secret",
    "macos-login-password": "macOS account password (sudo askpass, keychain unlock)",
}


class StoreError(Exception):
    pass


def _path(name):
    if name not in KNOWN:
        raise StoreError("unknown secret name %r; known: %s" % (name, ", ".join(sorted(KNOWN))))
    return os.path.join(config.secrets_dir(), name)


def has(name):
    return os.path.exists(_path(name))


def get(name):
    p = _path(name)
    try:
        st = os.stat(p)
    except FileNotFoundError:
        raise StoreError("secret %r is not stored; run: agent-secrets store-secret %s --stdin" % (name, name))
    if stat.S_IMODE(st.st_mode) & 0o077 or st.st_uid != os.getuid():
        raise StoreError("refusing %s: must be owned by you with mode 0600" % p)
    with open(p) as f:
        value = f.read()
    value = value[:-1] if value.endswith("\n") else value
    if not value:
        raise StoreError("secret %r is empty" % name)
    return value


def put(name, value):
    if not value:
        raise StoreError("empty value")
    d = config.ensure_private_dir(config.secrets_dir())
    config.ensure_private_dir(config.home())
    fd, tmp = tempfile.mkstemp(dir=d, prefix=".tmp-")
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w") as f:
            f.write(value)
        os.replace(tmp, _path(name))
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


def delete(name):
    try:
        os.unlink(_path(name))
        return True
    except FileNotFoundError:
        return False


def status():
    return {n: has(n) for n in sorted(KNOWN)}
