"""Read the console catalogue and migrate older installations."""
import json
from pathlib import Path
import re

if __package__:
    from . import import_games as stock, mini_usb, nes_library, nes_pal
else:
    import import_games as stock, mini_usb, nes_library, nes_pal

FILE = mini_usb.EXTRAS + '/nes/games.json'
MANUAL = '/classic-mini/mini/manuals/'
LIMIT = 2 * 1024 * 1024


def decode(raw, model='nes'):
    if len(raw) > LIMIT:
        raise ValueError('NES database too large')
    db = json.loads(raw)
    if not isinstance(db, dict) or db.get('version') not in (1, 2) or not isinstance(db.get('games'), list):
        raise ValueError('Unknown NES database format')
    if model not in stock.MODELS or (model == 'famicom' and db['version'] != 2):
        raise ValueError('Unexpected Mini model or version')
    pattern = 'CLV-P-H[A-Z]{3}J' if model == 'famicom' else 'CLV-P-N[A-Z0-9]{4}'
    games = {}
    for game in db['games']:
        if not isinstance(game, dict) or type(game.get('hidden')) is not bool:
            raise ValueError('Expected a boolean hidden flag')
        code = game.get('code')
        if not isinstance(code, str) or not re.fullmatch(pattern, code) or code in games:
            raise ValueError('Invalid or duplicate NES code')
        if not isinstance(game.get('eu', {}), dict):
            raise ValueError('Invalid regional entry')
        games[code] = game
    return nes_library.Library(games, model) if db['version'] == 2 else games


def read(model='nes'):
    # Older consoles have no database. Never treat a broken one as absent.
    path = f'{mini_usb.EXTRAS}/{model}/games.json'
    raw = mini_usb.transfer(model, f'if test -e {path}; then head -c {LIMIT + 1} {path}; else printf missing; fi')
    return None if raw == b'missing' else decode(raw, model)


def source(game, key, expected, pal=False):
    # Only use a path authorised by the corresponding MiSTer manifest. These
    # names enter SSH commands and must never be arbitrary text from USB.
    path = game.get('eu', {}).get(key, game.get(key)) if pal else game.get(key)
    if path != expected:
        raise ValueError('Unexpected NES ' + key)
    return path


def build(menu, lib=stock.LIB):
    if __package__:
        from .mini_assets import cover_source
    else:
        from mini_assets import cover_source
    extras = nes_pal.collection(lib).get('games', {})
    manuals = lib / 'web/mini/manuals'
    games = []
    for card in menu['catalogue']:
        code = card['code']
        game = dict(code=code, name=card['name'], hidden=False,
                    rom=mini_usb.entry('nes', code, False, lib)[1],
                    cover=cover_source('nes', f'nes/covers/{code}.png'),
                    thumbnail=cover_source('nes', f'nes/covers/{code}_small.png'),
                    manual=MANUAL + code + '.pdf')
        eu = {}
        if (code[6:] in nes_pal.EUROPE and (lib / nes_pal.MANIFEST).exists()
                or 'eu' in extras.get(code, {})):
            eu['rom'] = mini_usb.entry('nes', code, True, lib)[1]
        if card.get('europeanCover'):
            eu['cover'] = cover_source('nes', f'nes/covers-eu/{code}.png')
        if card.get('palBooklets'):
            eu['manuals'] = {lang: MANUAL + name for lang, name in card['palBooklets'].items()}
        if code == 'CLV-P-NAAAE':
            editions = list(manuals.glob('smb1_manual_pal_*.pdf'))
            if len(editions) == 1:
                eu['manual'] = MANUAL + editions[0].name
        if eu:
            game['eu'] = eu
        games.append(game)
    return (json.dumps(dict(version=1, games=games), ensure_ascii=False, indent=2) + '\n').encode()


def menu_data(lib=stock.LIB):
    return json.loads((lib / 'web/mini/nes/menu.json').read_bytes())


def visible(menu, games):
    if isinstance(games, nes_library.Library):
        return dict(menu, catalogue=games.cards)
    if games is None:
        return menu
    cards = []
    for card in menu['catalogue']:
        code = card['code']
        game = games.get(code)
        if not game:
            raise ValueError('Incomplete NES database')
        if game['hidden']:
            continue
        manual = source(game, 'manual', MANUAL + code + '.pdf')
        entry = dict(card, hidden=False, manual=manual)
        entry.pop('palBooklets', None)
        editions = game.get('eu', {}).get('manuals', {})
        if not isinstance(editions, dict):
            raise ValueError('Invalid NES manuals')
        for lang, link in editions.items():
            if not isinstance(link, str) or not re.fullmatch('[a-z]{2}', lang) or not re.fullmatch(
                    MANUAL + code + '-' + lang + r'-[0-9a-f]{12}\.pdf', link):
                raise ValueError('Invalid PAL manual link')
            entry.setdefault('palBooklets', {})[lang] = link[len(MANUAL):]
        cards.append(entry)
    if not cards:
        raise ValueError('NES menu needs at least one visible game')
    return dict(menu, catalogue=cards)


