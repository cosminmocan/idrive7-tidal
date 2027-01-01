// SPDX-License-Identifier: GPL-3.0-or-later
/* equalizer.inc - MGU_EQ and the command "eq": a ten-band equalizer on the 48 kHz sound just before the volume.
 * Shared by native/tidal-player and native/tidal-video, and included in the middle of their player.cpp: inside the
 * unnamed namespace, after the system headers and what it uses. A change here is one to both: run both test suites.
 *
 * Ten second-order peaks one after another (R. Bristow-Johnson's "Audio EQ Cookbook"), an octave apart and an octave wide, each
 * -12..+12 dB. What they raise the loudest pitch by, together, is taken off all of it, so that no boost takes a full-scale tone
 * past full scale. Lowered again, the level comes back a moment after the bands: a deep pitch rings on for that long. A sample that still goes past (the filters turn phases) is held there. A change glides (10 dB in 0.1 s: no
 * click). A band at 0 dB is left out once its memory of before has faded; with all ten at 0 the sound is not touched at all:
 * byte for byte what it was. */
const int kEqBands = 10;
const double kEqMaxDb = 12;
const double kEqHz[kEqBands] = {31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000};
const double kEqQ = 1.41;          /* an octave */
std::atomic<int> g_eq[kEqBands];   /* wanted, in hundredths of a dB */

/* "6 4 0 0 -3.5 0 0 0 2 2": ten decimal numbers of dB, one space between; false: not understood, and nothing is changed */
bool set_eq(const char *s) {
    int v[kEqBands];
    for (int i = 0; i < kEqBands; i++) {
        char *end = nullptr;
        if (!isdigit((unsigned char) *s) && *s != '-' && *s != '+') return false;
        const double d = strtod(s, &end);   /* the C locale: the decimal point is '.' */
        if (end == s || !(d >= -kEqMaxDb && d <= kEqMaxDb) || *end != (i < kEqBands - 1 ? ' ' : '\0')) return false;
        v[i] = (int) lround(d * 100);
        s = end + 1;
    }
    for (int i = 0; i < kEqBands; i++) g_eq[i] = v[i];
    return true;
}
/* from the environment, before the sound starts; a bad value is logged and is none */
void read_eq() {
    const char *v = getenv("MGU_EQ");
    if (!v) return;
    if (!set_eq(v)) { logf("MGU_EQ %s not understood (ten bands, each -12 to +12 dB): no equalizer", v); return; }
    logf("equalizer: %s dB (31 Hz to 16 kHz)", v);
}

