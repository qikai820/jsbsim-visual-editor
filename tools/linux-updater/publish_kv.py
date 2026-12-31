#!/usr/bin/env python3
"""Publish an existing signed Linux channel through a private Workers KV binding."""
import argparse
import base64
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time

from cryptography.hazmat.primitives.serialization import load_pem_public_key

PART = 8 * 1024 * 1024  # Must match worker.mjs.
CONFIG = Path(__file__).with_name('wrangler.kv.toml')


def kv(action, *args):
    command = [os.environ.get('WRANGLER', 'wrangler'), 'kv', 'key', action, *args,
               '--remote', '--config', str(CONFIG), '--binding', 'RELEASE_KV']
    return subprocess.run(command, stdout=subprocess.PIPE, check=True, timeout=180).stdout


def verified(data, key, channel):
    signed = json.loads(data)
    message = base64.b64decode(signed['payload'], validate=True)
    key.verify(base64.b64decode(signed['signature'], validate=True), message)
    release = json.loads(message)
    if release['channel'] != channel or release['platform'] != 'linux-x86_64':
        raise ValueError('unexpected release platform or channel')
    return release


def upload(item):
    name, data = item
    with tempfile.NamedTemporaryFile() as part:
        part.write(data)
        part.flush()
        for attempt in range(3):
            try:
                kv('put', name, '--path', part.name)
                if kv('get', name) == data:
                    print('verified', name, len(data), flush=True)
                    return
            except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
                if attempt == 2:
                    raise
            time.sleep(2 ** (attempt + 1))
    raise ValueError('KV readback mismatch: ' + name)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('feed', type=Path)
    parser.add_argument('--public-key', type=Path, required=True)
    parser.add_argument('--channel', choices=('beta', 'stable'), default='beta')
    args = parser.parse_args()
    key = load_pem_public_key(args.public_key.read_bytes())
    name = f'jve/{args.channel}.json'
    data = (args.feed / f'{args.channel}.json').read_bytes()
    release = verified(data, key, args.channel)
    if release['expires'] <= time.time():
        raise ValueError('release expired')

    def check_previous():
        keys = json.loads(kv('list', '--prefix', name))
        if any(entry['name'] == name for entry in keys):
            current = kv('get', name)
            if current == data:
                return True
            if verified(current, key, args.channel)['build'] >= release['build']:
                raise ValueError('refusing to replace an equal or newer build')
        return False

    if check_previous():
        print('already published')
        return
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        for obj in [*release['delta'].values(), release['full']]:
            sha = obj['sha256']
            path = args.feed / 'objects' / sha
            with path.open('rb') as stream:
                if path.stat().st_size != obj['size'] or hashlib.file_digest(stream, 'sha256').hexdigest() != sha:
                    raise ValueError('invalid local object')
                stream.seek(0)
                for start in range(0, obj['size'], 3 * PART):
                    parts = [(f'jve/{sha}/{i // PART}', stream.read(PART))
                             for i in range(start, min(start + 3 * PART, obj['size']), PART)]
                    list(pool.map(upload, parts))
    # KV is eventually consistent. Do not change the channel until every
    # immutable part has been read back. Serialize publishers per channel.
    if not check_previous():
        with tempfile.NamedTemporaryFile() as index:
            index.write(data)
            index.flush()
            kv('put', name, '--path', index.name)
    print('published', args.channel, release['build'])


if __name__ == '__main__':
    main()
