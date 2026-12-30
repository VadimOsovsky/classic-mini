"""Prepare the optional NES catalogue on the PC and install it through MiSTer."""
import argparse
import json
from pathlib import Path
import re
import shutil
import tempfile

if __package__:
    from . import import_games as stock, mini_assets, mini_usb, nes_pal
else:
    import import_games as stock, mini_assets, mini_usb, nes_pal

# Keep the original cartridge codes (and therefore the save slots) for these.
STOCK = {'castlevania': 'NABQE', 'castlevania-2': 'NABXE',
         'mega-man-2': 'NABBE', 'super-c': 'NABVE'}
# Stable local identifiers in a separate namespace. US release month for sorting.
GAMES = {
    'rescue-rangers-1': ('NXRAE', '1990-06', 'CAPCOM', 2),
    'rescue-rangers-2': ('NXRBE', '1994-01', 'CAPCOM', 2),
    'ducktales': ('NXDAE', '1989-09', 'CAPCOM', 1),
    'ducktales-2': ('NXDBE', '1993-06', 'CAPCOM', 1),
    'darkwing-duck': ('NXDWE', '1992-06', 'CAPCOM', 1),
    'talespin': ('NXTSE', '1991-12', 'CAPCOM', 1),
    'contra': ('NXCOE', '1988-02', 'KONAMI', 2),
    'castlevania-3': ('NXCVE', '1990-09', 'KONAMI', 1),
    'mega-man-1': ('NXMAE', '1987-12', 'CAPCOM', 1),
    'mega-man-3': ('NXMCE', '1990-11', 'CAPCOM', 1),
    'mega-man-4': ('NXMDE', '1992-01', 'CAPCOM', 1),
    'mega-man-5': ('NXMEE', '1992-12', 'CAPCOM', 1),
    'mega-man-6': ('NXMFE', '1994-03', 'NINTENDO', 1),
    'battletoads': ('NXBTE', '1991-06', 'TRADEWEST', 2),
    'contra-force': ('NXCFE', '1992-09', 'KONAMI', 2),
}


def checked(base, item, field):
    path = (base / item[field]).resolve()
    if base.resolve() not in path.parents:
        raise ValueError('File outside collection')
    data = path.read_bytes()
    if stock.sha(data) != item['sha256']:
        raise ValueError(f'Checksum mismatch: {path.name}')
    return data


def prepare(base):
    entries = {item['id']: item for item in json.loads((base / 'catalogue.json').read_bytes())}
    manuals = json.loads((base / 'manuals.json').read_bytes())
    pack = base / 'nes-pack'
    pack.mkdir(exist_ok=True)
    games, covers, pdfs, booklets, cards = {}, {}, {}, {}, []

    def store(name, data):
        (pack / name).write_bytes(data)
        return stock.sha(data)

    def manual(code, item, pal):
        data = checked(base, item, 'path')
        if not data.startswith(b'%PDF-') or b'%%EOF' not in data[-2048:]:
            raise ValueError('Invalid manual ' + code)
        file = code + '.pdf'
        if pal:
            lang = item['language']
            if lang not in ('de', 'en', 'fr', 'es', 'it', 'pt', 'nl', 'ru'):
                raise ValueError('Unexpected manual language')
            file = f'{code}-{lang}-{stock.sha(data)[:12]}.pdf'
            booklets[code] = {lang: file}
        pdfs[file] = store(file, data)

    for slug, key in STOCK.items():
        manual('CLV-P-' + key, manuals[slug + '-eu'], True)
    for index, (slug, (key, date, publisher, players)) in enumerate(GAMES.items()):
        code = 'CLV-P-' + key
        games[code] = {}
        title = entries[slug + '-us']['title']
        for region in ('us', 'eu'):
            uid = slug + '-' + region
            if uid not in entries and region == 'eu':
                continue
            item = entries[uid]
            data = stock.cartridge(checked(base, item, 'rom'))
            pal = region == 'eu'
            if len(data) > 2**20 or item['romRegion'] != region or (pal and (
                    data[7] & 12 != 8 or data[12] & 3 != 1)):
                raise ValueError('Unexpected cartridge ' + uid)
            label = 'Probotector' if pal and slug == 'contra' else title
            label = re.sub(r"[^A-Za-z0-9 .()_-]", '', label)
            games[code][region] = {
                'label': label + (' (Europe)' if pal else ' (USA)'),
                'sha256': store(f'{code}-{region}.nes', data),
            }
            for field, suffix in [('box', '')] if pal else [('box', ''), ('thumbnail', '_small')]:
                path = f'nes/{"covers-eu" if pal else "covers"}/{code}{suffix}.png'
                image = (base / 'covers' / region / (slug + suffix + '.png')).read_bytes()
                if not image.startswith(b'\x89PNG\r\n\x1a\n') or len(image) > 2**20:
                    raise ValueError('Invalid cover ' + uid)
                covers[path] = store(Path(mini_assets.cover_source('nes', path)).name, image)
            manual(code, manuals[uid], pal)
        cards.append(dict(code=code, id=1000 + index, name=title, title=title.lower(),
                          players=players, simultaneous=players == 2, saveCount=0, disk=False,
                          publisher=publisher, releaseDate=date, copyright='',
                          europeanCover='eu' in games[code]))
    (pack / nes_pal.COLLECTION).write_text(json.dumps(dict(games=games, covers=covers, manuals=pdfs), indent=2))
    (pack / 'cards.json').write_text(json.dumps(dict(cards=cards, booklets=booklets), indent=2))
    print(len(cards), 'new games,', len(pdfs), 'manuals')

