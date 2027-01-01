/* SPDX-License-Identifier: GPL-3.0-or-later */
/* slow_alsa.c - for the tests only, never in a package: a libasound.so.2 with the seven functions sound_device.inc uses, whose
 * device gets stuck as SmartXbar's CarLife input did in the car (the debug log of 2027-01-01): it reads three of four periods, for
 * every player that opens it, until one leaves it open and empty for a while. It holds 3 periods of 1024 frames, as the car's.
 *   SLOW_ALSA_STATE   a file: "ok", "stuck" (mended by 0.8 s open and empty: then "ok"), "always" (never mended)
 *   SLOW_ALSA_LOG     a file: "<s> open", "<s> write" (the first after an open), "<s> close <frames played since the open>"
 *                     (what it still held is thrown away, as by the real one)
 *   SLOW_ALSA_DEAF    it reads nothing for so many seconds after an open (the speakers not connected yet)
 */
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

enum { PERIOD = 1024, HOLDS = 3 * PERIOD };
typedef struct { double opened, since; long held, periods; unsigned long long taken; double speed; int wrote; } snd_pcm_t;

static double mono(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec + t.tv_nsec / 1e9; }
static void state(char *b, size_t n) {
    const char *p = getenv("SLOW_ALSA_STATE");
    FILE *f = p ? fopen(p, "r") : NULL;
    b[0] = 0;
    if (f) { if (fgets(b, (int) n, f)) b[strcspn(b, "\n")] = 0; fclose(f); }
}
static void say(const char *what, long long n) {
    const char *p = getenv("SLOW_ALSA_LOG");
    FILE *f = p ? fopen(p, "a") : NULL;
    if (!f) return;
    if (n >= 0) fprintf(f, "%.3f %s %lld\n", mono(), what, n); else fprintf(f, "%.3f %s\n", mono(), what);
    fclose(f);
}
/* what it has read by now, a period at a time */
static void reads(snd_pcm_t *d) {
    const char *deaf = getenv("SLOW_ALSA_DEAF");
    const double t = mono() - (deaf ? atof(deaf) : 0);
    const long due = t > d->since ? (long) ((t - d->since) * 48000 * d->speed / PERIOD) : 0;
    for (; d->periods < due; d->periods++) d->held -= d->held < PERIOD ? d->held : PERIOD;
}
int snd_pcm_open(snd_pcm_t **out, const char *name, int stream, int mode) {
    char s[16];
    snd_pcm_t *d = calloc(1, sizeof *d);
    (void) name; (void) stream; (void) mode;
    if (!d) return -ENOMEM;
    state(s, sizeof s);
    d->opened = d->since = mono();
    d->speed = strcmp(s, "stuck") && strcmp(s, "always") ? 1 : 0.75;
    say("open", -1);
    *out = d;
    return 0;
}
int snd_pcm_set_params(snd_pcm_t *d, int format, int access, unsigned channels, unsigned rate, int resample, unsigned us) {
    (void) d; (void) format; (void) access; (void) channels; (void) rate; (void) resample; (void) us;
    return 0;
}
long snd_pcm_writei(snd_pcm_t *d, const void *data, unsigned long n) {
    (void) data;
    if (!d->wrote) {
        char s[16];
        state(s, sizeof s);
        if (!strcmp(s, "stuck") && mono() - d->opened >= 0.8) {
            FILE *f = fopen(getenv("SLOW_ALSA_STATE"), "w");
            if (f) { fputs("ok", f); fclose(f); }
            d->speed = 1;
        }
        d->wrote = 1; d->since = mono(); d->periods = 0;
        say("write", -1);
    }
    reads(d);
    if (d->held >= HOLDS) return -EAGAIN;
    if (n > (unsigned long) (HOLDS - d->held)) n = (unsigned long) (HOLDS - d->held);
    d->held += (long) n; d->taken += n;
    return (long) n;
}
int snd_pcm_recover(snd_pcm_t *d, int err, int silent) { (void) d; (void) silent; return err; }
int snd_pcm_delay(snd_pcm_t *d, long *frames) { reads(d); *frames = d->held; return 0; }
int snd_pcm_close(snd_pcm_t *d) { reads(d); say("close", (long long) d->taken - d->held); free(d); return 0; }
const char *snd_strerror(int err) { return strerror(-err); }
