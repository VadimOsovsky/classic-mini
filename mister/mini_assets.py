"""Install and serve only the current Mini's verified cover art."""
import asyncio
from http import HTTPStatus
import io
import json
import re
import secrets
import subprocess
import tarfile

if __package__:
    from . import import_games as stock, mini_usb, nes_database, nes_library, nes_pal
else:
    import import_games as stock, mini_usb, nes_database, nes_library, nes_pal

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


def library_covers(library):
    # Multiple cards may share artwork. Use stdin instead of hundreds of SSH
    # arguments, and limit peak memory by fetching a batch at a time.
    paths = {}
    for url, (path, digest) in library.covers.items():
        paths.setdefault(path.lstrip('/'), []).append((url, digest))
    images = {}
    names = list(paths)
    for start in range(0, len(names), 64):
        batch = names[start:start + 64]
        data = mini_usb.transfer(library.model, 'cd /; tar cf - -T -',
                                 ('\n'.join(batch) + '\n').encode(), timeout=45)
        with tarfile.open(fileobj=io.BytesIO(data), mode='r:') as bundle:
            for item in bundle:
                if not item.isfile() or item.size > 2**20 or item.name not in paths:
                    raise ValueError('Invalid NES cover')
                image = bundle.extractfile(item).read()
                if not image.startswith(b'\x89PNG\r\n\x1a\n'):
                    raise ValueError('Not a PNG')
                for url, digest in paths.pop(item.name):
                    if digest and stock.sha(image) != digest:
                        raise ValueError('Unexpected cover checksum ' + url)
                    images[url] = image
    if paths:
        raise ValueError('Missing NES covers')
    return images


def read_covers(model, manifest, games=None):
    # A single SSH connection for the whole carousel. Never extract paths to disk.
    paths = {}
    for path in manifest:
        source = cover_source(model, path)
        if games is not None:
            code = path.split('/')[-1].split('.')[0].removesuffix('_small')
            if code not in games or games[code]['hidden']:
                continue
            key = 'thumbnail' if path.endswith('_small.png') else 'cover'
            source = nes_database.source(games[code], key, source, '/covers-eu/' in path)
        paths[source.lstrip('/')] = path
    if not paths:
        return {}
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


def cover_pack_id(library):
    # A previous download was verified by library_covers. Reuse it across
    # power cycles only when every public image still has the same digest.
    digests = {name: digest for name, (_, digest) in library.covers.items()}
    if not all(digests.values()):
        return secrets.token_hex(16)
    return stock.sha(json.dumps(digests, sort_keys=True).encode())


def cover_pack(model, covers):
    # Use browser-native FormData parsing. Only the public PNG names are sent.
    boundary = secrets.token_hex(16)
    parts = []
    for path, image in covers.items():
        name = path.removeprefix(model + '/')
        parts.extend([
            (f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"; '
             'filename="cover.png"\r\nContent-Type: image/png\r\n\r\n').encode(),
            image, b'\r\n',
        ])
    parts.append(f'--{boundary}--\r\n'.encode())
    return 'multipart/form-data; boundary=' + boundary, b''.join(parts)


class Assets:
    def __init__(self, current, lib=stock.LIB):
        self.current = current
        self.lib = lib
        self.clear()
        self.lock = None

    def clear(self):
        self.owner = self.covers = None
        self.catalogue = self.games = None
        self.pack_id = None
        nes_library.bind(self.lib, None)

    async def refresh(self, owner):
        model = owner[0]
        games = await asyncio.to_thread(nes_database.read, model)
        if (self.lib / 'web/mini' / model / 'layout.json').exists() and not isinstance(games, nes_library.Library):
            raise ValueError('Expected games.json v2 on Mini')
        if self.current() != model or mini_usb.session(model) != owner[1]:
            raise RuntimeError('Mini disconnected')
        if self.catalogue != owner or games != self.games or type(games) != type(self.games):
            self.clear()
            self.catalogue, self.games = owner, games
            if isinstance(games, nes_library.Library):
                self.pack_id = cover_pack_id(games)
            nes_library.bind(self.lib, games)

    async def get(self, model, path):
        # On MiSTer's Python 3.9 the lock binds to the loop at construction.
        if self.lock is None:
            self.lock = asyncio.Lock()
        async with self.lock:
            owner = model, mini_usb.session(model)
            layout = self.lib / 'web/mini' / model / 'layout.json'
            if path == model + '/menu.json' or (self.catalogue != owner and layout.exists()):
                await self.refresh(owner)
            games = self.games if self.catalogue == owner else None
            if path == model + '/menu.json':
                base = (json.loads(layout.read_bytes()) if isinstance(games, nes_library.Library)
                        else json.loads(layout.with_name('menu.json').read_bytes()))
                menu = nes_database.visible(base, games)
                if self.pack_id:
                    menu['coverPack'] = self.pack_id
                return json.dumps(menu, separators=(',', ':')).encode()
            pack = self.pack_id and path == model + '/covers/' + self.pack_id
            if self.owner != owner:
                if isinstance(games, nes_library.Library):
                    if not pack and path not in games.covers:
                        raise KeyError(path)
                    covers = await asyncio.to_thread(library_covers, games)
                else:
                    manifest = json.loads((self.lib / f'assets-{model}.json').read_text())
                    if model == 'nes':
                        manifest.update(nes_pal.collection(self.lib).get('covers', {}))
                    if path not in manifest:
                        raise KeyError(path)
                    covers = await asyncio.to_thread(read_covers, model, manifest, games)
                if self.current() != model or mini_usb.session(model) != owner[1]:
                    raise RuntimeError('Mini disconnected')
                self.owner, self.covers = owner, covers
            return self.covers if pack else self.covers[path]

    async def request(self, url, headers):
        if not url.startswith(PREFIX):
            return None  # WebSocket handshake
        path = url[len(PREFIX):]
        model = self.current()
        menu = model in stock.MODELS and path == model + '/menu.json'
        pack = model in stock.MODELS and self.pack_id and path == model + '/covers/' + self.pack_id
        if model not in stock.MODELS or not (menu or pack or path.endswith('.png')):
            return HTTPStatus.NOT_FOUND, [], b''
        try:
            data = await self.get(model, path)
        except KeyError:
            return HTTPStatus.NOT_FOUND, [], b''
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError, tarfile.TarError) as error:
            print('Classic Mini asset unavailable:', error, flush=True)
            return HTTPStatus.SERVICE_UNAVAILABLE, [], b''
        mime = 'application/json' if menu else 'image/png'
        if pack:
            mime, data = cover_pack(model, data)
        return HTTPStatus.OK, [('Content-Type', mime), ('Cache-Control', 'private, no-store')], data
