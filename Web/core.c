#include "Core/gb.h"
#include <emscripten.h>
#ifdef SB_WITH_SONIC
#include <sonic.h>
static sonicStream tempo;
#endif

// Each module instance owns a single console and its frame buffers.
static GB_gameboy_t gb;
static uint32_t pixels[256 * 224];
static GB_sample_t samples[8192];
static unsigned sample_count;
static double rumble;
static uint8_t boot_logo[24][128];
static bool has_boot_logo;

EMSCRIPTEN_KEEPALIVE uint8_t *sb_boot_logo(void)
{
    has_boot_logo = true;
    return boot_logo[0];
}

// Replace only the displayed pixels. Some games depend on the logo tiles in VRAM.
static void draw_boot_logo(void)
{
    if (gb.sgb ? gb.sgb->intro_animation >= GB_SGB_INTRO_ANIMATION_LENGTH : gb.boot_rom_finished) return;
    unsigned width = GB_get_screen_width(&gb);
    uint32_t *screen = pixels;
    uint32_t ink[128], paper;
    int top;
    if (gb.sgb) {
        int frame = gb.sgb->intro_animation;
        if (width == 256) screen += 40 * width + 48;
        // The SGB draws its own intro in the inner display, even after the CPU starts.
        paper = GB_convert_rgb15(&gb, 0, false);
        for (unsigned y = 0; y < 144; y++) {
            for (unsigned x = 0; x < 160; x++) screen[y * width + x] = paper;
        }
        int remaining = GB_SGB_INTRO_ANIMATION_LENGTH - frame;
        unsigned red = remaining < 32 ? remaining * 25 / 32 : 25;
        uint32_t color = GB_convert_rgb15(&gb, red, false);
        for (int x = 0; x < 128; x++) ink[x] = frame > 12 + x / 2 ? color : paper;
        top = 60;
    }
    else {
        if (!(gb.io_registers[GB_IO_LCDC] & GB_LCDC_ENABLE)) return;
        paper = gb.background_palettes_rgb[0];
        if (GB_is_cgb(&gb)) {
            // The color boot ROM sweeps a palette across the 16 columns at (2, 6).
            const uint8_t *attributes = gb.vram + 0x3800 + 6 * 32 + 2;
            for (unsigned x = 0; x < 128; x++) {
                ink[x] = gb.background_palettes_rgb[(attributes[x / 8] & 7) * 4 + 3];
            }
            top = 48;
        }
        else {
            // Follow the monochrome boot ROM's scroll and palette changes.
            top = 60 - (int8_t)gb.io_registers[GB_IO_SCY];
            uint32_t color = gb.background_palettes_rgb[(gb.io_registers[GB_IO_BGP] >> 2) & 3];
            for (unsigned x = 0; x < 128; x++) ink[x] = color;
        }
    }
    for (int y = 0; y < 24; y++) {
        if (top + y < 0 || top + y >= 144) continue;
        for (unsigned x = 0; x < 128; x++) {
            screen[(top + y) * width + 16 + x] = boot_logo[y][x] >= 128 ? ink[x] : paper;
        }
    }
}

static uint32_t rgb(GB_gameboy_t *gb, uint8_t r, uint8_t g, uint8_t b)
{
    return r | g << 8 | b << 16 | 0xff000000u;
}

static void audio(GB_gameboy_t *gb, GB_sample_t *sample)
{
    if (sample_count < sizeof(samples) / sizeof(samples[0])) {
        samples[sample_count++] = *sample;
    }
}

static void vibrate(GB_gameboy_t *gb, double level)
{
    rumble = level;
}

static void boot(GB_gameboy_t *gb, GB_boot_rom_t type)
{
    static const char *paths[] = {
        [GB_BOOT_ROM_DMG] = "/boot/dmg_boot.bin",
        [GB_BOOT_ROM_MGB] = "/boot/mgb_boot.bin",
        [GB_BOOT_ROM_SGB] = "/boot/sgb_boot.bin",
        [GB_BOOT_ROM_SGB2] = "/boot/sgb2_boot.bin",
        [GB_BOOT_ROM_CGB_0] = "/boot/cgb0_boot.bin",
        [GB_BOOT_ROM_CGB] = "/boot/cgb_boot.bin",
        [GB_BOOT_ROM_CGB_E] = "/boot/cgb_boot.bin",
        [GB_BOOT_ROM_AGB] = "/boot/agb_boot.bin",
    };
    GB_load_boot_rom(gb, paths[type]);
}

static const GB_model_t models[] = {
    GB_MODEL_DMG_B, GB_MODEL_MGB, GB_MODEL_SGB_NTSC, GB_MODEL_SGB_PAL,
    GB_MODEL_SGB2, GB_MODEL_CGB_0, GB_MODEL_CGB_A, GB_MODEL_CGB_B,
    GB_MODEL_CGB_C, GB_MODEL_CGB_D, GB_MODEL_CGB_E, GB_MODEL_AGB, GB_MODEL_GBP,
};

EMSCRIPTEN_KEEPALIVE void sb_close(void)
{
#ifdef SB_WITH_SONIC
    if (tempo) sonicDestroyStream(tempo);
    tempo = NULL;
#endif
    if (GB_is_inited(&gb)) GB_free(&gb);
}

