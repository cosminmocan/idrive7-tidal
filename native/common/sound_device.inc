// SPDX-License-Identifier: GPL-3.0-or-later
/* sound_device.inc - the sound device (ALSA opened at run time and non-blocking, a WAV file, or nothing) and MGU_GAIN_DB.
 * Shared by native/tidal-player and native/tidal-video, and included in the middle of their player.cpp: inside the
 * unnamed namespace, after the system headers and what it uses. A change here is one to both: run both test suites. */
enum Kind { NUL, WAV, ALSA };
struct Target { Kind kind = NUL; std::string where; };
bool parse_audio(const char *e, Target *t) {
    const std::string s = e && *e ? e : kDefaultAudio;
    if (s == "null") { t->kind = NUL; t->where = "null"; return true; }
    if (!s.compare(0, 4, "wav:") && s.size() > 4) { t->kind = WAV; t->where = s.substr(4); return true; }
    if (!s.compare(0, 5, "alsa:") && s.size() > 5) { t->kind = ALSA; t->where = s.substr(5); return true; }
    return false;
}
Target g_target;

/* libasound, opened at run time (tvh-player, mgu_audio.cpp): the unit has it, the binary does not link it */
typedef struct snd_pcm snd_pcm_t;
struct Alsa {
    int (*open)(snd_pcm_t **, const char *, int, int);
    int (*set_params)(snd_pcm_t *, int, int, unsigned, unsigned, int, unsigned);
    long (*writei)(snd_pcm_t *, const void *, unsigned long);
    int (*recover)(snd_pcm_t *, int, int);
    int (*delay)(snd_pcm_t *, long *);
    int (*close)(snd_pcm_t *);
    const char *(*strerror)(int);
} A;
const int kPlayback = 0, kS16LE = 2, kRwInterleaved = 3, kNonblock = 1;
bool alsa_load(std::string *err) {
    static int loaded = 0;   /* 1 yes, -1 no */
    static std::string why;
    if (!loaded) {
        void *h = dlopen(kAlsaLib, RTLD_NOW);
        if (!h) { why = std::string("dlopen ") + kAlsaLib + ": " + dlerror(); loaded = -1; }
        else {
#define SYM(f, n) (*(void **) &A.f = dlsym(h, n))
            const bool ok = SYM(open, "snd_pcm_open") && SYM(set_params, "snd_pcm_set_params") && SYM(writei, "snd_pcm_writei") &&
                            SYM(recover, "snd_pcm_recover") && SYM(delay, "snd_pcm_delay") && SYM(close, "snd_pcm_close") &&
                            SYM(strerror, "snd_strerror");
#undef SYM
            loaded = ok ? 1 : -1;
            if (!ok) why = std::string(kAlsaLib) + " lacks a symbol";
        }
    }
    if (loaded < 0) *err = why;
    return loaded > 0;
}
unsigned alsa_buffer_us() {
    const char *e = getenv("MGU_ALSA_US");
    const long v = e ? atol(e) : 0;
    return v >= 10000 && v <= 2000000 ? (unsigned) v : 64000;
}

std::atomic<unsigned long long> g_xruns(0);
std::atomic<unsigned long long> g_dropped(0);   /* frames lost (the device did not take them) */

/* What the sound device does, counted for the ticks (docs/PROTOCOL.md, contract 9) and used for nothing else: no wait, no write
 * and no decision depends on it. Written by the output thread, read (and set back) by the tick thread. */
