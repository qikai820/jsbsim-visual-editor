#!/usr/bin/env python3
"""Wrap a Tauri Debian build in the signed, per-user Linux beta launcher."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
ENTRY = 'jsbsim-visual-editor'

LAUNCH = r'''#!/bin/sh
set -eu
prefix=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
seed="$prefix/lib/JSBSim Visual Editor/beta"
data=${XDG_DATA_HOME:-"$HOME/.local/share"}
root="$data/jsbsim-visual-editor-beta"
if [ ! -e "$root" ]; then
    mkdir -p "$data"
    stage=$(mktemp -d "$data/.jsbsim-beta.XXXXXXXX")
    trap 'rm -rf -- "$stage"' EXIT
    cp -R "$seed/." "$stage/"
    mv -Tn "$stage" "$root"
fi
if ! cmp -s "$seed/release.pub" "$root/release.pub"; then
    echo "JSBSim Beta signing key mismatch. Existing installation left untouched." >&2
    exit 1
fi
token="${XDG_CONFIG_HOME:-$HOME/.config}/jsbsim-visual-editor-beta/access.token"
if [ -s "$token" ] && [ ! -e "$root/access.token" ]; then
    install -m600 "$token" "$root/access.token"
fi
exec "$root/run-jve.sh" "$@"
'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('deb', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--build', type=int, required=True)
    parser.add_argument('--api', required=True)
    parser.add_argument('--public-key', type=Path, required=True)
    args = parser.parse_args()
    api = urlsplit(args.api)
    if api.scheme != 'https' or not api.hostname or api.username or args.api != 'https://' + api.netloc:
        parser.error('expected HTTPS origin')
    if args.build <= 0 or args.output.exists():
        parser.error('expected a positive build and a new package path')
    pub = args.public_key.read_bytes()
    if not pub.startswith(b'-----BEGIN PUBLIC KEY-----') or b'PRIVATE KEY' in pub:
        parser.error('expected the release public key')
    with tempfile.TemporaryDirectory() as temp:
        tree = Path(temp) / 'package'
        subprocess.run(['dpkg-deb', '-R', args.deb, tree], check=True)
        control = tree / 'DEBIAN/control'
        version = subprocess.check_output(['dpkg-deb', '-f', args.deb, 'Version'], text=True).strip()
        executable = tree / 'usr/bin' / ENTRY
        lib = tree / 'usr/lib/JSBSim Visual Editor'
        seed = lib / 'beta'
        target = seed / 'versions' / str(args.build)
        target.mkdir(parents=True)
        executable.rename(target / ENTRY)
        (lib / 'builtin-simulation').rename(target / 'builtin-simulation')
        shutil.copy2(HERE / 'target/release/jve-updater', seed / 'jve-updater')
        (seed / 'state.json').write_text(json.dumps({'current': {'build': args.build, 'version': version}}))
        (seed / 'config.json').write_text(json.dumps({'api': args.api, 'channel': 'beta'}))
        (seed / 'release.pub').write_bytes(pub)
        (seed / 'run-jve.sh').write_text((HERE / 'run-beta.sh').read_text())
        (seed / 'run-jve.sh').chmod(0o755)
        executable.write_text(LAUNCH)
        executable.chmod(0o755)
        files = sorted(p for p in (tree / 'usr').rglob('*') if p.is_file() and not p.is_symlink())
        with (tree / 'DEBIAN/md5sums').open('w') as sums:
            for path in files:
                with path.open('rb') as stream:
                    digest = hashlib.file_digest(stream, 'md5').hexdigest()
                print(digest, path.relative_to(tree), sep='  ', file=sums)
        kib = sum((p.stat().st_size + 1023) // 1024 for p in files)
        control.write_text(re.sub(r'Installed-Size: \d+', f'Installed-Size: {kib}', control.read_text()))
        subprocess.run(['dpkg-deb', '--root-owner-group', '-Zxz', '-z4', '--build', tree, args.output], check=True)


if __name__ == '__main__':
    main()
