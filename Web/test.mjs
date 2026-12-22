import assert from 'node:assert/strict';
import test from 'node:test';
import createSameBoy from '../build/web/sameboy.mjs';

// Record cold boots and the A button in SRAM.
function cartridge(color = 0, mapper = 3) {
    const bytes = new Uint8Array(32768);
    bytes.set([0xc3, 0x50, 0x01], 0x100);
    bytes[0x143] = color;
    bytes[0x147] = mapper;
    bytes[0x149] = 2;
    for (let i = 0x134; i < 0x14d; i++) bytes[0x14d] -= bytes[i] + 1;
    bytes.set([
        0xf3, 0x3e, 10, 0xea, 0, 0, 0x21, 0, 0xa0, 0x34,
        0x3e, 0x10, 0xe0, 0, 0xf0, 0, 0xe6, 1, 0x20, 0xfa,
        0x23, 0x36, 0x42, 0x18, 0xfe,
    ], 0x150);
    return bytes;
}

test('emulates frames, input, rewind, battery and snapshot recovery', async () => {
    const core = await createSameBoy();
    const paths = core.filePaths();
    const rom = paths.gamePath + '/game.gb';
    core.FS.writeFile(rom, cartridge());
    core.setSameBoySettings({ model: 'DMG', palette: 'MGB' });
    assert.ok(core.loadGame(rom));
    let samples = 0;
    for (let i = 0; i < 220; i++) samples += core.runFrame().audio.length;
    assert.ok(samples > 280000);
    assert.equal(core.getSave()[0], 0);
    assert.ok(core.forceAutoSaveState());
    const snapshot = core.getAutoSaveState().data;
    assert.equal(String.fromCharCode(...snapshot.slice(0, 4)), 'EMAS');
    assert.equal(String.fromCharCode(...snapshot.slice(-4)), 'BESS');
    core.setCoreSettings({ rewindEnable: true });
    for (let i = 0; i < 8; i++) core.runFrame();
    core.buttonPress('a');
    core.runFrame();
    core.buttonUnpress('a');
    assert.equal(core.getSave()[1], 0x42);
    const native = core.getSave();
    core.toggleRewind(true);
    for (let i = 0; i < 3; i++) core.runFrame();
    core.toggleRewind(false);
    assert.equal(core.getSave()[1], 0xff);
    core.quitGame();

    const next = await createSameBoy();
    next.FS.writeFile(rom, cartridge());
    const save = paths.savePath + '/game.sav';
    next.FS.writeFile(save, native);
    next.setSameBoySettings({ model: 'CGB-E' });
    assert.ok(next.loadGame(rom, save));
    for (let i = 0; i < 240; i++) next.runFrame();
    assert.deepEqual([...next.getSave().slice(0, 2)], [1, 0x42]);
    next.FS.writeFile(paths.autosave + '/game_auto.ss', snapshot);
    assert.ok(next.loadAutoSaveState());
    assert.equal(next.model, 'DMG');
    assert.deepEqual([...next.getSave().slice(0, 2)], [0, 0xff]);
    next.FS.writeFile(paths.saveStatePath + '/game.ss2', new Uint8Array(32));
    assert.equal(next.loadState(2), false);
    next.quitGame();
});

test('uses the host logo only during boot and keeps the chime and game input', async () => {
    const core = await createSameBoy();
    const path = '/games/logo.gb';
    const logo = new Uint8Array(128 * 24);
    for (let y = 0; y < 24; y++) logo.fill(255, y * 128, y * 128 + 4);
    core.setBootLogo(logo);
    for (const [model, frame, y] of [
        ['DMG', 45, 72], ['CGB-E', 93, 60], ['AGB', 93, 60], ['SGB2', 104, 72],
    ]) {
        const rom = cartridge(model === 'CGB-E' || model === 'AGB' ? 0xc0 : 0);
        core.FS.writeFile(path, rom);
        core.setSameBoySettings({ model, border: true });
        assert.ok(core.loadGame(path));
        let sound = false;
        for (let i = 1; i <= 220; i++) {
            const { pixels, audio } = core.runFrame();
            if (audio.some(sample => Math.abs(sample) > 1000)) sound = true;
            if (i !== frame && i !== 220) continue;
            const offset = core.width === 256 ? 40 * 256 + 48 : 0;
            const pixel = x => (offset + y * core.width + x) * 4;
            const left = pixels.slice(pixel(17), pixel(17) + 3);
            const right = pixels.slice(pixel(22), pixel(22) + 3);
            if (i === frame) assert.notDeepEqual(left, right, model);
            else assert.deepEqual(left, right, model);
        }
        assert.ok(sound, model);
        assert.deepEqual(core.FS.readFile(path), rom);
        core.buttonPress('a');
        core.runFrame();
        core.buttonUnpress('a');
        assert.deepEqual([...core.getSave().slice(0, 2)], [0, 0x42], model);
        core.quitGame();
    }
});