struct SoundStats {
    std::atomic<unsigned long long> taken{0};       /* frames the device took */
    std::atomic<unsigned> again{0}, part{0};        /* writes it took nothing of (EAGAIN), or only a part */
    std::atomic<int> delay_min{-1}, delay_max{-1};  /* what it held, in frames; -1: not asked */
    std::atomic<int> late_us{0};                    /* the longest the output thread slept past its time */
    std::atomic<unsigned long long> eq_ns{0};       /* the processor time of the equalizer (equalizer.inc) */
    void held(long d) {
        const int v = (int) std::min<long>(d, 1 << 30), lo = delay_min.load();
        if (lo < 0 || v < lo) delay_min = v;
        if (v > delay_max.load()) delay_max = v;
    }
} g_sound;
/* processor time used, in seconds: of this thread, or of all of the player */
double cpu(clockid_t which) {
    struct timespec ts;
    if (clock_gettime(which, &ts)) return 0;
    return ts.tv_sec + ts.tv_nsec / 1e9;
}
/* sleep_s, and how much longer it took */
void output_sleep(double s) {
    const double t = mono();
    sleep_s(s);
    const int late = (int) ((mono() - t - s) * 1e6);
    if (late > g_sound.late_us.load()) g_sound.late_us = late;
}
/* the ticks' fields of it, since the tick before; none without a device (null, a file) */
std::string sound_fields() {
    static double before = mono(), used = 0;
    if (g_target.kind != ALSA) return "";
    const double t = mono(), ms = (t - before) * 1000;
    before = t;
    const double all = cpu(CLOCK_PROCESS_CPUTIME_ID), cpu_ms = (all - used) * 1000;
    used = all;
    const int lo = g_sound.delay_min.exchange(-1), hi = g_sound.delay_max.exchange(-1);
    std::string s = fmt(",\"xruns\":%llu,\"taken\":%llu,\"taken_ms\":%.1f,\"again\":%u,\"part\":%u,\"late_ms\":%.1f", g_xruns.load(),
                        g_sound.taken.exchange(0), ms, g_sound.again.exchange(0), g_sound.part.exchange(0), g_sound.late_us.exchange(0) / 1000.0);
    s += fmt(",\"cpu_ms\":%.2f,\"eq_ms\":%.3f", cpu_ms, g_sound.eq_ns.exchange(0) / 1e6);
    if (lo >= 0 && hi >= 0) s += fmt(",\"delay_min_ms\":%.1f,\"delay_max_ms\":%.1f", lo * 1000.0 / kRate, hi * 1000.0 / kRate);
    return s;
}

/* Whether the device reads slower than sound plays though it never lacks any. SmartXbar's input gets stuck so in the car (the debug
 * log of 2027-01-01): it takes 36000 frames a second of 48000, the sound comes in pieces, and every player that opens it after
 * has the same. Three windows in a row, each at 50-90 %, with something held all the time and never looked away from for long:
 * so not when the unit is busy, the speakers are not connected (nothing is read), or the sound stands. */
class SlowWatch {
public:
    void begin() { t0_ = -1; slow_ = good_ = 0; }
    void took(unsigned long long n) { frames_ += n; }
    /* looked at, every few ms while sound plays; held: seconds the device holds, < 0: not asked */
    void look(double held) {
        const double t = mono();
        if (t0_ < 0 || t - seen_ > 0.03) { begin(); window(t); }
        seen_ = t;
        if (held >= 0 && held < 0.01) low_ = true;
        if (t - t0_ < 0.7) return;
        speed_ = (double) frames_ / kRate / (t - t0_);
        slow_ = !low_ && speed_ > 0.5 && speed_ < 0.9 ? slow_ + 1 : 0;
        good_ = !low_ && speed_ >= 0.9 ? good_ + 1 : 0;
        window(t);
    }
    bool slow() const { return slow_ >= 3; }
    bool good() const { return good_ >= 3; }
    int percent() const { return (int) lround(speed_ * 100); }

private:
    void window(double t) { t0_ = t; frames_ = 0; low_ = false; }
    double t0_ = -1, seen_ = 0, speed_ = 0;
    unsigned long long frames_ = 0;
    bool low_ = false;
    int slow_ = 0, good_ = 0;
};