/* used by the output thread alone */
class Equalizer {
public:
    Equalizer() {
        /* where the loudest pitch is looked for: 20 Hz to 20 kHz in steps of a twelfth of an octave, and the bands' own */
        for (int k = 0; k < kPitches; k++) {
            const double w = 2 * M_PI * (k < kEqBands ? kEqHz[k] : 20 * pow(2, (k - kEqBands) / 12.0)) / kRate;
            at_[k] = {cos(w), sin(w), cos(2 * w), sin(2 * w)};
        }
    }
    /* run, and its processor time told in the ticks: what the equalizer costs in the car (flat, it costs next to nothing) */
    void timed(int16_t *s, size_t n) {
        const double t = cpu(CLOCK_THREAD_CPUTIME_ID);
        run(s, n);
        g_sound.eq_ns += (unsigned long long) (std::max(0.0, cpu(CLOCK_THREAD_CPUTIME_ID) - t) * 1e9);
    }
    /* n frames of stereo, in place */
    void run(int16_t *s, size_t n) {
        if (!started_) { started_ = true; for (int i = 0; i < kEqBands; i++) db_[i] = g_eq[i] / 100.0; make(); now_ = level_ = full_; std::fill(want_, want_ + kHold, full_); }
        while (n > 0) {
            if (left_ == 0) {   /* (the steps follow the sound, whatever pieces it comes in) */
                left_ = kBlock;
                if (glide()) make();
                want_[at_want_ = (at_want_ + 1) % kHold] = full_;
                level_ = *std::min_element(want_, want_ + kHold);
                by_ = (level_ - now_) / kBlock;   /* the level goes to its new value over the block */
            }
            const size_t k = std::min(n, left_);
            block(s, k);
            s += 2 * k; n -= k; left_ -= k;
            now_ = left_ ? now_ + by_ * k : level_;
        }
    }

private:
    static constexpr size_t kBlock = 64;       /* frames between two steps of a glide: 1.3 ms */
    static constexpr double kStepDb = 10.0 * 64 / (0.1 * 48000);
    static constexpr int kHold = 75;           /* blocks: 0.1 s */
    static constexpr int kPitches = kEqBands + 120;
    struct Pitch { double c1, s1, c2, s2; };
    bool glide() {
        bool moved = false;
        for (int i = 0; i < kEqBands; i++) {
            const double to = g_eq[i] / 100.0;
            if (db_[i] == to) continue;
            db_[i] = db_[i] < to ? std::min(to, db_[i] + kStepDb) : std::max(to, db_[i] - kStepDb);
            moved = true;
        }
        return moved;
    }
    /* the filters for db_, and the level that keeps the loudest pitch where it was */
    void make() {
        for (int i = 0; i < kEqBands; i++) {
            const double A = pow(10, db_[i] / 40), w = 2 * M_PI * kEqHz[i] / kRate, al = sin(w) / (2 * kEqQ), a0 = 1 + al / A;
            double *q = c_[i];
            q[0] = (1 + al * A) / a0; q[1] = q[3] = -2 * cos(w) / a0; q[2] = (1 - al * A) / a0; q[4] = (1 - al / A) / a0;
        }
        double most = 1;   /* squares, until the end */
        for (const Pitch &p : at_) {
            double g = 1;
            for (int i = 0; i < kEqBands; i++) {
                if (db_[i] == 0) continue;
                const double *q = c_[i];
                const double nr = q[0] + q[1] * p.c1 + q[2] * p.c2, ni = q[1] * p.s1 + q[2] * p.s2;
                const double dr = 1 + q[3] * p.c1 + q[4] * p.c2, di = q[3] * p.s1 + q[4] * p.s2;
                g *= (nr * nr + ni * ni) / (dr * dr + di * di);
            }
            most = std::max(most, g);
        }
        full_ = 1 / sqrt(most);
    }
    /* A band keeps the last two samples it got and gave (direct form I): with its filter changed in the middle of a sound it
     * goes on from there without a step, which the forms that keep less do not. */
    struct Memory {
        double x[2] = {}, y[2] = {};
        bool rests() const { return fabs(y[0] - x[0]) < 1e-6 && fabs(y[1] - x[1]) < 1e-6; }
    };
    void block(int16_t *s, size_t n) {
        int on[kEqBands], bands = 0;
        for (int b = 0; b < kEqBands; b++) if (db_[b] != 0 || !m_[0][b].rests() || !m_[1][b].rests()) on[bands++] = b;
        const bool flat = !bands && level_ == 1 && now_ == 1;
        for (int ch = 0; ch < 2; ch++) {
            double in[2] = {in_[ch][0], in_[ch][1]};
            for (size_t i = 0; i < n; i++) {
                double x = s[2 * i + ch] * (now_ + by_ * (i + 1));
                in[1] = in[0]; in[0] = x;
                if (flat) continue;   /* not touched */
                for (int k = 0; k < bands; k++) {
                    const double *q = c_[on[k]];
                    Memory &m = m_[ch][on[k]];
                    const double y = q[0] * x + q[1] * m.x[0] + q[2] * m.x[1] - q[3] * m.y[0] - q[4] * m.y[1];
                    m.x[1] = m.x[0]; m.x[0] = x; m.y[1] = m.y[0]; m.y[0] = y;
                    x = y;
                }
                s[2 * i + ch] = (int16_t) lrint(x > 32767 ? 32767 : x < -32768 ? -32768 : x);
            }
            /* a band left out gives what it gets: the last samples of the one before it */
            const double *last = in;
            for (int b = 0, k = 0; b < kEqBands; b++) {
                Memory &m = m_[ch][b];
                if (k < bands && on[k] == b) k++; else for (int j = 0; j < 2; j++) m.x[j] = m.y[j] = last[j];
                for (double &v : m.y) if (fabs(v) < 1e-9) v = 0;   /* silence: the processor is slow with tiny numbers */
                last = m.y;
            }
            in_[ch][0] = in[0]; in_[ch][1] = in[1];
        }
    }
    bool started_ = false;
    Pitch at_[kPitches];
    double db_[kEqBands] = {}, c_[kEqBands][5], in_[2][2] = {}, full_ = 1, level_ = 1, now_ = 1, by_ = 0, want_[kHold];
    int at_want_ = 0;
    size_t left_ = 0;   /* frames of the block still to come */
    Memory m_[2][kEqBands];
};