EMSCRIPTEN_KEEPALIVE bool sb_open(const char *path, unsigned model)
{
    sb_close();
    GB_init(&gb, models[model]);
    GB_set_boot_rom_load_callback(&gb, boot);
    GB_set_pixels_output(&gb, pixels);
    GB_set_rgb_encode_callback(&gb, rgb);
    GB_apu_set_sample_callback(&gb, audio);
    GB_set_rumble_callback(&gb, vibrate);
    GB_set_allow_illegal_inputs(&gb, true); // The frontend resolves opposite directions.
    if (GB_load_rom(&gb, path)) {
        sb_close();
        return false;
    }
    GB_reset(&gb);
    return true;
}

EMSCRIPTEN_KEEPALIVE void sb_configure(unsigned palette, bool border, GB_color_correction_mode_t correction,
                                       double temperature, GB_highpass_mode_t highpass, double interference,
                                       GB_rtc_mode_t rtc, GB_rumble_mode_t rumble_mode, bool bounce)
{
    static const GB_palette_t *palettes[] = {
        &GB_PALETTE_DMG, &GB_PALETTE_MGB, &GB_PALETTE_GBL, &GB_PALETTE_GREY,
    };
    GB_set_palette(&gb, palettes[palette]);
    GB_set_border_mode(&gb, border ? GB_BORDER_SGB : GB_BORDER_NEVER);
    GB_set_color_correction_mode(&gb, correction);
    GB_set_light_temperature(&gb, temperature);
    GB_set_highpass_filter_mode(&gb, highpass);
    GB_set_interference_volume(&gb, interference);
    GB_set_rtc_mode(&gb, rtc);
    GB_set_rumble_mode(&gb, rumble_mode);
    GB_set_emulate_joypad_bouncing(&gb, bounce);
}

EMSCRIPTEN_KEEPALIVE int sb_restore(const char *path)
{
    GB_model_t model;
    if (GB_get_state_model(path, &model)) return -1;
    for (unsigned i = 0; i < sizeof(models) / sizeof(models[0]); i++) {
        if (models[i] != model) continue;
        if (GB_get_model(&gb) != model) GB_switch_model_and_reset(&gb, model);
        if (GB_load_state(&gb, path)) return -1;
        GB_rewind_reset(&gb);
        return i;
    }
    return -1;
}

EMSCRIPTEN_KEEPALIVE bool sb_save(const char *path) { return !GB_save_state(&gb, path); }
EMSCRIPTEN_KEEPALIVE unsigned sb_battery_size(void) { return GB_save_battery_size(&gb); }
EMSCRIPTEN_KEEPALIVE bool sb_load_battery(const char *path) { return !GB_load_battery(&gb, path); }
EMSCRIPTEN_KEEPALIVE bool sb_flush(const char *path)
{
    if (GB_save_battery(&gb, path)) return false;
    GB_clear_battery_dirty(&gb);
    return true;
}

EMSCRIPTEN_KEEPALIVE bool sb_dirty(void) { return GB_get_battery_dirty(&gb); }
EMSCRIPTEN_KEEPALIVE void sb_rate(unsigned rate, double speed, bool preserve_pitch)
{
#ifdef SB_WITH_SONIC
    if (tempo) sonicDestroyStream(tempo);
    tempo = NULL;
    if (preserve_pitch && speed > 1 && speed <= SONIC_MAX_SPEED) {
        tempo = sonicCreateStream(rate, 2);
        if (tempo) {
            sonicSetSpeed(tempo, speed);
            speed = 1;
        }
    }
#endif
    GB_set_sample_rate(&gb, rate / speed + 0.5);
}

EMSCRIPTEN_KEEPALIVE void sb_motion(double x, double y) { GB_set_accelerometer_values(&gb, x, y); }
EMSCRIPTEN_KEEPALIVE bool sb_tilt(void) { return GB_has_accelerometer(&gb); }
EMSCRIPTEN_KEEPALIVE double sb_rumble(void) { return rumble; }
EMSCRIPTEN_KEEPALIVE void sb_rewind(double seconds) { GB_set_rewind_length(&gb, seconds); }
EMSCRIPTEN_KEEPALIVE unsigned sb_width(void) { return GB_get_screen_width(&gb); }
EMSCRIPTEN_KEEPALIVE unsigned sb_height(void) { return GB_get_screen_height(&gb); }
EMSCRIPTEN_KEEPALIVE double sb_fps(void) { return GB_get_usual_frame_rate(&gb); }
EMSCRIPTEN_KEEPALIVE uint32_t *sb_pixels(void) { return pixels; }
EMSCRIPTEN_KEEPALIVE GB_sample_t *sb_samples(void) { return samples; }

EMSCRIPTEN_KEEPALIVE unsigned sb_frame(unsigned keys, bool rewind)
{
    sample_count = 0;
    rumble = 0;
    if (rewind) {
        // The last rewind state is the frame on screen. Rendering pushes one state.
        if (!GB_rewind_pop(&gb) || !GB_rewind_pop(&gb)) return 0;
    }
    GB_set_key_mask(&gb, keys);
    GB_run_frame(&gb);
    if (has_boot_logo) draw_boot_logo();
#ifdef SB_WITH_SONIC
    if (tempo) {
        if (!sonicWriteShortToStream(tempo, (short *)samples, sample_count)) return 0;
        return sonicReadShortFromStream(tempo, (short *)samples, sizeof(samples) / sizeof(samples[0]));
    }
#endif
    return sample_count;
}
