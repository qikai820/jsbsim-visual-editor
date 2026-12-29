#!/usr/bin/env python3
"""Build a portable Linux installation, immutable update objects and a signed feed."""
import argparse
import base64
from contextlib import closing
import hashlib
import json
import mmap
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile
import time
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

HERE = Path(__file__).resolve().parent
TARGET = "linux-x86_64"
ENTRY = "jsbsim-visual-editor"


def encoded(obj):
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()


def digest(file):
    with file.open("rb") as src:
        return hashlib.file_digest(src, "sha256").hexdigest()


def keygen(path):
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as out:
        out.write(Ed25519PrivateKey.generate().private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption()))


def inventory(folder):
    folder = folder.resolve(strict=True)
    tree = {}
    for file in sorted(folder.rglob("*")):
        rel = file.relative_to(folder).as_posix()
        info = file.lstat()
        mode = stat.S_IMODE(info.st_mode) & 0o777
        if file.is_symlink():
            target = file.readlink()
            if target.is_absolute() or not file.resolve(strict=True).is_relative_to(folder):
                raise ValueError(f"link outside release: {rel}")
            tree[rel] = dict(kind="link", target=str(target))
        elif file.is_dir():
            tree[rel] = dict(kind="dir", mode=mode)
        elif file.is_file():
            if file.suffix.lower() in {".jve", ".pem", ".key", ".ulg", ".token"} or file.name == ".env":
                raise ValueError(f"remove user data or credentials from release: {rel}")
            tree[rel] = dict(kind="file", mode=mode, size=info.st_size, sha256=digest(file))
        else:
            raise ValueError(f"unsupported file: {rel}")
    if tree.get(ENTRY, {}).get("kind") != "file" or not tree[ENTRY]["mode"] & 0o100:
        raise ValueError(f"missing executable: {ENTRY}")
    return tree


def pack(objects, folder, tree, base=None):
    old = inventory(base) if base else {}
    available = {v["sha256"] for v in old.values() if v["kind"] == "file"}
    # Prefer a matching old path even when a duplicate under a new name sorts first.
    refs = {v["sha256"]: rel for rel, v in tree.items()
            if v["kind"] == "file" and old.get(rel, {}).get("kind") == "file"}
    patches = {}
    with tempfile.TemporaryDirectory(dir=objects) as scratch:
        path = Path(scratch) / "bundle.zip"
        with ZipFile(path, "w", ZIP_DEFLATED, compresslevel=6) as z:
            z.writestr("tree.json", encoded(tree))
            for rel, entry in tree.items():
                if entry["kind"] != "file" or entry["sha256"] in available:
                    continue
                sha = entry["sha256"]
                available.add(sha)
                src = folder / rel
                ref = refs.get(sha, rel)
                before = old.get(ref, {})
                if (before.get("kind") == "file" and 1048576 <= entry["size"] <= 128 << 20
                        and 0 < before["size"] <= 128 << 20):
                    args = ["zstd", "-q", "--long=28", "--patch-from=" + str(base / ref)]
                    patch = subprocess.check_output([*args, "-6", "-c", src])
                    if len(patch) < len(subprocess.check_output(["zstd", "-q", "-6", "-c", src])):
                        rebuilt = subprocess.check_output([*args, "-d", "-c"], input=patch)
                        if hashlib.sha256(rebuilt).hexdigest() != sha:
                            raise ValueError(f"patch verification failed: {rel}")
                        patches[sha] = before["sha256"]
                        z.writestr(sha, patch, ZIP_STORED)
                        continue
                z.write(src, sha)
            z.writestr("patches.json", encoded(patches))
        sha = digest(path)
        size = path.stat().st_size
        path.replace(objects / sha)
        return dict(sha256=sha, size=size)


def install(args, key):
    inventory(args.source)
    if args.output.exists():
        raise ValueError("choose an empty, new installation path")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=args.output.parent) as tmp:
        root = Path(tmp) / "client"
        shutil.copytree(args.source, root / "versions" / str(args.build), symlinks=True)
        shutil.copy2(args.updater, root / "jve-updater")
        (root / "run-jve.sh").write_text(
            '#!/bin/sh\nset -eu\ncd_root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\n'
            'exec "$cd_root/jve-updater" run "$@"\n')
        (root / "run-jve.sh").chmod(0o755)
        (root / "release.pub").write_bytes(key.public_key().public_bytes(
            serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo))
        (root / "config.json").write_bytes(encoded(dict(api=args.api.rstrip("/"), channel=args.channel)))
        (root / "state.json").write_bytes(encoded(dict(current=dict(build=args.build, version=args.version))))
        root.rename(args.output)


def remote_feed_condition(client, bucket, name, build):
    # This condition also protects against another publisher moving the feed
    # while the bundles are uploading.
    try:
        current = client.get_object(Bucket=bucket, Key=name)
    except client.exceptions.NoSuchKey:
        return {"IfNoneMatch": "*"}
    with closing(current["Body"]) as body:
        payload = json.loads(base64.b64decode(json.load(body)["payload"]))
    if payload["build"] >= build:
        raise ValueError("build must increase on the remote channel")
    return {"IfMatch": current["ETag"]}


