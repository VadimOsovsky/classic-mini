"""Install and serve only the current Mini's verified cover art."""
import asyncio
from http import HTTPStatus
import io
import json
import re
import subprocess
import tarfile

if __package__:
    from . import import_games as stock, mini_usb, nes_pal
else:
    import import_games as stock, mini_usb, nes_pal

WEB = stock.LIB / 'web/mini'
PREFIX = '/classic-mini/mini/'


def sources(model, web=WEB):
    codes = {'CLV-P-' + key for key in stock.MODELS[model][2]}
    paths = {f'{model}/covers/{code}{suffix}.png' for code in codes for suffix in ('', '_small')}
    if model == 'nes':
        paths.update(f'nes/covers-eu/{code}.png' for code in codes
                     if (web / f'nes/covers-eu/{code}.png').is_file())
    return sorted(paths)


def cover_source(model, path):
    match = re.fullmatch(model + r'/(covers|covers-eu)/(CLV-P-[A-Z]{5})(_small)?\.png', path)
    if match and model == 'nes' and nes_pal.extra(match[2]):
        suffix = '-eu' if match[1] == 'covers-eu' else ''
        return f'{mini_usb.EXTRAS}/nes/{match[2]}{suffix}{match[3] or ""}.png'
    if not match or match[2][6:] not in stock.MODELS[model][2]:
        raise ValueError('Unexpected cover path')
    if match[1] == 'covers-eu':
        return f'{mini_usb.EXTRAS}/{model}/{match[2]}.png'
    return f'{stock.GAMES}/{match[2]}/{match[2]}{match[3] or ""}.png'


def install(model, web=WEB, lib=stock.LIB):
    manifest = {}
    extras = {}
    for path in sources(model, web):
        data = (web / path).read_bytes()
        manifest[path] = stock.sha(data)
        if '/covers-eu/' in path:
            extras[cover_source(model, path).split('/')[-1]] = data
    if extras:
        mini_usb.upload(model, extras)
    read_covers(model, manifest)
    target = lib / f'assets-{model}.json'
    temp = target.with_suffix('.new')
    temp.write_text(json.dumps(manifest, indent=2, sort_keys=True) + '\n')
    temp.replace(target)
    print(len(manifest), 'covers verified on', model)


def read_covers(model, manifest):
    # A single SSH connection for the whole carousel. Never extract paths to disk.
    paths = {cover_source(model, path).lstrip('/'): path for path in manifest}
    data = mini_usb.transfer(model, 'cd /; tar cf - ' + ' '.join(paths), timeout=20)
    images = {}
    with tarfile.open(fileobj=io.BytesIO(data), mode='r:') as bundle:
        for item in bundle:
            path = paths.pop(item.name)
            if not item.isfile() or item.size > 2**20:
                raise ValueError('Unexpected cover')
            image = bundle.extractfile(item).read()
            if stock.sha(image) != manifest[path]:
                raise ValueError('Mini cover checksum mismatch: ' + path)
            images[path] = image
    if paths:
        raise ValueError('Missing covers')
    return images


class Assets:
    def __init__(self, current, lib=stock.LIB):
        self.current = current
        self.lib = lib
        self.owner = self.covers = None
        self.lock = None

    def clear(self):
        self.owner = self.covers = None

    async def get(self, model, path):
        # On MiSTer's Python 3.9 the lock binds to the loop at construction.
        if self.lock is None:
            self.lock = asyncio.Lock()
        async with self.lock:
            owner = model, mini_usb.session(model)
            if self.owner != owner:
                self.clear()
                manifest = json.loads((self.lib / f'assets-{model}.json').read_text())
                if model == 'nes':
                    manifest.update(nes_pal.collection(self.lib).get('covers', {}))
                if path not in manifest:
                    raise KeyError(path)
                covers = await asyncio.to_thread(read_covers, model, manifest)
                if self.current() != model or mini_usb.session(model) != owner[1]:
                    raise RuntimeError('Mini disconnected')
                self.owner, self.covers = owner, covers
            return self.covers[path]

    async def request(self, url, headers):
        if not url.startswith(PREFIX):
            return None  # WebSocket handshake
        path = url[len(PREFIX):]
        model = self.current()
        if model not in stock.MODELS or not path.endswith('.png'):
            return HTTPStatus.NOT_FOUND, [], b''
        try:
            data = await self.get(model, path)
        except KeyError:
            return HTTPStatus.NOT_FOUND, [], b''
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError, tarfile.TarError) as error:
            print('Classic Mini asset unavailable:', error, flush=True)
            return HTTPStatus.SERVICE_UNAVAILABLE, [], b''
        return HTTPStatus.OK, [('Content-Type', 'image/png'), ('Cache-Control', 'private, no-store')], data
