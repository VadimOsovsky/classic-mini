"""Prepare a PAL registry entry, or explicitly verify/publish a single manual."""
import argparse
import hashlib
import http.client
import json
from pathlib import Path
import re
import sys

HOST = 'mister-remote-assets.s3.cloud.ru'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('code', help='NES catalogue code, for example CLV-P-NAAAE')
    parser.add_argument('game', help='Existing Cloud.ru game ID, for example smb1')
    parser.add_argument('pdf', type=Path)
    parser.add_argument('--retro', type=Path, default=Path('E:/RetroGames'))
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--verify', action='store_true')
    mode.add_argument('--upload', action='store_true')
    args = parser.parse_args()
    if not re.fullmatch(r'CLV-P-N[A-Z0-9]{4}', args.code) or not re.fullmatch(r'[a-z0-9]+', args.game):
        parser.error('Invalid NES code or game ID')
    data = args.pdf.read_bytes()
    if args.pdf.suffix.lower() != '.pdf' or not data.startswith(b'%PDF-') or b'%%EOF' not in data[-1024:]:
        parser.error('Expected a complete PDF')
    sha = hashlib.sha256(data).hexdigest()
    key = f'/nes/{args.game}/{args.game}_manual_pal_{sha[:12]}.pdf'
    if args.upload or args.verify:
        sys.dont_write_bytecode = True
        sys.path.insert(0, str(args.retro.resolve() / 'tools'))
        import cloudru_nes as s3
        if s3.host != HOST or s3.endpoint != 's3.cloud.ru' or s3.root != args.retro.resolve():
            raise SystemExit('Unexpected Cloud.ru helper or destination')
        if args.upload:
            conn = http.client.HTTPSConnection(HOST, timeout=30)
            try:
                conn.request('HEAD', key)
                status = conn.getresponse().status
            finally:
                conn.close()
            if status == 404:
                s3.request('PUT', key, data)
            elif status != 200:
                raise SystemExit(f'HEAD returned {status}. No upload.')
        if s3.request('GET', key) != sha:
            raise SystemExit('Remote SHA-256 mismatch. Stop and keep the previous registry entry.')
        print('Verified', len(data), 'bytes')
    else:
        print('Dry run. No network request.')
    print(json.dumps({args.code: {'url': 'https://' + HOST + key, 'sha256': sha}}, indent=2))


if __name__ == '__main__':
    main()