def publish(args, key):
    objects = args.output / "objects"
    objects.mkdir(parents=True, exist_ok=True)
    feed = args.output / f"{args.channel}.json"
    if feed.exists():
        previous = json.loads(base64.b64decode(json.loads(feed.read_bytes())["payload"]))
        if previous["build"] >= args.build:
            raise ValueError("build must increase")
    tree = inventory(args.source)
    # Old binaries would ignore the isolated probe flag and open a live session.
    with (args.source / ENTRY).open("rb") as exe, mmap.mmap(exe.fileno(), 0, access=mmap.ACCESS_READ) as binary:
        if binary.find(b"JVE_UPDATE_PROBE") < 0:
            raise ValueError("candidate lacks the isolated preflight entry point")
    delta = {}
    for item in args.base:
        build, path = item.split("=", 1)
        if not 0 < int(build) < args.build or str(int(build)) != build:
            raise ValueError(f"invalid base: {build}")
        delta[build] = pack(objects, args.source, tree, Path(path))
    release = dict(schema=1, platform=TARGET, channel=args.channel, version=args.version,
                   build=args.build, notes=args.notes, expires=int(time.time()) + args.days * 86400,
                   unpacked=sum(e.get("size", 0) for e in tree.values()),
                   tree=hashlib.sha256(encoded(tree)).hexdigest(),
                   full=pack(objects, args.source, tree), delta=delta)
    if inventory(args.source) != tree:
        raise ValueError("build changed during packaging")
    payload = encoded(release)
    envelope = encoded(dict(payload=base64.b64encode(payload).decode(),
                            signature=base64.b64encode(key.sign(payload)).decode()))
    if len(envelope) > 128 * 1024:
        raise ValueError("signed feed exceeds the updater size limit")
    if args.r2 or args.worker_r2:
        from server import r2_client
        client, bucket = r2_client()
        feed_key = f"jve/{args.channel}.json"
        condition = remote_feed_condition(client, bucket, feed_key, args.build) if args.worker_r2 else None
        for name in dict.fromkeys(obj["sha256"] for obj in [release["full"], *delta.values()]):
            client.upload_file(str(objects / name), bucket, "jve/" + name)
            result = client.get_object(Bucket=bucket, Key="jve/" + name)
            remote_hash = hashlib.sha256()
            with closing(result["Body"]) as body:
                for chunk in body.iter_chunks(1024 * 1024):
                    remote_hash.update(chunk)
            if remote_hash.hexdigest() != name:
                raise ValueError("R2 object verification failed")
        if condition is not None:
            client.put_object(Bucket=bucket, Key=feed_key, Body=envelope,
                              ContentType="application/json", **condition)
    with tempfile.NamedTemporaryFile(dir=args.output, delete=False) as f:
        f.write(envelope)
    os.replace(f.name, feed)
    print(json.dumps(release, indent=2, ensure_ascii=False))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="cmd", required=True)
    gen = commands.add_parser("keygen")
    gen.add_argument("key", type=Path)
    bootstrap = commands.add_parser("install")
    bootstrap.add_argument("--api", required=True)
    bootstrap.add_argument("--updater", type=Path, default=HERE / "target/release/jve-updater")
    pub = commands.add_parser("publish")
    pub.add_argument("--base", action="append", default=[], metavar="BUILD=DIR")
    pub.add_argument("--days", type=int, default=30)
    pub.add_argument("--notes", default="")
    remote = pub.add_mutually_exclusive_group()
    remote.add_argument("--r2", action="store_true", help="upload bundles for a Tunnel origin")
    remote.add_argument("--worker-r2", action="store_true", help="upload bundles and switch the Worker channel in R2")
    for sub in (bootstrap, pub):
        sub.add_argument("--source", required=True, type=Path)
        sub.add_argument("--output", required=True, type=Path)
        sub.add_argument("--key", required=True, type=Path)
        sub.add_argument("--build", required=True, type=int)
        sub.add_argument("--version", required=True)
        sub.add_argument("--channel", choices=["stable", "beta"], default="stable")
    args = parser.parse_args()
    if args.cmd == "keygen":
        return keygen(args.key)
    if not 0 < args.build <= 2**53-1 or not re.fullmatch(r"[0-9A-Za-z.+_-]{1,64}", args.version):
        parser.error("invalid build or version")
    if args.output.resolve().is_relative_to(args.source.resolve()) or args.key.resolve().is_relative_to(args.source.resolve()):
        parser.error("keep private key and output outside the source tree")
    key = serialization.load_pem_private_key(args.key.read_bytes(), password=None)
    if not isinstance(key, Ed25519PrivateKey):
        parser.error("Ed25519 key required")
    if args.cmd == "install":
        install(args, key)
    else:
        publish(args, key)


if __name__ == "__main__":
    main()