class Sink {
public:
    enum Open { OK, RETRY, FATAL };
    /* OK: open; RETRY: not now (busy, missing: tried again); FATAL: never. err() and busy() say why */
    Open open() {
        busy_ = false;
        if (g_target.kind == WAV) {
            wav_ = fopen(g_target.where.c_str(), "wb");
            if (!wav_) { err_ = "cannot create " + g_target.where + ": " + strerror(errno); return FATAL; }
            header(0);
        }
        if (g_target.kind == ALSA) {
            if (!alsa_load(&err_)) return FATAL;
            int rc = A.open(&pcm_, g_target.where.c_str(), kPlayback, kNonblock);
            if (rc < 0) {
                pcm_ = nullptr;
                busy_ = rc == -EBUSY;
                err_ = std::string("snd_pcm_open ") + g_target.where + ": " + A.strerror(rc);
                return RETRY;
            }
            rc = A.set_params(pcm_, kS16LE, kRwInterleaved, 2, kRate, 1, alsa_buffer_us());
            if (rc < 0) {
                err_ = std::string("snd_pcm_set_params ") + g_target.where + ": " + A.strerror(rc);
                A.close(pcm_); pcm_ = nullptr;
                return RETRY;
            }
            watch_.begin();
        }
        return OK;
    }
    bool is_open() const { return g_target.kind != ALSA || pcm_; }
    /* seconds of sound the device holds */
    double delay() {
        if (!pcm_) return 0;
        long d = 0;
        if (A.delay(pcm_, &d) != 0 || d < 0) return 0;
        g_sound.held(d);
        watch_.look((double) d / kRate);
        return (double) d / kRate;
    }
    /* writes n frames; the frames the device did not take (nobody reads it: they are dropped) */
    size_t write(const int16_t *s, size_t n) {
        if (wav_) { if (fwrite(s, 4, n, wav_) == n) bytes_ += (uint32_t) (4 * n); return 0; }
        if (!pcm_) return g_target.kind == ALSA ? n : 0;
        double waited = 0;
        while (n > 0 && !g_quit) {
            const long w = A.writei(pcm_, s, n);
            if (w == -EAGAIN) {
                g_sound.again++;
                watch_.look(-1);
                if (waited > 0.25) return n;   /* not read: the speakers not connected (yet) */
                output_sleep(0.005); waited += 0.005;
                continue;
            }
            if (w < 0) {
                g_xruns++;
                if (A.recover(pcm_, (int) w, 1) < 0) {
                    err_ = std::string("snd_pcm_writei: ") + A.strerror((int) w);
                    A.close(pcm_); pcm_ = nullptr;   /* lost: opened again */
                    return n;
                }
                continue;
            }
            g_sound.taken += (unsigned long long) w;
            watch_.took((unsigned long long) w);
            keep(s, (size_t) w);
            if ((size_t) w < n) g_sound.part++;
            s += w * 2; n -= (size_t) w;
        }
        return 0;
    }
    /* what the device holds is played (0.5 s at most) */
    void drain() {
        for (int i = 0; i < 100 && pcm_ && !g_quit && delay() > 0.001; i++) sleep_s(0.005);
    }
    void close() {
        if (pcm_) { A.close(pcm_); pcm_ = nullptr; }
        if (wav_) { header(bytes_); fclose(wav_); wav_ = nullptr; }
    }
    /* stuck (SlowWatch), and to be mended; at most kMends times a song, so a cure that is none costs no more than that */
    bool stuck() {
        if (!pcm_) return false;
        if (mends_ && !told_ && watch_.good()) { told_ = true; logf("audio: the device takes all of its sound again (%d%%), after try %d", watch_.percent(), mends_); }
        if (!watch_.slow()) return false;
        if (mends_ < kMends) return true;
        if (!left_) { left_ = true; logf("audio: the device still takes only %d%% of its sound after %d tries: left as it is", watch_.percent(), mends_); }
        return false;
    }
    /* Opened anew and left empty for a second: what the one start that cured it in the car did (that song was still on its way).
     * The second try lets it rest closed first. What it held at the close was not heard: it is written again.
     * False: it did not open (the caller tries again, as with a device lost) */
    bool mend() {
        const size_t held = unheard();
        const std::vector<int16_t> again(kept_.end() - (long) (2 * held), kept_.end());
        mends_++;
        told_ = false;
        logf("audio: the device takes only %d%% of its sound: opened anew, try %d of %d", watch_.percent(), mends_, kMends);
        close();
        rest(mends_ > 1 ? 2.0 : 0.2);
        if (g_quit || open() != OK) { g_dropped += held; return false; }
        rest(1.0);
        g_dropped += write(again.data(), held);
        return true;
    }
    /* frames the device took and has not played */
    size_t unheard() { return std::min((size_t) lround(delay() * kRate), kept_.size() / 2); }
    const std::string &err() const { return err_; }
    bool busy() const { return busy_; }

private:
    void header(uint32_t data) {
        const uint32_t rate = kRate, br = rate * 4, riff = 36 + data, fmtlen = 16;
        const uint16_t pcm = 1, ch = 2, ba = 4, bits = 16;
        fseek(wav_, 0, SEEK_SET);
        fwrite("RIFF", 1, 4, wav_); fwrite(&riff, 4, 1, wav_); fwrite("WAVEfmt ", 1, 8, wav_);
        fwrite(&fmtlen, 4, 1, wav_); fwrite(&pcm, 2, 1, wav_); fwrite(&ch, 2, 1, wav_); fwrite(&rate, 4, 1, wav_);
        fwrite(&br, 4, 1, wav_); fwrite(&ba, 2, 1, wav_); fwrite(&bits, 2, 1, wav_); fwrite("data", 1, 4, wav_);
        fwrite(&data, 4, 1, wav_);
        fseek(wav_, 0, SEEK_END);
    }
    /* the last of what the device took: as much as it can hold */
    void keep(const int16_t *s, size_t n) {
        const size_t most = 2 * (size_t) (alsa_buffer_us() * (kRate / 1e6) + 1024);
        kept_.insert(kept_.end(), s, s + 2 * n);
        if (kept_.size() > 2 * most) kept_.erase(kept_.begin(), kept_.end() - (long) most);
    }
    static void rest(double s) { for (const double end = mono() + s; !g_quit && mono() < end;) sleep_s(0.01); }
    static const int kMends = 2;
    SlowWatch watch_;
    std::vector<int16_t> kept_;
    int mends_ = 0;
    bool told_ = false, left_ = false;
    FILE *wav_ = nullptr;
    snd_pcm_t *pcm_ = nullptr;
    uint32_t bytes_ = 0;
    std::string err_;
    bool busy_ = false;
};

