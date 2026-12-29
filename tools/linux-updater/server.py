#!/usr/bin/env python3
"""Serve signed updates through an R2-backed or local loopback origin."""
import argparse
import base64
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re


def r2_client():
    import boto3
    from botocore.config import Config
    account = os.environ["R2_ACCOUNT_ID"]
    if not re.fullmatch("[a-f0-9]{32}", account):
        raise ValueError("invalid R2 account")
    return boto3.client("s3", region_name="auto",
                        endpoint_url=f"https://{account}.r2.cloudflarestorage.com",
                        aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"],
                        aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"],
                        config=Config(signature_version="s3v4", s3={"addressing_style": "path"})), os.environ["R2_BUCKET"]


class Updates(BaseHTTPRequestHandler):
    def reply(self, data):
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def local_download(self, file):
        size = file.stat().st_size
        start = 0
        if "Range" in self.headers:
            m = re.fullmatch(r"bytes=(\d+)-", self.headers["Range"])
            if not m or int(m[1]) >= size:
                return self.send_error(416)
            start = int(m[1])
        self.send_response(206 if start else 200)
        if start:
            self.send_header("Content-Range", f"bytes {start}-{size-1}/{size}")
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(size-start))
        self.send_header("Accept-Ranges", "bytes")
        self.end_headers()
        with file.open("rb") as src:
            src.seek(start)
            while data := src.read(256 * 1024):
                self.wfile.write(data)

    def do_GET(self):
        if self.server.local_origin and self.path == "/healthz":
            channels = [channel for channel in ("stable", "beta")
                        if (self.server.root / f"{channel}.json").is_file()]
            return self.reply(json.dumps({"status": "ok", "channels": channels}).encode())
        if self.server.token and not hmac.compare_digest(
                self.headers.get("Authorization", "").encode(), b"Bearer " + self.server.token):
            return self.send_error(401)
        m = re.fullmatch(r"/v1/(beta|stable)/(linux-x86_64\.json|(?:tickets|objects)/[a-f0-9]{64})", self.path)
        if not m:
            return self.send_error(404)
        try:
            feed = (self.server.root / (m[1] + ".json")).read_bytes()
            if m[2] == "linux-x86_64.json":
                return self.reply(feed)
            action, digest = m[2].split("/")
            meta = json.loads(base64.b64decode(json.loads(feed)["payload"]))
            if not any(obj["sha256"] == digest for obj in [meta["full"], *meta["delta"].values()]):
                return self.send_error(404)
            if action == "tickets":
                url = None
                if self.server.r2:
                    client, bucket = self.server.r2
                    url = client.generate_presigned_url("get_object",
                        Params={"Bucket": bucket, "Key": "jve/" + digest}, ExpiresIn=900)
                return self.reply(json.dumps({"url": url}).encode())
            if not self.server.r2:
                return self.local_download(self.server.root / "objects" / digest)
            self.send_error(404)
        except FileNotFoundError:
            self.send_error(404)


def serve(root, port, r2=None, token=b"", *, local_origin=False):
    if (r2 or local_origin) and len(token) < 32:
        raise ValueError("configure JVE_UPDATE_TOKEN on the origin (at least 32 bytes)")
    server = ThreadingHTTPServer(("127.0.0.1", port), Updates)
    server.root, server.token, server.r2, server.local_origin = root, token, r2, local_origin
    return server


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("--port", type=int, default=8765)
    storage = parser.add_mutually_exclusive_group()
    storage.add_argument("--local-test", action="store_true", help="serve test files without requiring a token")
    storage.add_argument("--local-origin", action="store_true", help="serve local releases with required bearer authentication")
    args = parser.parse_args()
    r2 = None if args.local_test or args.local_origin else r2_client()
    serve(args.root, args.port, r2, os.environ.get("JVE_UPDATE_TOKEN", "").encode(),
          local_origin=args.local_origin).serve_forever()
