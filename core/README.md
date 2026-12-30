# Отдельная сборка NES для Classic Mini

[Подготовка проекта](prepare.py) копирует рабочие исходники локального форка NES_MiSTer, применяет [изменения для Mini](classic-mini.patch), добавляет [буфер кадра](mini_frame.sv) и генерирует таблицу из палитры MiSTer. Исходный репозиторий остаётся без изменений. Для этой сборки использовалась локальная версия на основе `1bd94ab` **с местными изменениями RF и британского PAL AV**. Для применения патча нужны оба набора изменений.

## Сборка

Нужны Git, Python, Quartus Prime Lite 17.1 для Cyclone V и копия файла `/media/fat/games/NES/Palettes/NES Classic.pal` с MiSTer. Поместите палитру в `.import/mini.pal`. Скрипт проверяет SHA-256 исходных 192 байтов. Выходной каталог должен отсутствовать до запуска. Для повторной сборки выберите новое значение `--out`.

Для установленной Mini от 30 декабря 2026 г. нужны разные названия опций в NES.sv. NTSC использует `Composite Filter`, PAL использует `PAL Video Filter`. При одинаковых названиях Main пропускает выбор AV даже при корректном MGL.

После штатного синтеза для размещения использовались seed 14, четыре потока, упаковка регистров AUTO и дополнительный запас setup для HDMI 0,950 нс. Перед проверкой четырёх углов TimeQuest исходный NES.sdc восстанавливается. Физически занято 38 449 ALM из 41 910, по оценке Quartus требуется 35 184 ALM. Занято 219 M10K и 103 из 112 DSP. Минимальный запас setup +0,091 нс, hold +0,029 нс. Исходные ограничения не полностью покрывают 26 входов и 91 выход. Проверяйте свежий отчёт после каждой сборки.

```powershell
python -B core/prepare.py E:/NES_MiSTer .import/mini.pal --out .import/mini-core
if ($LASTEXITCODE) { throw 'Ошибка подготовки' }
Push-Location .import/mini-core
try {
    quartus_sh -t sys/build_id.tcl quartus_sh NES NES
    if ($LASTEXITCODE) { throw 'Ошибка генерации build_id.v' }
    quartus_map --read_settings_files=on --write_settings_files=off NES -c NES
    if ($LASTEXITCODE) { throw 'Ошибка синтеза' }
    $qsf = (Get-Content NES.qsf -Raw).Replace('SEED 1','SEED 14').Replace('NUM_PARALLEL_PROCESSORS ALL','NUM_PARALLEL_PROCESSORS 4')
    $qsf = $qsf.Replace('QII_AUTO_PACKED_REGISTERS "SPARSE AUTO"','QII_AUTO_PACKED_REGISTERS AUTO')
    $qsf = $qsf.Replace('set_global_assignment -name FITTER_AGGRESSIVE_ROUTABILITY_OPTIMIZATION ALWAYS','')
    Set-Content NES.qsf -Value $qsf -Encoding ascii -NoNewline
    Copy-Item NES.sdc original.sdc
    try {
        Add-Content NES.sdc -Encoding ascii -Value @'

set pal_hdmi [get_clocks {pll_hdmi|pll_hdmi_inst|altera_pll_i|*[0].*|divclk}]
set_clock_uncertainty -from $pal_hdmi -to $pal_hdmi -add -setup 0.950
'@
        quartus_fit --read_settings_files=on --write_settings_files=off NES -c NES
        if ($LASTEXITCODE) { throw 'Ошибка размещения' }
    } finally { Copy-Item original.sdc NES.sdc }
    quartus_sta --multicorner=on NES -c NES
    if ($LASTEXITCODE) { throw 'Ошибка TimeQuest' }
    Get-Content output_files/NES.fit.summary
    $sta = Get-Content output_files/NES.sta.summary -Raw -ErrorAction Stop
    if ($sta -match 'Slack\s*:\s*-') { throw 'Отрицательный запас в NES.sta.summary' }
    foreach ($corner in 'Slow 1100mV 100C','Slow 1100mV -40C','Fast 1100mV 100C','Fast 1100mV -40C') {
        if ($sta -notmatch "$corner Model Setup" -or $sta -notmatch "$corner Model Hold") {
            throw "В отчёте нет результатов для $corner"
        }
    }
    quartus_asm --read_settings_files=off --write_settings_files=off NES -c NES
    if ($LASTEXITCODE) { throw 'Ошибка сборки RBF' }
    Get-FileHash output_files/NES.rbf
} finally { Pop-Location }
```

