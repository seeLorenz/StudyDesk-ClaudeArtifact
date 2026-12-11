#!/usr/bin/env python3
"""StudyDesk's daily digest on your own device (design/digest.md).

  pip install cryptography
  python3 digest.py keygen              # once: prints the public key to give StudyDesk
  GITHUB_TOKEN=... python3 digest.py fetch owner/repo   # prints the digest as JSON

The private key stays in ~/.studydesk-digest-key (or $STUDYDESK_DIGEST_KEY).
GITHUB_TOKEN: a fine-grained token for that one repository, Contents read-only.
Check "generatedAt": an old one means the nightly run didn't run since.
"""
import base64, json, os, sys, urllib.request
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives import hashes, serialization

KEY_FILE = os.environ.get("STUDYDESK_DIGEST_KEY", os.path.expanduser("~/.studydesk-digest-key"))
RAW = dict(encoding=serialization.Encoding.Raw, format=serialization.PublicFormat.Raw)


def keygen():
    if os.path.exists(KEY_FILE):
        sys.exit(f"{KEY_FILE} exists already; delete it first to make a new key (old digests can't be read then).")
    k = X25519PrivateKey.generate()
    raw = k.private_bytes(serialization.Encoding.Raw, serialization.PrivateFormat.Raw, serialization.NoEncryption())
    fd = os.open(KEY_FILE, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(raw)
    print(base64.b64encode(k.public_key().public_bytes(**RAW)).decode())


def open_sealed(sealed):
    if sealed.get("alg") != "X25519-HKDF-SHA256-AES-256-GCM":
        sys.exit(f"Unknown digest format: {sealed.get('alg')}")
    with open(KEY_FILE, "rb") as f:
        k = X25519PrivateKey.from_private_bytes(f.read())
    epk = base64.b64decode(sealed["epk"])
    salt = epk + k.public_key().public_bytes(**RAW)
    key = HKDF(hashes.SHA256(), 32, salt, b"studydesk-digest v1").derive(k.exchange(X25519PublicKey.from_public_bytes(epk)))
    return json.loads(AESGCM(key).decrypt(base64.b64decode(sealed["iv"]), base64.b64decode(sealed["ct"]), None))


def fetch(repo):
    req = urllib.request.Request(
        f"https://api.github.com/repos/{repo}/contents/digest.json",
        headers={"Accept": "application/vnd.github.raw+json", "Authorization": f"Bearer {os.environ['GITHUB_TOKEN']}"},
    )
    with urllib.request.urlopen(req, timeout=30) as r:
        return open_sealed(json.load(r))


if __name__ == "__main__":
    if sys.argv[1:2] == ["keygen"]:
        keygen()
    elif sys.argv[1:2] == ["fetch"] and len(sys.argv) == 3:
        print(json.dumps(fetch(sys.argv[2]), indent=1, ensure_ascii=False))
    else:
        sys.exit(__doc__)