/* ---------- MGU_GAIN_DB: even volume (F4) ---------- */
/* the decoded sound times g_gain before the resampler (so a seek's thrown-away part and the volume come after it),
 * each sample held within full scale: a gain that would take it past is no wrap-round, it stays at +-1.0. Without
 * MGU_GAIN_DB, or 0 dB, nothing is touched: the sound is byte for byte what it was before. */
float g_gain = 1.0f;
bool g_gain_on = false;
const double kGainMinDb = -30, kGainMaxDb = 12;

/* MGU_GAIN_DB's text: [+-]digits[.digits] (no exponent, hex, inf or nan, no spaces), -30..+12; false: not understood */
bool parse_gain_db(const char *v, double *db) {
    const char *p = v;
    if (*p == '+' || *p == '-') p++;
    if (!isdigit((unsigned char) *p)) return false;
    while (isdigit((unsigned char) *p)) p++;
    if (*p == '.') {
        p++;
        if (!isdigit((unsigned char) *p)) return false;
        while (isdigit((unsigned char) *p)) p++;
    }
    if (*p) return false;
    const double d = strtod(v, nullptr);   /* the C locale: the decimal point is '.' */
    if (!(d >= kGainMinDb && d <= kGainMaxDb)) return false;
    *db = d;
    return true;
}

/* from the environment, before decoding starts; a bad value is logged and is 0 dB */
void read_gain() {
    const char *v = getenv("MGU_GAIN_DB");
    if (!v) return;
    double db = 0;
    if (!parse_gain_db(v, &db)) { logf("MGU_GAIN_DB %s not understood (a number of dB, -30 to +12): 0 dB", v); return; }
    if (db == 0) return;
    g_gain = (float) pow(10.0, db / 20.0);
    g_gain_on = true;
    logf("gain: %.2f dB (x%.4f), held within full scale", db, g_gain);
}

/* the gain on one decoded frame's interleaved stereo float */
void apply_gain(std::vector<float> *lr) {
    if (!g_gain_on) return;
    for (float &x : *lr) {
        x *= g_gain;
        if (x > 1.0f) x = 1.0f;
        else if (x < -1.0f) x = -1.0f;
    }
}

std::atomic<int> g_volume_milli(1000);
std::atomic<bool> g_out_done(false);
std::atomic<unsigned long long> g_written(0);   /* the frame the next one written is, counted from the track's or the video's start */
const double kLead = 0.04;                      /* written this far ahead of the clock (smartx reads 21 ms periods) */
std::atomic<bool> g_dev_ok(false);              /* the device is open */
const double kDeviceGiveUpS = 30;               /* a device not opened for this long is an error */

/* audio events: when the device's state or message changes */
void audio_event(const char *state, const std::string &msg) {
    static std::string last;
    const std::string key = std::string(state) + "|" + msg;
    if (key == last) return;
    last = key;
    if (msg.empty()) event(fmt("{\"ev\":\"audio\",\"state\":\"%s\",\"device\":\"%s\"}", state, js(g_target.where).c_str()));
    else event(fmt("{\"ev\":\"audio\",\"state\":\"%s\",\"device\":\"%s\",\"message\":\"%s\"}", state, js(g_target.where).c_str(), js(msg).c_str()));
}