Для симуляции нужны Icarus Verilog и vvp в PATH. Запускайте команды из корня Classic Mini.

```powershell
iverilog -g2012 -s mini_frame_tb -o .import/mini-frame.vvp core/mini_frame.sv core/mini_frame_tb.sv
vvp .import/mini-frame.vvp
$rtl = '.import/mini-core/rtl'
iverilog -g2012 -s mini_pal_tb -o .import/mini-pal.vvp core/mini_pal_tb.sv "$rtl/mini_frame.sv" "$rtl/pal_av.sv" "$rtl/pal_encoder.sv" "$rtl/pal_decoder.sv" "$rtl/dendy_board.sv" "$rtl/composite_crop.sv"
vvp .import/mini-pal.vvp
vvp .import/mini-pal.vvp +junior
iverilog -g2012 -s mini_osd_tb -o .import/mini-osd.vvp .import/mini-core/sys/osd.v core/mini_osd_tb.sv
vvp .import/mini-osd.vvp
iverilog -g2012 -s mini_video_tb -o .import/mini-video.vvp .import/mini-core/rtl/mini_video.sv core/mini_video_tb.sv
vvp .import/mini-video.vvp
pwsh -File .import/mini-core/tests/namco163/run.ps1
pwsh -File .import/mini-core/tests/composite/run.ps1
```

Проверьте успешное завершение компиляции, критические предупреждения, запас времени по всем углам и дату RBF. Установка описана в [руководстве для MiSTer](../mister/README.md). Путь к отдельному файлу на карте — `/media/fat/linux/classic-mini/core/NES.rbf`. При обновлении сохраните предыдущую сборку вне этого каталога и сверьте хеш файла после копирования. Обычная версия в `_Console` и бинарник MiSTer остаются на месте.

## Композитный PAL

Для PAL AV используйте рабочую версию форка с `rtl/pal_av.sv`, `rtl/pal_encoder.sv` и `rtl/pal_decoder.sv`. При выборе AV загрузчик Mini по умолчанию передаёт Budget TV для обоих регионов NES. При выборе RGB он передаёт Off. Ручной запуск MiSTer без сохранённых настроек остаётся в RGB. В обычном ядре можно выбрать Premium TV с задержкой цветности на одну строку. Модель PAL основана на британской NES с Mitsumi. Величины выходных L1 и шунта оценочные.

В режиме паузы PAL берёт из памяти кадра те же коды цвета и emphasis, что при включённой игре. Развёртка продолжает работать, включая чередование фаз. Для двух кодеров Y/C и PAL в сборке Mini экономятся три DSP-блока. Quartus реализует в логике адрес строки буфера и два умножения на фиксированный коэффициент в прежнем тракте NTSC. Коэффициент и округление сохранены.

## Dendy Junior

[Исследование цвета и звука MG-02](dendy-junior-av.md) объединяет сведения об IQ-180 и 1818P, ссылки на кадры с реальных приставок и расчёты для уровня 1-1 в Super Mario Bros. Их можно повторить по исходникам форка без сборки FPGA.

Для нового региона Famicom используйте форк с `rtl/dendy_board.sv` и входом `junior` в `pal_av.sv`. В режиме `System Type = Dendy` ядро обрабатывает композитный AV модели MG-02 и декодирует цветность с задержкой на одну строку. В MGL отсутствуют команды изменения битов видеодекодера 82 и 81. Для аналогового выхода принято начальное положение **+7** по аналогии с PAL AV. Сверка геометрии и уровней сигнала с физической приставкой ещё нужна.

В симуляции `+junior` при нулевой активности шины сравниваются отсчёты исходного и повторённого кадра. Буфер паузы хранит цвет и emphasis. Динамические наводки от обращений к памяти в буфер не записываются.

## Пропорции HDMI

Ядро Classic Mini передаёт скейлеру HDMI пропорции 4:3 для RGB, AV и RF. При **Scale → Normal** MiSTer вписывает кадр в экран с сохранением пропорций. Например, на экране 1920 × 1080 без дополнительных полей получается 1440 × 1080. В пиксельном режиме сохраняются все 256 × 240 исходных пикселей. Настройка **Analog H-Position** на HDMI не влияет.

## Положение на аналоговом телевизоре

