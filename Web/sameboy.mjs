import createModule from './sameboy-core.mjs';

// Keep this order in sync with the model and palette tables in core.c.
const models = ['DMG', 'MGB', 'SGB', 'SGB PAL', 'SGB2', 'CGB-0', 'CGB-A',
    'CGB-B', 'CGB-C', 'CGB-D', 'CGB-E', 'AGB', 'GBP'];
export const choices = {
    model: ['Auto', ...models],
    palette: ['DMG', 'MGB', 'GBL', 'Grey'],
    correction: ['Off', 'Curves', 'Balanced', 'Boost', 'Reduced', 'Low', 'Accurate'],
    highpass: ['Off', 'Accurate', 'DC'],
    rtc: ['Host', 'Accurate'],
    rumble: ['Off', 'Cartridge', 'Always'],
};
export const defaults = {
    model: 'Auto', palette: 'DMG', border: false, correction: 'Off', temperature: 0,
    highpass: 'Accurate', interference: 0, rtc: 'Host', rumble: 'Cartridge', bounce: false,
};

const keys = ['right', 'left', 'up', 'down', 'a', 'b', 'select', 'start'];
const paths = {
    gamePath: '/games', savePath: '/saves', saveStatePath: '/states',
    screenshotsPath: '/screenshots', autosave: '/autosave',
};