def install(lib=stock.LIB):
    owner = mini_usb.session('nes')
    menu = menu_data(lib)
    raw = build(menu, lib)
    games = decode(raw)
    visible(menu, games)
    paths = set()
    for game in games.values():
        for variant in (game, game.get('eu', {})):
            paths.update(variant[k] for k in ('rom', 'cover', 'thumbnail') if k in variant)
            links = list(variant.get('manuals', {}).values())
            if 'manual' in variant:
                links.append(variant['manual'])
            for link in links:
                if not (lib / 'web/mini/manuals' / Path(link).name).is_file():
                    raise ValueError('Missing PDF ' + link)
    mini_usb.transfer('nes', 'while IFS= read -r path; do test -s "$path" || exit 1; done',
                      ('\n'.join(sorted(paths)) + '\n').encode(), timeout=20)
    if mini_usb.session('nes') != owner:
        raise RuntimeError('NES reconnected')
    # upload never replaces a different file, including user-edited flags.
    mini_usb.upload('nes', {'games.json': raw})
    if read() != games or mini_usb.session('nes') != owner:
        raise ValueError('NES database readback failed')
    print(FILE, len(games), 'games,', len(paths), 'verified media paths')


def upgrade(raw, lib=stock.LIB):
    """One-time import only. Do not consult the old manifests at runtime."""
    games = decode(raw)
    if isinstance(games, nes_library.Library):
        raise ValueError('Already upgraded')
    menu = menu_data(lib)
    cards = {card['code']: card for card in menu['catalogue']}
    if set(cards) != set(games):
        raise ValueError('Check the old catalogue before upgrading')
    covers = json.loads((lib / 'assets-nes.json').read_bytes())
    covers.update(nes_pal.collection(lib).get('covers', {}))
    names = {'CLV-P-NXCOE': 'Probotector', 'CLV-P-NABVE': 'Probotector II - Return of the Evil Forces',
             'CLV-P-NACBE': 'Shadow Warriors'}
    for code, game in games.items():
        card = cards[code]
        for field in ('id', 'players', 'simultaneous', 'releaseDate', 'title', 'publisher', 'copyright', 'saveCount'):
            if field in card:
                game[field] = card[field]
        eu = game.setdefault('eu', {})
        if code in names:
            eu['name'] = names[code]
        if code[6:] in nes_pal.SHARED:
            eu['pal'] = True
        for item in (game, eu):
            if 'rom' in item:
                filename, path, checksum = mini_usb.entry('nes', code, item is eu, lib)
                source(item, 'rom', path)
                item.update(file=filename, romSha256=checksum)
        game['coverSha256'] = covers[f'nes/covers/{code}.png']
        game['thumbnailSha256'] = covers[f'nes/covers/{code}_small.png']
        if 'cover' in eu:
            eu['coverSha256'] = covers[f'nes/covers-eu/{code}.png']
        if not eu:
            del game['eu']
    result = (json.dumps(dict(version=2, games=list(games.values())), ensure_ascii=False, indent=2) + '\n').encode()
    decode(result)
    return result


def migrate(lib=stock.LIB):
    owner = mini_usb.session('nes')
    old = mini_usb.transfer('nes', f'head -c {LIMIT + 1} {FILE}')
    new = upgrade(old, lib)
    layout = menu_data(lib)
    del layout['catalogue']
    target = lib / 'web/mini/nes/layout.json'
    tmp = target.with_suffix('.json.new')
    tmp.write_text(json.dumps(layout, separators=(',', ':')))
    tmp.replace(target)
    if mini_usb.session('nes') != owner:
        raise RuntimeError('NES reconnected')
    command = f"""cd {nes_library.ROOT}
umask 077
temp=$(mktemp .games.XXXXXX)
trap 'unlink "$temp" 2>/dev/null || true' EXIT
cat > "$temp"
echo "{stock.sha(new)}  $temp" | sha256sum -c - >/dev/null
echo "{stock.sha(old)}  games.json" | sha256sum -c - >/dev/null
ln games.json games.v1.backup
mv "$temp" games.json
sync"""
    mini_usb.transfer('nes', command, new, timeout=30)
    if read() != decode(new) or mini_usb.session('nes') != owner:
        raise ValueError('NES catalogue verification failed')
    print('Verified games.json v2', stock.sha(new))


if __name__ == '__main__':
    if read() is None:
        install()
    migrate()
