# Ресурсы Classic Mini

Здесь храним оригиналы с каждой консоли в отдельной папке. Внутри сохраняем исходные имена и пути, чтобы не потерять связи между атласами, шрифтами и описаниями игр. При подготовке веб-сборки выбираем только нужные файлы.

## NES Classic Mini

В [nes](nes/) хранятся файлы из `/media/fat/playroom-crt/nes-classic-assets` на MiSTer и с NES Classic Mini. Три шрифта интерфейса из первой копии побайтово совпадают с файлами подключённой консоли.

| Папка | Содержимое |
| --- | --- |
| [sprites](nes/usr/share/clover-ui/resources/sprites/) | Атлас `nes.png` размером 512 × 1024 и координаты 170 спрайтов в `nes.json` |
| [fonts/nes](nes/usr/share/clover-ui/resources/fonts/nes/) | Три растровых шрифта в контейнерах `.fnt` |
| [scripts](nes/usr/share/clover-ui/resources/scripts/) | Штатные сценарии меню для сверки поведения, включая выбор языка |
| [Заводские переводы](nes/var/squashfs/usr/share/clover-ui/resources/strings/) | `usa_en`, `eur_fr`, `eur_de`, `eur_it`, `eur_es`, `eur_nl`, `eur_pt` и `eur_ru` из SquashFS. В текущей файловой системе Hakchi меняет заголовок правовых сведений |
| [Шрифты каталога](nes/var/squashfs/usr/share/games/nes/kachikachi/) | Заводские `title.fnt` и `copyright.fnt` для названий и сведений об играх NES |
| [Описания](nes/usr/share/games/nes/kachikachi/) | 30 файлов `.desktop` с названиями, идентификаторами и другими метаданными |
| [Обложки](nes/var/squashfs/usr/share/games/nes/kachikachi/) | 30 пар обложек и миниатюр, ещё одна пара для `PRODUCTION-TESTS` |

Обложки сопоставляем с описаниями по полю `Icon`, начиная от папки `nes/`. Для миниатюры добавляем `_small` перед расширением. Поле `Exec` относится к ПО оригинальной консоли. На MiSTer оно не используется.

Сцену `defaultscene.scn` и сценарии используем как справочные материалы. Штатные русские и английские подписи и три размера шрифта NES используются также в меню Famicom. Canvas 2D рисует векторный текст по метрикам BMFont. Растровые символы используются при недоступности WOFF2. Шрифт заголовков Hakchi из `usr/share/fonts/title.fnt` одинаковый на обеих консолях, в нём 1 278 знаков без кириллицы. Наличие растровых символов для подписей проверяет `tests/fonts.test.ts`.

В этом наборе нет звуков, образов игр и ресурсов других консолей.

## Famicom Mini

В [famicom](famicom/) находятся файлы, считанные по USB с консоли, и PNG для браузера. Скопированы каталог [clover-ui](famicom/usr/share/clover-ui/), описания 30 игр и 31 пара изображений, включая тестовую пару. В [sounds/hvc](famicom/usr/share/clover-ui/resources/sounds/hvc/) хранятся 2 музыкальных файла и 10 эффектов WAV. Отдельно сохранены оригинальные `title.fnt` и `copyright.fnt` из `var/squashfs/usr/share/games/nes/kachikachi/` и используемый на подключённой Famicom шрифт Hakchi из `usr/share/fonts/title.fnt`.

В [legal](famicom/usr/share/legal/) сохранены `licenses.txt` и `licenses.lua`. Для вкладки Open Source Software веб-клиент загружает текстовый файл в фоне и рисует видимые строки шрифтом `copyright.fnt`. Сценарии консоли в браузере не выполняются.

## Заставки меню

Семь сценариев заставки и четыре пары PNG/JSON из `resources/sprites` совпадают на обеих консолях. Общий атлас персонажей — `characters_sbm.png`. Четыре стандартных рисунка обеих моделей находятся в `wallpaper-hvc.png`, маски смены цвета — в `wallpaper-transit.png`.

Из `var/squashfs/usr/share/games/nes/kachikachi/<код>/pixelart/` берём 47 PNG для NES и 44 для Famicom. Имена файлов задают варианты направления движения. Команда `yarn prepare:menu` собирает для каждой модели один локальный `wallpaper.json` с атласом, палитрой и рядами пикселей. В публичную сборку Pages он не входит.

## Экран выключения

Экран `SHUTTING DOWN...` взят из [clover-mcp/splash](famicom/usr/share/clover-mcp/splash/). Файл `shutdown.lzo` совпадает с копией в SquashFS и контрольной суммой в `clover-ui/.br_filelist_before`. Это поток LZO1X без заголовка lzop. После распаковки через `lzo1x_decompress_safe` получается непрозрачный чёрно-белый кадр 1280 × 720, 4 байта на пиксель. Копия `shutdown.png` содержит те же пиксели без изменения размера. Обе модели пока используют этот кадр Famicom.

## Кадры прототипа

В [playroom-crt](playroom-crt/) сохранён 21 кадр BGRX из старого CRT-меню. Шесть файлов в корне имеют размер 352 × 240, остальные 15 в `480i/` и `480i.previous/` — 720 × 480. Это отдельные материалы для сравнения с прототипом.

## Проверка

[SHA256SUMS](SHA256SUMS) содержит контрольные суммы оригиналов. Пути указаны относительно этой папки. Для проверки в среде с GNU coreutils выполните `sha256sum -c SHA256SUMS` из `assets/`.

Файлы консолей, кадры и контрольные суммы исключены из Git через корневой `.gitignore`.
