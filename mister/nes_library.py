"""Version 2 of the USB catalogue. No game list or file manifest on MiSTer."""
import re
from urllib.parse import urlsplit

if __package__:
    from . import import_games as stock
else:
    import import_games as stock

ROOT = '/var/lib/classic-mini/nes'
WORLD = 'Super Mario Bros. (World).nes'
MANUAL = '/classic-mini/mini/manuals/'
_active = {}


def bind(lib, games):
    # Publish a complete snapshot at once. The service clears it on unplug.
    if isinstance(games, Library):
        _active[lib] = games
    else:
        _active.pop(lib, None)


def current(lib=stock.LIB, model='nes'):
    games = _active.get(lib)
    return games if games is not None and games.model == model else None


def media(code, value, ext, model='nes'):
    if not isinstance(value, str):
        raise ValueError('Missing NES ' + ext)
    stock_dir = f'{stock.GAMES}/{code}/'
    if value.startswith(stock_dir):
        if value != stock_dir + code + '.' + ext and not (ext == 'png' and value == stock_dir + code + '_small.png'):
            raise ValueError('Unexpected factory path')
        return value
    root = '/var/lib/classic-mini/' + model
    name = value.removeprefix(root + '/')
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,119}\.' + ext, name):
        raise ValueError('Unsafe NES filename')
    return root + '/' + name


def manual(value):
    if not isinstance(value, str) or len(value) > 2048 or any(ord(c) < 33 or c == '\\' for c in value):
        raise ValueError('Invalid manual link')
    if re.fullmatch(MANUAL + r'[A-Za-z0-9_-]+\.pdf', value):
        return value
    url = urlsplit(value)
    if not value.startswith('https://') or not url.hostname or url.username is not None:
        raise ValueError('Expected HTTPS or a local manual link')
    return value


def digest(item, field):
    value = item.get(field + 'Sha256')
    if value is not None and (not isinstance(value, str) or not re.fullmatch('[a-f0-9]{64}', value)):
        raise ValueError('Invalid NES checksum')
    return value


def text(item, key, default=''):
    value = item.get(key, default)
    if not isinstance(value, str) or len(value) > 256 or not value.strip() and key == 'name':
        raise ValueError('Invalid NES ' + key)
    return value


class Library(dict):
    """The keys are stable game IDs, independent of title, order and region."""
    def __init__(self, games, model='nes'):
        super().__init__(games)
        self.model = model
        self.cards = []
        self.covers = {}
        for index, (code, game) in enumerate(self.items()):
            if game['hidden']:
                continue
            eu = game.get('eu', {})
            if model == 'famicom' and eu:
                raise ValueError('Famicom has no PAL region')
            name = text(game, 'name')
            players = game.get('players', 1)
            if type(players) is not int or players not in (1, 2, 3, 4):
                raise ValueError('Invalid player count')
            if type(game.get('simultaneous', False)) is not bool or type(self.pal(code)) is not bool:
                raise ValueError('Invalid simultaneous or pal flag')
            filename, _, _ = self.entry(code, False)
            if self.pal(code):
                self.entry(code, True)
            langs = eu.get('manuals', {})
            if not isinstance(langs, dict) or any(not re.fullmatch('[a-z]{2}', k) for k in langs):
                raise ValueError('Invalid manual languages')
            links = {lang: manual(link) for lang, link in langs.items()}
            if 'manual' in eu:
                links['default'] = manual(eu['manual'])
            card = dict(code=code, name=name, id=game.get('id', 10000 + index),
                        players=players, simultaneous=game.get('simultaneous', False),
                        releaseDate=text(game, 'releaseDate'), publisher=text(game, 'publisher'),
                        copyright=text(game, 'copyright'), title=text(game, 'title', name.lower()),
                        saveCount=game.get('saveCount', 0), disk=filename.endswith('.fds'), hidden=False,
                        europeanName=text(eu, 'name') if 'name' in eu else None,
                        europeanCover='cover' in eu, manual=manual(game['manual']) if 'manual' in game else None,
                        europeanManuals=links)
            if type(card['id']) is not int or type(card['saveCount']) is not int:
                raise ValueError('Invalid NES metadata')
            # Keep older tablets compatible with local PAL scans.
            files = {lang: url[len(MANUAL):] for lang, url in links.items()
                     if url.startswith(MANUAL + code + '-')}
            if files:
                card['palBooklets'] = files
            self.cards.append(card)
            for item, field, path in [(game, 'cover', 'covers/' + code),
                                      (game, 'thumbnail', 'covers/' + code + '_small'),
                                      (eu, 'cover', 'covers-eu/' + code)]:
                if item is eu and field not in item:
                    continue
                if field == 'thumbnail' and field not in item:
                    field = 'cover'
                self.covers[model + '/' + path + '.png'] = (media(code, item.get(field), 'png', model), digest(item, field))
        if not self.cards:
            raise ValueError('NES menu needs at least one visible game')

    def pal(self, code):
        eu = self.get(code, {}).get('eu', {})
        return eu.get('pal', 'rom' in eu)

    def entry(self, code, pal):
        game = self.get(code)
        if not game or game['hidden']:
            raise ValueError('Unknown or hidden NES game')
        eu = game.get('eu', {})
        item = eu if pal and 'rom' in eu else game
        rom = item.get('rom')
        ext = 'nes'
        if self.model == 'famicom' and isinstance(rom, str) and rom.endswith(('.qd', '.fds')):
            ext = rom.rsplit('.', 1)[1]
            if ext == 'qd' and not rom.startswith(stock.GAMES + '/'):
                raise ValueError('Use FDS for additional disks')
        suffix = 'nes' if ext == 'nes' else 'fds'
        name = item.get('file', code + (' - Game (Europe).' if item is eu else ' - Game.') + suffix)
        if not isinstance(name, str) or not (
                (code in ('CLV-P-NAAAE', 'CLV-P-HAAAJ') and name == WORLD and item is game and ext == 'nes')
                or re.fullmatch(code + r' - [a-zA-Z0-9 .()_-]{1,125}\.' + suffix, name)):
            raise ValueError('Invalid NES launch filename')
        return name, media(code, rom, ext, self.model), digest(item, 'rom')