test('selects the hardware and border before rendering', async () => {
    const core = await createSameBoy();
    const rom = '/games/game.gb';
    for (const [mode, color, expected, width] of [
        ['Auto', 0, 'DMG', 160],
        ['Auto', 0x80, 'CGB-E', 160],
        ['SGB2', 0, 'SGB2', 256],
        ['SGB PAL', 0, 'SGB PAL', 256],
        ['DMG', 0xc0, 'CGB-E', 160],
        ['AGB', 0xc0, 'AGB', 160],
    ]) {
        core.FS.writeFile(rom, cartridge(color));
        core.setSameBoySettings({ model: mode, border: true });
        assert.ok(core.loadGame(rom));
        assert.equal(core.model, expected);
        assert.equal(core.runFrame().pixels.length, width * (width === 160 ? 144 : 224) * 4);
        core.quitGame();
    }
    core.FS.writeFile(rom, new Uint8Array(60));
    assert.equal(core.loadGame(rom), false);
});

test('reports rumble availability when the mode changes during play', async () => {
    const core = await createSameBoy();
    const path = '/games/test.gb';
    core.FS.writeFile(path, cartridge());
    assert.ok(core.loadGame(path));
    assert.equal(core.gbaPeripherals.rumble, false);
    core.setSameBoySettings({ rumble: 'Always' });
    assert.equal(core.gbaPeripherals.rumble, true);
    core.setSameBoySettings({ rumble: 'Cartridge' });
    assert.equal(core.gbaPeripherals.rumble, false);
    core.quitGame();
});

test('disables and restores a running cartridge motor without a reset', async () => {
    const core = await createSameBoy();
    const rom = cartridge(0, 0x1e);
    // Turn on the MBC5 motor and loop.
    rom.set([0x3e, 8, 0xea, 0, 0x40, 0x18, 0xfe], 0x150);
    core.FS.writeFile('/games/motor.gb', rom);
    let strength;
    core.onRumble = value => strength = value;
    assert.ok(core.loadGame('/games/motor.gb'));
    for (let i = 0; i < 220; i++) core.runFrame();
    assert.equal(strength, 1);
    core.setSameBoySettings({ rumble: 'Off' });
    core.runFrame();
    assert.equal(strength, 0);
    assert.equal(core.gbaPeripherals.rumble, false);
    core.setSameBoySettings({ rumble: 'Cartridge' });
    core.runFrame();
    assert.equal(strength, 1);
    assert.equal(core.gbaPeripherals.rumble, true);
    core.quitGame();
});

test('runs a cartridge tone at normal speed and during fast-forward', async () => {
    const core = await createSameBoy();
    const rom = cartridge();
    const program = [];
    // Pulse 1 at 131072 / (2048 - 1792) = 512 Hz.
    for (const [reg, value] of [[0x26, 0x80], [0x24, 0x77], [0x25, 0x11],
                               [0x10, 0], [0x11, 0x80], [0x12, 0xf0], [0x13, 0], [0x14, 0x87]]) {
        program.push(0x3e, value, 0xe0, reg);
    }
    rom.set([...program, 0x18, 0xfe], 0x150);
    core.FS.writeFile('/games/game.gb', rom);
    core.setCoreSettings({ audioSampleRate: 32000, fastForwardPreservePitch: true });
    assert.ok(core.loadGame('/games/game.gb'));
    for (let i = 0; i < 200; i++) core.runFrame();
    for (const speed of [1, 3, 1]) {
        core.setFastForwardMultiplier(speed);
        let crossings = 0, samples = 0, previous = 0;
        for (let i = 0; i < 60 * speed; i++) {
            const { audio } = core.runFrame();
            for (let j = 0; j < audio.length; j += 2) {
                if (audio[j] > 0 && previous <= 0) crossings++;
                previous = audio[j];
                samples++;
            }
        }
        assert.ok(Math.abs(samples - 32000) < 1600, samples);
        const hz = crossings * 32000 / samples;
        const expected = process.env.SONIC_DIR ? 512 : 512 * speed;
        assert.ok(Math.abs(hz - expected) < 20, hz);
    }
    core.quitGame();
});

test('rejects invalid settings and wrong battery sizes before playing', async () => {
    const core = await createSameBoy();
    assert.throws(() => core.setBootLogo(new Uint8Array(128)), RangeError);
    assert.throws(() => core.setSameBoySettings({ model: 'invalid' }), RangeError);
    assert.throws(() => core.setSameBoySettings({ interference: 2 }), RangeError);
    assert.throws(() => core.setFastForwardMultiplier(0), RangeError);
    core.FS.writeFile('/games/game.gb', cartridge());
    core.FS.writeFile('/saves/game.sav', new Uint8Array(256));
    assert.equal(core.loadGame('/games/game.gb', '/saves/game.sav'), false);
    assert.throws(() => core.runFrame(), /No cartridge/);
    assert.ok(core.loadGame('/games/game.gb'));
    core.quitGame();
});