def activate(pack, lib=stock.LIB):
    """Run on MiSTer from tmpfs. The existing menu remains usable until verified."""
    owner = mini_usb.session('nes')

    def guard():
        if (mini_usb.session('nes') != owner or Path('/tmp/CORENAME').read_text().strip() != 'MENU'
                or any((mini_usb.RAM.parent / flag).exists() for flag in ('paused', 'launching'))):
            raise RuntimeError('Keep NES Mini connected and return to MENU')

    guard()
    if (lib / 'web/mini/nes/layout.json').exists():
        raise ValueError('This NES uses games.json. Add the game on the console.')
    manifest = nes_pal.collection(pack)
    layout = json.loads((pack / 'cards.json').read_bytes())
    codes = {'CLV-P-' + v[0] for v in GAMES.values()}
    if set(manifest['games']) != codes or {g['code'] for g in layout['cards']} != codes:
        raise ValueError('Invalid collection')
    web = lib / 'web/mini'
    target = web / 'nes/menu.json'
    menu = json.loads(target.read_bytes())
    existing = [g for g in menu['catalogue'] if g['code'] not in codes]
    if {g['code'] for g in existing} != {'CLV-P-' + key for key in stock.NES_NAMES}:
        raise ValueError('Unexpected base catalogue')
    menu['catalogue'] = existing + layout['cards']
    sums = {}
    for card in layout['cards']:
        code = card['code']
        for region in ['us', 'eu'] if card['europeanCover'] else ['us']:
            _, path, digest = mini_usb.entry('nes', code, region == 'eu', pack)
            sums[Path(path).name] = digest
    for name, digest in manifest['covers'].items():
        sums[Path(mini_assets.cover_source('nes', name)).name] = digest
    for card in menu['catalogue']:
        code = card['code']
        if code in layout['booklets']:
            card['palBooklets'] = layout['booklets'][code]
    for name, digest in manifest['manuals'].items():
        if not re.fullmatch(r'CLV-P-N[A-Z]{4}(-[a-z]{2}-[0-9a-f]{12})?\.pdf', name):
            raise ValueError('Invalid manual name')
    for name, digest in {**sums, **manifest['manuals']}.items():
        if stock.sha((pack / name).read_bytes()) != digest:
            raise ValueError('Bad package file ' + name)
    folder = mini_usb.EXTRAS + '/nes'
    free = int(mini_usb.transfer('nes', "df -k /var/lib | tail -1 | awk '{print $(NF-2)}'"))
    needed = sum((pack / name).stat().st_size for name in sums)
    if free * 1024 < needed + 24 * 1024**2:
        raise RuntimeError('Not enough free space on NES Mini')
    batch = {}
    size = 0
    for name in sums:
        data = (pack / name).read_bytes()
        batch[name] = data
        size += len(data)
        if size >= 4 * 1024**2:
            guard()
            mini_usb.upload('nes', batch)
            batch, size = {}, 0
    if batch:
        mini_usb.upload('nes', batch)
    received = mini_usb.transfer('nes', f'cd {folder}; sha256sum ' + ' '.join(sums), timeout=90)
    if {n: h for h, n in (line.split() for line in received.decode().splitlines())} != sums:
        raise ValueError('Readback failed')
    mini_assets.read_covers('nes', manifest['covers'])
    guard()
    backup = Path(tempfile.mkdtemp(prefix='before-collection-', dir=lib))
    print('Backup', backup)
    for old in [target, lib / nes_pal.COLLECTION]:
        if old.exists():
            shutil.copyfile(old, backup / old.name)
    for name in manifest['manuals']:
        dest = web / 'manuals' / name
        if dest.exists() and stock.sha(dest.read_bytes()) != manifest['manuals'][name]:
            raise FileExistsError(dest)
        if not dest.exists():
            temp = dest.with_suffix('.pdf.new')
            shutil.copyfile(pack / name, temp)
            temp.replace(dest)
    guard()
    for path, data in [(lib / nes_pal.COLLECTION, (pack / nes_pal.COLLECTION).read_bytes()),
                       (target, json.dumps(menu, separators=(',', ':')).encode())]:
        temp = path.with_suffix('.json.new')
        temp.write_bytes(data)
        temp.replace(path)
    print(len(sums), 'files verified on NES Mini,', len(menu['catalogue']), 'cards')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['prepare', 'install'])
    parser.add_argument('directory', type=Path)
    args = parser.parse_args()
    if args.action == 'prepare':
        prepare(args.directory)
    else:
        activate(args.directory)