Загрузчик Classic Mini задаёт **+8** для RGB на обеих моделях и **+6** для Famicom RF и NES AV в регионе США. В симуляции от начала строчного синхроимпульса до первого видимого пикселя проходит 576 тактов CLK_VIDEO в RGB и 544 в Famicom RF и американском NES AV. Разница в 32 такта соответствует четырём пикселям NES влево. В европейском каталоге NES AV для PAL действует **+7** (580 тактов), для Final Fantasy и Tecmo Bowl в NTSC — **+10** (576 тактов).

При самостоятельном запуске ядра исходный сдвиг равен нулю. В **Audio & Video → Analog H-Position** можно выбрать от −32 до +32 с шагом в один пиксель NES. Плюс сдвигает картинку вправо, минус влево. Для отдельного запуска можно передать в MGL, например, `<option name="Analog H-Position" value="+6"/>`.

[mini_video.sv](mini_video.sv) обрабатывает прямой аналоговый выход (`vga_scaler=0`) перед преобразованием в RGB/YPbPr или Y/C и CVBS. Ветка HDMI, включая Direct Video со своим кодером Y/C, и VGA через скейлер обходят сдвиг. При регулировке на месте остаются синхроимпульсы. На больших смещениях край картинки обрезается, чтобы защитить интервал синхронизации и цветовой вспышки.

Поле `status[106:100]` хранит номер варианта в меню. Номер 0 задаёт центр, 1–32 соответствуют +1…+32, 33–64 соответствуют −32…−1. Остальные значения дают центр.

Новый вариант применяется с начала вертикальной синхронизации. Задержка синхросигналов постоянна и равна 264 тактам CLK_VIDEO. Для данных используется кольцевой буфер на 1024 отсчёта. На один пиксель приходится 8 тактов, при удвоении строк — 4.

## Чёрный экран

Удержание `core:MiniBlack` (бит 25 первого или второго порта) заменяет изображение игры чёрным на обоих выходах со следующего импульса VS. После отпускания возвращается актуальный кадр. Системное меню остаётся доступным, синхронизация, звук и состояние паузы сохраняются. Чтобы игра продолжалась под чёрным экраном, достаточно удерживать только `MiniBlack`. Обе команды можно использовать одновременно для скрытия остановленной игры.

В Python для этого есть `await pause.set_black(True)` и `await pause.set_black(False)`. При возврате в меню Classic Mini служба удерживает `MiniPause`, получает снимок для планшета и затем включает `MiniBlack`. При продолжении в том же сеансе она возвращает изображение и снимает паузу. При запуске ядра обе кнопки отпущены.

## Как работает пауза

* Команда Zaparoo `core:MiniPause` удерживает бит 24 джойстика. Существующие кнопки сохранили свои номера. Запрос от любого из первых двух портов доходит до штатного автомата паузы NES.
* Когда ядро доходит до безопасной точки в вертикальном гашении, оно приостанавливает логику игры. Отдельные счётчики продолжают развёртку. В памяти FPGA содержатся 341 × 240 значений по 9 бит. Младшие шесть бит хранят цвет, старшие три — биты усиления цвета. В RGB повтор идёт через палитру, в аналоговых режимах — через видеотракт форка. Структура состояния игры не меняется.
* В паузе звук отключён. В режиме RF шум приёмника может меняться от кадра к кадру. В меню Classic Mini оба видеовыхода показывают чёрный экран без переключения на ядро MENU. Команды INFO и MSG скрыты в этой сборке. За обычное системное меню отвечает Kiosk.
* В режиме RGB видны все 240 строк. Для игр PAL служба загружает [палитру по замерам Budget TV](../mister/nes_pal.py) через штатный режим `Custom`. Для NTSC остаётся встроенная палитра NES Classic. При аналоговом выводе используются `RF` для Famicom и `Budget TV` для композитного AV на NES. Опции запуска задаёт [launcher.py](../mister/launcher.py).
* Временная точка существует, пока ядро удерживает состояние. Скриншот служит для предпросмотра на планшете. Запись самого состояния выполняется после подтверждения выбранной позиции. Для проверки Reset без физической кнопки в каталоге службы на MiSTer есть `python3 -B tablet.py --reset`.

## Проверка на устройстве

Запустите игру из Classic Mini. Сравните идентификатор процесса из `/tmp/zaparoo_main`, путь RBF, активную игру и снимки скейлера до и после Reset. Во время паузы `/tmp/CORENAME` должен оставаться `NES`. Сверьте кадр после продолжения и загрузки ранее записанной точки. Убедитесь, что сохранились исходные файлы слотов MiSTer, `NES.CFG`, `NES.f3` и `MiSTer.ini`. Снимок скейлера не показывает геометрию аналогового телевизора или все аппаратные оверлеи.
