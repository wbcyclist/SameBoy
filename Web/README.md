# SameBoy for WebAssembly

Run the build from the repository root. Use Emscripten 4.0.20, RGBDS 1.0.4,
the host tools for the BootROMs target, and Node.js for the tests.

    make -f Web/Makefile test

The optional Sonic library preserves pitch during fast-forward. Set SONIC_DIR
to a directory with sonic.c, sonic.h and LICENSE. The player build uses the
copy in the mGBA checkout.

    make -f Web/Makefile test SONIC_DIR=../mgba/src/third-party/sonic

Serve the three runtime files from build/web together. Use a JavaScript MIME
type for both .mjs files and application/wasm for the binary. Keep the license
files with the distribution. The module embeds the project's replacement boot
ROMs. It includes no game images.

To replace the boot artwork, call `core.setBootLogo(mask)` before loading the
cartridge. Supply a row-major 128 × 24 alpha mask with one byte per pixel.
The web adapter uses the boot animation's timing and colors. It changes only
the output pixels and leaves the cartridge, video memory and audio intact.

## Player contract

Each instance owns a console and an in-memory file system. The host provides
the ROM bytes, persistent storage, the clock for frame presentation, audio
output and input events.

    import createSameBoy from './sameboy.mjs';

    const core = await createSameBoy({ settings: { model: 'Auto' } });
    const path = core.filePaths().gamePath + '/game.gb';
    core.FS.writeFile(path, bytes);
    if (!core.loadGame(path)) throw new Error('Cannot open cartridge');
    const { pixels, audio } = core.runFrame();

Call runFrame at core.fps. The returned RGBA pixels (core.width × core.height)
and interleaved signed 16-bit stereo samples are views into WASM memory.
Consume or copy them before the next frame or any operation that grows memory.
The default output rate is 44100 Hz. Set audioSampleRate, fastForwardPreservePitch
and rewindEnable through setCoreSettings. The host schedules frames according to
getFastForwardMultiplier, where negative values are slow-motion divisors.
Use buttonPress and buttonUnpress for the eight console keys. The host handles
pause, resume, audio resets, rumble and video presentation through callbacks.
Call quitGame when the instance is no longer in use.

- Supply a battery file path as the second loadGame argument. getSave flushes
  battery RAM and returns a copy or null. Persist those bytes outside the module.
- forceAutoSaveState writes the automatic snapshot. getAutoSaveState returns
  its data. Restore from /autosave/game_auto.ss with loadAutoSaveState or
  /states/game.ssN with loadState(N). The file stem follows the cartridge.
  A snapshot restores the original hardware model and cartridge RAM.
- Exported choices and defaults describe setSameBoySettings. The model applies
  at the next load. All other settings take effect immediately. The next frame
  shows changes to the display. Auto chooses CGB-E for color-capable ROMs
  and DMG otherwise. Color-only ROMs require color hardware. SGB models can
  render a 256 × 224 border. The high-level SGB implementation does not
  emulate SNES sound commands.
- Options include the monochrome palette, color correction, light temperature
  (-1 to 1), high-pass filter, interference (0 to 1), clock mode, rumble mode
  and button bounce. A host can add its own renderer with WEB_EXTRAS and
  select a separate output directory with OUT.