export default async function createSameBoy({ settings = {}, ...options } = {}) {
    const wasm = await createModule(options);
    const { FS, cwrap } = wasm;
    for (const path of Object.values(paths)) FS.mkdirTree(path);
    const open = cwrap('sb_open', 'boolean', ['string', 'number']);
    const loadBattery = cwrap('sb_load_battery', 'boolean', ['string']);
    const flush = cwrap('sb_flush', 'boolean', ['string']);
    const save = cwrap('sb_save', 'boolean', ['string']);
    const restore = cwrap('sb_restore', 'number', ['string']);
    let config = defaults;
    let model, name, battery, autosave;
    let mask = 0, framesSinceWrite = 0, sampleRate = 44100, speed = 1, volume = 1;
    let rewind = false, rewindSeconds = 0, dirty = false, callbacks = {};
    let preservePitch = false;
    let input = true;
    let loaded = false;

    function configure() {
        const index = key => choices[key].indexOf(config[key]);
        wasm._sb_configure(index('palette'), config.border, index('correction'),
            config.temperature, index('highpass'), config.interference,
            index('rtc'), index('rumble'), config.bounce);
    }

    function rate() {
        wasm._sb_rate(sampleRate, speed < 0 ? -1 / speed : speed, preservePitch);
    }

    function loadSnapshot(path) {
        if (!loaded || !FS.analyzePath(path).exists) return false;
        const index = restore(path);
        if (index < 0) return false;
        model = models[index];
        configure();
        rate();
        dirty = true;
        core.onAudioReset?.();
        return true;
    }

    function button(name, down) {
        const key = keys.indexOf(name.toLowerCase());
        if (key < 0) return;
        if (down) mask |= 1 << key;
        else mask &= ~(1 << key);
    }

    const core = {
        wasm, FS,
        filePaths: () => paths,
        get model() { return model; },
        get settings() { return { ...config }; },
        get fps() { return wasm._sb_fps(); },
        get width() { return wasm._sb_width(); },
        get height() { return wasm._sb_height(); },
        setBootLogo(mask) {
            if (mask.length !== 128 * 24) throw new RangeError('Expected a 128 by 24 alpha mask');
            wasm.HEAPU8.set(mask, wasm._sb_boot_logo());
        },
        setSameBoySettings(values) {
            const next = { ...config, ...values };
            for (const [key, options] of Object.entries(choices)) {
                if (!options.includes(next[key])) throw new RangeError('Invalid ' + key);
            }
            if (!(next.temperature >= -1 && next.temperature <= 1 &&
                  next.interference >= 0 && next.interference <= 1)) {
                throw new RangeError('Invalid temperature or interference');
            }
            const changed = Object.keys(values).some(key => key !== 'model' && next[key] !== config[key]);
            config = next;
            if (loaded && changed) configure();
        },
        loadGame(path, savePath) {
            if (loaded) core.quitGame();
            const rom = FS.readFile(path);
            if (rom.length < 0x150 || rom.length > 0x800000) return false;
            const color = rom[0x143];
            model = config.model === 'Auto' ? (color & 0x80 ? 'CGB-E' : 'DMG') : config.model;
            if (color === 0xc0 && models.indexOf(model) < models.indexOf('CGB-0')) model = 'CGB-E';
            if (!open(path, models.indexOf(model))) return false;
            name = path.split('/').pop().replace(/\.[^.]+$/, '');
            battery = paths.savePath + '/' + name + '.sav';
            autosave = paths.autosave + '/' + name + '_auto.ss';
            if (savePath) {
                const size = FS.stat(savePath).size;
                const expected = wasm._sb_battery_size();
                // VBA clocks use a 32-bit or 64-bit timestamp, or may be absent.
                const rtc = [0x0f, 0x10].includes(rom[0x147]);
                if (!expected || (size !== expected && !(rtc && [4, 48].includes(expected - size)))
                    || !loadBattery(savePath)) {
                    wasm._sb_close();
                    return false;
                }
            }
            const cartridgeRumble = [0x1c, 0x1d, 0x1e, 0x22].includes(rom[0x147]);
            core.gbaPeripherals = {
                solar: false, gyro: false, tilt: !!wasm._sb_tilt(),
                get rumble() {
                    return config.rumble === 'Always' || (config.rumble === 'Cartridge' && cartridgeRumble);
                },
            };
            configure();
            rate();
            wasm._sb_rewind(rewindSeconds);
            loaded = true;
            dirty = true;
            framesSinceWrite = 0;
            core.resumeGame();
            return true;
        },
        // Views are valid until the next frame or an allocation that grows memory.
        runFrame() {
            if (!loaded) throw new Error('No cartridge loaded');
            const count = wasm._sb_frame(mask, rewind);
            const pixels = wasm._sb_pixels();
            const samples = wasm._sb_samples() >> 1;
            core.onRumble?.(wasm._sb_rumble());
            if (rewind) dirty = true;
            else if (wasm._sb_dirty() && ++framesSinceWrite >= 30) {
                if (core.flushGBASave()) callbacks.saveDataUpdatedCallback?.();
            }
            return {
                pixels: wasm.HEAPU8.subarray(pixels, pixels + core.width * core.height * 4),
                audio: wasm.HEAP16.subarray(samples, samples + (rewind ? 0 : count * 2)),
            };
        },
        flushGBASave() {
            if (!loaded || !wasm._sb_battery_size() || (!dirty && !wasm._sb_dirty())) return true;
            if (!flush(battery)) return false;
            dirty = false;
            framesSinceWrite = 0;
            return true;
        },
        getSave() {
            return loaded && wasm._sb_battery_size() && core.flushGBASave() ? FS.readFile(battery) : null;
        },
        forceAutoSaveState: () => loaded && save(autosave),
        getAutoSaveState: () => loaded && FS.analyzePath(autosave).exists ? { data: FS.readFile(autosave) } : null,
        loadAutoSaveState: () => loadSnapshot(autosave),
        loadState: slot => loadSnapshot(paths.saveStatePath + '/' + name + '.ss' + slot),
        addCoreCallbacks(next) { callbacks = next; },
        buttonPress: key => button(key, true),
        buttonUnpress: key => button(key, false),
        toggleInput(enabled) { input = enabled; },
        get inputEnabled() { return input; },
        setMotion: (x, y) => wasm._sb_motion(x, y),
        setCoreSettings(values) {
            if (values.audioSampleRate || values.fastForwardPreservePitch !== undefined) {
                sampleRate = values.audioSampleRate ?? sampleRate;
                preservePitch = values.fastForwardPreservePitch ?? preservePitch;
                if (loaded) rate();
            }
            if (values.rewindEnable !== undefined) {
                rewindSeconds = values.rewindEnable ? 60 : 0;
                if (loaded) wasm._sb_rewind(rewindSeconds);
            }
            core.onSettings?.(values);
        },
        setFastForwardMultiplier(value) {
            if (!Number.isFinite(value) || Math.abs(value) < 1) throw new RangeError('Invalid speed');
            speed = value;
            if (loaded) rate();
            core.onAudioReset?.();
        },
        getFastForwardMultiplier: () => speed,
        toggleRewind(enabled) { rewind = enabled; core.onAudioReset?.(); },
        setVolume(value) { volume = value; core.onVolume?.(value); },
        getVolume: () => volume,
        pauseGame() { core.onPause?.(); },
        resumeGame() { core.onResume?.(); },
        quitGame() {
            core.pauseGame();
            wasm._sb_close();
            loaded = false;
            mask = 0;
            rewind = false;
            core.onQuit?.();
        },
    };
    core.setSameBoySettings(settings);
    return core;
}
