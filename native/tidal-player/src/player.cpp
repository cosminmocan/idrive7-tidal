// SPDX-License-Identifier: GPL-3.0-or-later
/* tidal-player - plays one TIDAL track on the head unit: the track's bytes on stdin (FLAC, or AAC in MP4), the sound
 * as 48 kHz stereo S16 into SmartXbar's CarLife input. The contract is docs/PROTOCOL.md, section 2.
 *
 * Adapted from aurelmarius' tvh-player (github.com/aurelmarius/bmw-apps native/tvh-player/src/player.cpp, 0976d16,
 * GPL-3.0-or-later), music only: no picture, no MPEG-TS, no subtitles, no compressor (a plain gain: MGU_GAIN_DB). Kept: the event format
 * (MGU {json} on stdout), the control line on fd 3, the stereo mix-down, the WAV and null outputs, libasound opened at
 * run time with the device non-blocking (and uxplay-mgu's audio/mgu_audio.cpp), the root drop, the 2.5 s end.
 * Changed: FLAC and AAC (mov, flac, aac demuxers), always resampled to 48 kHz (libswresample: the car's input is
 * fixed at 48 kHz, ALSA's plug is not relied on), an input that can seek back within what it holds (an MP4 whose
 * index comes after its audio), errors with codes and exit codes.
 *
 *   main thread     stdin -> libavformat -> libavcodec -> stereo float -> libswresample 48 kHz S16 -> the queue
 *   output thread   the queue -> the equalizer -> the volume -> the sound device (ALSA, a WAV file, or nothing), on the clock
 *   control thread  fd 3, one command a line: pause | resume | volume <0..1> | eq <ten dB> | quit (anything else is ignored);
 *                   fd 3 closed (the service gone) is quit
 *   tick thread     every 500 ms after open: MGU {"ev":"tick",...}
 *   the clock       monotonic; starts (at MGU_START_MS) once MGU_PREBUFFER_MS of sound is queued; stands while paused
 *                   and while buffering (the input ran dry: it goes on once that much is queued again, or the input ended)
 * Told to end (quit, SIGTERM, fd 3 closed) it closes the sound device first and is gone within 2.5 s, exit 0.
 *
 * Started as root (the service is root), it becomes MGU_RUN_AS with the groups MGU_GROUPS before it opens anything
 * or reads a byte, and refuses to run as root: the car's sound plugin refuses root and the tools' internet uids.
 * The device (ALSA) is opened non-blocking; while it cannot be (busy: another app's player has it) it is told in
 * an audio event and tried again each second, the decoding going on into the queue; 30 s of that is an error.
 *
 * MGU_AUDIO         alsa:<device> (default alsa:plug:smartx:CarLifeMedia_CF_48_STEREO) | null | wav:<path> (tests)
 * MGU_PREBUFFER_MS  queued before playing starts, and again after the input ran dry (default 1500)
 * MGU_START_MS      where playing starts, in ms from the track's start (a seek; default 0): the input still comes from
 *                   its first byte; the sound before the position is decoded and thrown away as fast as the input
 *                   arrives (never queued, played or paced), so what plays is sample for sample what a player started
 *                   at 0 plays from there. The clock and the ticks start at the position. Past the end: end at once
 * MGU_GAIN_DB       even volume (F4): a gain in dB, -30..+12 (default 0), on every decoded sample before the resampler
 *                   and the volume, a sample it would take past full scale held at full scale (no wrap-round). 0 or
 *                   absent: the sound untouched. Not a number, or outside the range: logged, 0 dB
 * MGU_EQ            the equalizer: ten numbers of dB, -12..+12, for 31 Hz to 16 kHz (default all 0: the sound untouched),
 *                   also the command "eq ..." while it plays. Bad: logged, none (equalizer.inc)
 * MGU_ALSA_US       the ALSA buffer in us (default 64000: smartx's 3 periods of 1024 frames)
 * MGU_RUN_AS        the user to become (a name or a number); as root without it the player refuses to run
 * MGU_GROUPS        its groups (default mgu_alsa,audio); a group the system does not have is skipped and logged
 */
#include <dlfcn.h>
#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <grp.h>
#include <pwd.h>
#include <math.h>
#include <poll.h>
#include <signal.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/types.h>
#include <time.h>
#include <unistd.h>

#include <algorithm>
#include <atomic>
#include <condition_variable>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

extern "C" {
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/channel_layout.h>
#include <libavutil/cpu.h>
#include <libswresample/swresample.h>
}

#define PLAYER "tidal-player"

namespace {

const char *kAlsaLib = "libasound.so.2";
const char *kDefaultAudio = "alsa:plug:smartx:CarLifeMedia_CF_48_STEREO";
const int kRate = 48000;   /* the output, always: 48 kHz, stereo, S16 */

#include "log.inc"

/* ---------- the clock (tvh-player's): seconds of sound played; stands before the start and while paused ---------- */
#include "clock.inc"
double g_pre = 1.5;   /* MGU_PREBUFFER_MS */
/* MGU_START_MS as frames at 48 kHz (a ms is 48 frames: always whole): the sound before it is thrown away */
unsigned long long g_start_frames = 0;
const long long kStartMaxMs = 24LL * 3600 * 1000;   /* no track is longer: a position past it is past the end anyway */

/* the one error the player ends with: the first one set wins */
#include "fail.inc"

/* ---------- the input: stdin, seekable back within what is held ----------
 * TIDAL's bytes come once, from the first, through a pipe; the demuxer sees a stream it cannot seek (so it never
 * reads ahead for nothing), and a seek back within what is held is served all the same. Everything is held while the
 * header is read. Then FLAC and an MP4 with its index (moov) first read straight through, and the bytes behind are let
 * go (1 MiB is kept for short seeks back). An MP4 whose index came after its audio has been read whole to reach the
 * index (64 MiB at most, some 25 minutes of AAC 320): it stays held until the demuxer seeks back to the audio. */
class Input {
public:
    int read(uint8_t *dst, int size) {
        if (pos_ == end()) {
            if (hold_ && buf_.size() >= kHoldMax) { too_big_ = true; logf("input: more than %zu MiB held: giving up", kHoldMax >> 20); return AVERROR(ENOMEM); }
            if (fill(std::max(size, 65536)) <= 0) return AVERROR_EOF;
        }
        const size_t at = (size_t) (pos_ - base_);
        const int n = (int) std::min((size_t) size, buf_.size() - at);
        memcpy(dst, buf_.data() + at, (size_t) n);
        pos_ += n;
        trim();
        return n;
    }
    int64_t seek(int64_t off, int whence) {
        whence &= ~AVSEEK_FORCE;
        if (whence == AVSEEK_SIZE) return eof_ ? end() : AVERROR(ENOSYS);
        int64_t target = whence == SEEK_SET ? off : whence == SEEK_CUR ? pos_ + off : whence == SEEK_END && eof_ ? end() + off : -1;
        if (target < 0) return AVERROR(EINVAL);
        if (target < base_) { logf("input: a seek back to %lld, %lld bytes before what is held", (long long) target, (long long) (base_ - target)); return AVERROR(EIO); }
        if (target > end()) {
            if (!hold_) logf("input: a seek forward to %lld: holding the bytes in between", (long long) target);
            hold_ = true;
            while (target > end()) {
                if (buf_.size() >= kHoldMax) { too_big_ = true; logf("input: more than %zu MiB held: giving up", kHoldMax >> 20); return AVERROR(ENOMEM); }
                if (fill((size_t) std::min<int64_t>(target - end(), 1 << 20)) <= 0) break;
            }
            pos_ = std::min(target, end());
            return pos_;
        }
        if (target < pos_ && hold_ && released_) { hold_ = false; logf("input: back to %lld; %zu KiB held", (long long) target, buf_.size() >> 10); }
        pos_ = target;
        return pos_;
    }
    /* the header is read: let go of the bytes behind (now, or once the demuxer came back to the audio) */
    void release(bool now) {
        released_ = true;
        if (now) { hold_ = false; trim(); }
        else logf("input: the index came after the audio: %zu KiB held until it seeks back", buf_.size() >> 10);
    }
    int64_t pos() const { return pos_; }
    int64_t total() const { return total_; }
    bool eof() const { return eof_; }
    bool too_big() const { return too_big_; }
    /* the first bytes: does it look like FLAC, MP4 or ADTS (then a failure is a cut-off input, not a wrong one) */
    bool looks_like_audio() const {
        const uint8_t *h = head_;
        const size_t n = head_n_;
        if (n >= 4 && !memcmp(h, "fLaC", 4)) return true;
        if (n >= 3 && !memcmp(h, "ID3", 3)) return true;
        if (n >= 8 && (!memcmp(h + 4, "ftyp", 4) || !memcmp(h + 4, "moov", 4) || !memcmp(h + 4, "mdat", 4) ||
                       !memcmp(h + 4, "free", 4) || !memcmp(h + 4, "skip", 4) || !memcmp(h + 4, "wide", 4) || !memcmp(h + 4, "styp", 4))) return true;
        if (n >= 2 && h[0] == 0xff && (h[1] & 0xf6) == 0xf0) return true;   /* ADTS sync, layer 0 */
        return false;
    }
    bool head_complete() const { return head_n_ >= 8; }

private:
    int64_t end() const { return base_ + (int64_t) buf_.size(); }
    /* reads up to n bytes from stdin onto the end; 0 at its end, -1 when told to quit */
    ssize_t fill(size_t n) {
        if (eof_) return 0;
        const size_t old = buf_.size();
        buf_.resize(old + n);
        for (;;) {
            if (g_quit) { buf_.resize(old); return -1; }
            struct pollfd p = {0, POLLIN, 0};
            const int pr = poll(&p, 1, 200);
            if (pr < 0 && errno != EINTR) { buf_.resize(old); eof_ = true; return 0; }
            if (pr <= 0) continue;
            const ssize_t r = ::read(0, buf_.data() + old, n);
            if (r < 0 && (errno == EINTR || errno == EAGAIN)) continue;
            if (r <= 0) {
                buf_.resize(old);
                eof_ = true;
                logf("input: ended after %lld bytes", (long long) total_);
                return 0;
            }
            buf_.resize(old + (size_t) r);
            if (head_n_ < sizeof head_) {
                const size_t k = std::min(sizeof head_ - head_n_, (size_t) r);
                memcpy(head_ + head_n_, buf_.data() + old, k);
                head_n_ += k;
            }
            total_ += r;
            return r;
        }
    }
    void trim() {
        if (hold_ || pos_ - base_ <= (int64_t) (2 * kKeepBehind)) return;
        const size_t drop = (size_t) (pos_ - base_) - kKeepBehind;
        buf_.erase(buf_.begin(), buf_.begin() + (std::ptrdiff_t) drop);
        base_ += (int64_t) drop;
    }
    static const size_t kKeepBehind = 1u << 20, kHoldMax = 64u << 20;
    std::vector<uint8_t> buf_;   /* the bytes [base_, base_ + size) */
    int64_t base_ = 0, pos_ = 0, total_ = 0;
    bool eof_ = false, hold_ = true, released_ = false, too_big_ = false;
    uint8_t head_[16];
    size_t head_n_ = 0;
};
Input g_in;
int read_cb(void *, uint8_t *buf, int size) { return g_in.read(buf, size); }
int64_t seek_cb(void *, int64_t off, int whence) { return g_in.seek(off, whence); }

/* ---------- the queue: decoded sound, 48 kHz stereo S16 ---------- */
#include "pcm_queue.inc"
const double kQueueS = 6.0;   /* decoded ahead at most; then the decoder waits, and so does the sender (the pipe) */
PcmQueue g_q((size_t) (kQueueS * kRate));

/* ---------- the sound device ---------- */
#include "sound_device.inc"
#include "equalizer.inc"

void output_thread() {
    Sink sink;
    Equalizer eq;
    double retry_at = 0, failing_since = -1;
    /* opens the device, or says why not; false: not open (yet) */
    auto device = [&]() -> bool {
        if (sink.is_open() && g_dev_ok) return true;
        if (mono() < retry_at) return false;
        const Sink::Open o = sink.open();
        if (o == Sink::OK) {
            g_dev_ok = true;
            failing_since = -1;
            logf("audio: %s open", g_target.where.c_str());
            audio_event("open", "");
            return true;
        }
        g_dev_ok = false;
        if (o == Sink::FATAL) {
            fail("audio", kExitAudio, sink.err());
            g_quit = true;
            g_q.wake();
            return false;
        }
        const double t = mono();
        if (failing_since < 0) failing_since = t;
        logf("audio: %s: trying again in 1 s", sink.err().c_str());
        audio_event(sink.busy() ? "busy" : "error", sink.err());
        if (t - failing_since > kDeviceGiveUpS) {
            fail("audio", kExitAudio, fmt("%s (for %.0f s)", sink.err().c_str(), kDeviceGiveUpS));
            g_quit = true;
            g_q.wake();
            return false;
        }
        retry_at = t + 1.0;
        return false;
    };
    const size_t kChunk = 1024;
    std::vector<int16_t> buf(kChunk * 2);
    unsigned long long written = g_start_frames;   /* the track's frame the next one written is: the clock's unit */
    while (!g_quit) {
        /* the device: before the start, and after it was lost (the clock stands meanwhile) */
        if (!device()) {
            if (g_clock.started() && !g_clock.stalled()) { logf("audio: the device is lost at %.2f s", g_clock.now()); g_clock.set_stalled(true); }
            sleep_s(0.02);
            continue;
        }
        /* the prebuffer: at the start, and after the input ran dry */
        const bool ready = g_q.frames() >= g_pre * kRate || g_q.eof();
        if (!g_clock.started()) {
            if (!ready) { sleep_s(0.005); continue; }
            logf("playing: %.2f s queued", (double) g_q.frames() / kRate);
            g_clock.start();
        }
        if (g_clock.stalled()) {
            if (!ready) { sleep_s(0.005); continue; }
            logf("buffered again: %.2f s queued", (double) g_q.frames() / kRate);
            g_clock.set_stalled(false);
        }
        if (g_clock.paused()) { sleep_s(0.01); continue; }
        /* on the clock: what is due, and a little more */
        /* to the device no faster than it plays: what it holds plays first */
        const double due = (g_clock.now() + kLead + sink.delay()) * kRate;
        if ((double) written >= due) { output_sleep(0.005); continue; }
        const size_t want = (size_t) std::min<double>(kChunk, due - (double) written + 1);
        const size_t n = g_q.pop(buf.data(), want, 0.01);
        if (!n) {
            if (g_q.drained()) break;
            if (!g_q.eof() && !g_quit) { logf("the input ran dry at %.2f s: buffering", g_clock.now()); g_clock.set_stalled(true); }
            continue;
        }
        eq.timed(buf.data(), n);
        const int v = g_volume_milli.load();
        if (v != 1000)
            for (size_t i = 0; i < n * 2; i++) buf[i] = (int16_t) ((int32_t) buf[i] * v / 1000);
        const size_t lost = sink.write(buf.data(), n);
        if (lost) g_dropped += lost;
        if (!sink.is_open()) g_dev_ok = false;
        written += n;
        g_written = written;
        if (sink.stuck()) {
            g_clock.set_stalled(true);
            g_clock.set_back((double) (written - sink.unheard()) / kRate);
            if (!sink.mend()) g_dev_ok = false;
        }
    }
    /* the last of it is heard before the end */
    while (!g_quit && g_clock.now() * kRate < (double) written) sleep_s(0.005);
    if (!g_quit) sink.drain();
    sink.close();   /* the device first: an input left open would stay busy for the next player */
    g_out_done = true;
}

/* ---------- decoding ---------- */
#include "mixdown.inc"
class Resampler {
public:
    ~Resampler() { if (swr_) swr_free(&swr_); }
    /* false: quit */
    bool put(const float *lr, int n, int rate) {
        if (rate != rate_) {
            if (swr_ && !flush()) return false;
            if (swr_) swr_free(&swr_);
            AVChannelLayout st = AV_CHANNEL_LAYOUT_STEREO;
            if (swr_alloc_set_opts2(&swr_, &st, AV_SAMPLE_FMT_S16, kRate, &st, AV_SAMPLE_FMT_FLT, rate, 0, nullptr) < 0 || swr_init(swr_) < 0) {
                logf("resampler: cannot convert %d Hz", rate);
                if (swr_) swr_free(&swr_);
                rate_ = 0;
                return true;
            }
            rate_ = rate;
        }
        if (!swr_) return true;
        return convert((const uint8_t *) lr, n);
    }
    /* what the resampler still holds */
    bool flush() { return swr_ ? convert(nullptr, 0) : true; }
    unsigned long long frames_out() const { return out_frames_; }
    /* the first n frames at 48 kHz are thrown away (a seek): everything is decoded and resampled as ever, so the
     * frames after them are the very ones a player without it gets */
    void skip(unsigned long long n) { skip_ = n; }
    unsigned long long to_skip() const { return skip_; }

private:
    bool convert(const uint8_t *in, int n) {
        const int max = swr_get_out_samples(swr_, n) + 16;
        if (max <= 0) return true;
        out_.resize((size_t) max * 2);
        uint8_t *o = (uint8_t *) out_.data();
        const uint8_t *i = in;
        const int got = swr_convert(swr_, &o, max, in ? &i : nullptr, n);
        if (got <= 0) return true;
        out_frames_ += (unsigned long long) got;
        const size_t drop = (size_t) std::min<unsigned long long>(skip_, (unsigned long long) got);
        skip_ -= drop;
        if (drop == (size_t) got) return !g_quit;
        return g_q.push(out_.data() + 2 * drop, (size_t) got - drop);
    }
    SwrContext *swr_ = nullptr;
    int rate_ = 0;
    std::vector<int16_t> out_;
    unsigned long long out_frames_ = 0, skip_ = 0;
};

void start_ticks();

/* the input is not usable: why, as an error code */
void fail_input(const std::string &what) {
    if (g_quit) return;   /* told to end: whatever the input was, it is no error */
    if (g_in.total() == 0) fail("input", kExitInput, "empty input");
    else if (g_in.too_big()) fail("decode", kExitDecode, "the MP4 index (moov) is more than 64 MiB after its start");
    else if (g_in.looks_like_audio() && g_in.eof()) fail("input", kExitInput, "the input ended before any sound (" + what + ")");
    else fail("decode", kExitDecode, "no FLAC or AAC stream found (" + what + ")");
}

std::string averr(int rc) { char e[128]; av_strerror(rc, e, sizeof e); return e; }

/* demuxes and decodes stdin into the queue; any failure is set with fail() */
void decode() {
    av_log_set_level(AV_LOG_ERROR);
    /* FFmpeg's plain C routines only, for every decoder and resampler opened from here on: on x86-64 this FFmpeg has
     * no SIMD routines anyway (built without x86 assembly), on arm64 (the tests on the Mac, task T1) it has NEON ones,
     * whose sums differ. So the sound is the same on both, and sample for sample tidal-video's (which opens its sound
     * the same way). */
    av_force_cpu_flags(0);
    AVFormatContext *fc = avformat_alloc_context();
    const int iosz = 64 * 1024;
    AVIOContext *io = avio_alloc_context((unsigned char *) av_malloc(iosz), iosz, 0, nullptr, read_cb, nullptr, seek_cb);
    if (!fc || !io) { fail("internal", kExitDecode, "out of memory"); return; }
    io->seekable = 0;   /* a pipe: a seek back within what Input holds is served all the same */
    fc->pb = io;
    fc->flags |= AVFMT_FLAG_CUSTOM_IO;
    fc->probesize = 1 << 20;
    int rc = avformat_open_input(&fc, nullptr, nullptr, nullptr);   /* frees fc on failure */
    AVCodecContext *ctx = nullptr;
    AVStream *st = nullptr;
    if (rc < 0) { fail_input(averr(rc)); goto out; }
    {
        /* FLAC's STREAMINFO and MP4's index say the rate and channels: open is told at once, before any sound has
         * to come (the stream analysis would wait for seconds of it). ADTS says them only in its frames. */
        bool known = fc->nb_streams > 0;
        for (unsigned i = 0; i < fc->nb_streams; i++)
            if (fc->streams[i]->codecpar->sample_rate <= 0 || fc->streams[i]->codecpar->ch_layout.nb_channels <= 0) known = false;
        if (!known && (rc = avformat_find_stream_info(fc, nullptr)) < 0) logf("stream info: %s", averr(rc).c_str());
    }
    {
        const int si = av_find_best_stream(fc, AVMEDIA_TYPE_AUDIO, -1, -1, nullptr, 0);
        st = si >= 0 ? fc->streams[si] : nullptr;
    }
    if (!st) { fail_input("no sound in it"); goto out; }
    {
        /* the header is read; an MP4 whose first sound lies behind (its index came last) keeps what is held */
        const AVIndexEntry *first = avformat_index_get_entry(st, 0);
        g_in.release(!(first && first->pos < avio_tell(fc->pb)));
    }
    if (st->codecpar->codec_id != AV_CODEC_ID_FLAC && st->codecpar->codec_id != AV_CODEC_ID_AAC) {
        fail("decode", kExitDecode, fmt("the sound is %s: only FLAC and AAC play here", avcodec_get_name(st->codecpar->codec_id)));
        goto out;
    }
    {
        const AVCodecParameters *cp = st->codecpar;
        const int rate = cp->sample_rate, chans = cp->ch_layout.nb_channels;
        if (rate < 8000 || rate > 384000 || chans < 1 || chans > 8) { fail_input(fmt("%d Hz, %d channels", rate, chans)); goto out; }
        double dur = -1;   /* ADTS says no length (FFmpeg's guess from the first bytes' bit rate is no use) */
        if (!strcmp(fc->iformat->name, "aac")) {}
        else if (fc->duration != AV_NOPTS_VALUE && fc->duration > 0) dur = fc->duration / (double) AV_TIME_BASE;
        else if (st->duration != AV_NOPTS_VALUE && st->duration > 0) dur = st->duration * av_q2d(st->time_base);
        const char *codec = cp->codec_id == AV_CODEC_ID_FLAC ? "flac" : "aac";
        logf("%s (%s), %d Hz, %d channels, %.3f s", codec, fc->iformat->name, rate, chans, dur);
        event(fmt("{\"ev\":\"open\",\"codec\":\"%s\",\"rate\":%d,\"channels\":%d,\"duration\":%s}", codec, rate, chans,
                  dur >= 0 ? fmt("%.3f", dur).c_str() : "null"));
        start_ticks();
        const AVCodec *dec = avcodec_find_decoder(cp->codec_id);
        ctx = dec ? avcodec_alloc_context3(dec) : nullptr;
        if (!ctx || avcodec_parameters_to_context(ctx, cp) < 0 || avcodec_open2(ctx, dec, nullptr) < 0) {
            fail("decode", kExitDecode, fmt("the %s decoder does not open", codec));
            goto out;
        }
        ctx->pkt_timebase = st->time_base;
    }
    {
        AVPacket *pkt = av_packet_alloc();
        AVFrame *fr = av_frame_alloc();
        Resampler rs;
        rs.skip(g_start_frames);
        std::vector<float> lr;
        unsigned long long frames = 0, errors = 0;
        bool more = true;
        auto drain = [&]() -> bool {
            for (;;) {
                const int r = avcodec_receive_frame(ctx, fr);
                if (r == AVERROR(EAGAIN) || r == AVERROR_EOF) return true;
                if (r < 0) { if (++errors <= 5) logf("decode: %s", averr(r).c_str()); return true; }
                if (fr->nb_samples > 0 && fr->sample_rate >= 8000 && fr->sample_rate <= 384000) {
                    to_stereo(fr, &lr);
                    apply_gain(&lr);
                    frames++;
                    if (!rs.put(lr.data(), fr->nb_samples, fr->sample_rate)) { av_frame_unref(fr); return false; }
                }
                av_frame_unref(fr);
            }
        };
        while (more && !g_quit && pkt && fr) {
            rc = av_read_frame(fc, pkt);
            if (rc < 0) {
                if (rc != AVERROR_EOF) logf("read: %s", averr(rc).c_str());
                break;
            }
            if (pkt->stream_index == st->index && pkt->size > 0) {
                const int r = avcodec_send_packet(ctx, pkt);
                if (r < 0 && r != AVERROR(EAGAIN)) { if (++errors <= 5) logf("decode: %s", averr(r).c_str()); }
                more = drain();
            }
            av_packet_unref(pkt);
        }
        if (more && !g_quit) {
            avcodec_send_packet(ctx, nullptr);
            more = drain() && rs.flush();
        }
        logf("decoded %llu frames (%llu errors), %llu frames at 48 kHz", frames, errors, rs.frames_out());
        if (g_start_frames && rs.to_skip())
            logf("the start position %.3f s is past the end (%.3f s): nothing to play", (double) g_start_frames / kRate, (double) rs.frames_out() / kRate);
        if (!g_quit && frames == 0) fail_input(errors ? "nothing decoded" : "no sound frames");
        av_frame_free(&fr);
        av_packet_free(&pkt);
    }
out:
    if (ctx) avcodec_free_context(&ctx);
    if (fc) avformat_close_input(&fc);
    if (io) { av_freep(&io->buffer); avio_context_free(&io); }
}

/* ---------- control ---------- */
/* one command; anything else is ignored */
void command(const std::string &line) {
    if (line == "pause") g_clock.set_paused(true);
    else if (line == "resume") g_clock.set_paused(false);
    else if (line == "quit") { g_quit = true; g_q.wake(); }
    else if (!line.compare(0, 7, "volume ")) {
        const char *a = line.c_str() + 7;
        char *end = nullptr;
        const double v = strtod(a, &end);
        if (end == a || *end || v != v) { logf("control: %s: not a volume", line.c_str()); return; }
        g_volume_milli = (int) lrint((v < 0 ? 0 : v > 1 ? 1 : v) * 1000);
    } else if (!line.compare(0, 3, "eq ")) {
        if (!set_eq(line.c_str() + 3)) { logf("control: %s: not an equalizer", line.c_str()); return; }
    } else { logf("control: ignored a line of %zu bytes", line.size()); return; }
    logf("control: %s", line.c_str());
}

void control_thread() {
    /* read(2), not stdio: a FILE locked in fgets would hold exit()'s flush of every stream (tvh-player) */
    std::string buf;
    bool skipping = false;   /* inside a line too long to be a command */
    char chunk[512];
    while (!g_quit) {
        struct pollfd p = {3, POLLIN, 0};
        const int pr = poll(&p, 1, 200);
        if (pr < 0 && errno != EINTR) break;
        if (pr <= 0) continue;
        const ssize_t n = read(3, chunk, sizeof chunk);
        if (n < 0 && (errno == EINTR || errno == EAGAIN)) continue;
        if (n <= 0) { if (!g_quit) logf("control: fd 3 closed: quitting"); g_quit = true; g_q.wake(); return; }
        buf.append(chunk, (size_t) n);
        size_t i;
        while ((i = buf.find('\n')) != std::string::npos) {
            std::string line = buf.substr(0, i);
            buf.erase(0, i + 1);
            if (skipping) { skipping = false; continue; }
            if (!line.empty() && line[line.size() - 1] == '\r') line.erase(line.size() - 1);
            command(line);
        }
        if (buf.size() > 4096) { buf.clear(); skipping = true; }
    }
}

/* ---------- ticks ---------- */
std::atomic<bool> g_ticks_stop(false);
const char *state() {
    if (g_clock.started() && g_clock.paused()) return "paused";
    if (!g_clock.started() || g_clock.stalled() || !g_dev_ok) return "buffering";
    return "playing";
}
void tick_thread() {
    double next = mono() + 0.5;
    while (!g_ticks_stop && !g_quit) {
        const double d = next - mono();
        if (d > 0) { sleep_s(std::min(d, 0.05)); continue; }
        next += 0.5;
        if (next < mono()) next = mono() + 0.5;   /* held up for a while (a slow machine): no burst */
        const double pos = std::min(g_clock.now(), (double) g_written.load() / kRate);
        event(fmt("{\"ev\":\"tick\",\"pos\":%.3f,\"state\":\"%s\",\"buffered\":%.2f,\"dropped\":%llu%s}",
                  pos < 0 ? 0 : pos, state(), (double) g_q.frames() / kRate, g_dropped.load(), sound_fields().c_str()));
    }
}
std::thread g_ticker;
void start_ticks() { if (!g_ticker.joinable()) g_ticker = std::thread(tick_thread); }
void stop_ticks() { g_ticks_stop = true; if (g_ticker.joinable()) g_ticker.join(); }

/* told to end: 2.5 s at most, then gone however far it got (tvh-player: a player not ended after 6 s in the car was
 * killed by the service) */
void watchdog() {
    while (!g_quit) sleep_s(0.05);
    for (int i = 0; i < 44; i++) { if (g_out_done) return; sleep_s(0.05); }
    logf("still closing the sound device after 2.2 s: exiting now");
    fflush(stderr);
    _exit(kExitOk);
}

void on_term(int) { g_quit = true; }

/* As root: becomes MGU_RUN_AS (a name or a number) with MGU_GROUPS (tvh-player's, with a missing group logged and
 * exit codes); refuses to stay root. Not root: plays as it is. 0, or the exit code to end with. */
int drop_root() {
    const char *who = getenv("MGU_RUN_AS");
    if (getuid() != 0 && geteuid() != 0) {
        if (who && *who) logf("not root: running as uid %u (MGU_RUN_AS=%s not needed)", (unsigned) getuid(), who);
        return 0;
    }
    if (!who || !*who) { logf("refusing to run as root: MGU_RUN_AS is not set"); return kExitRoot; }
    uid_t uid;
    gid_t gid;
    char *end = nullptr;
    const unsigned long num = strtoul(who, &end, 10);
    if (*who >= '0' && *who <= '9' && end && !*end) { uid = (uid_t) num; gid = (gid_t) num; }
    else {
        struct passwd *pw = getpwnam(who);
        if (!pw) { logf("MGU_RUN_AS: no user %s", who); return kExitEnv; }
        uid = pw->pw_uid; gid = pw->pw_gid;
    }
    if (uid == 0) { logf("refusing to run as root: MGU_RUN_AS=%s is root", who); return kExitRoot; }
    const char *groups = getenv("MGU_GROUPS");
    std::string list = groups ? groups : "mgu_alsa,audio";
    std::vector<gid_t> gs;
    size_t at = 0;
    while (at <= list.size()) {
        size_t comma = list.find(',', at);
        if (comma == std::string::npos) comma = list.size();
        const std::string g = list.substr(at, comma - at);
        at = comma + 1;
        if (g.empty()) continue;
        struct group *gr = getgrnam(g.c_str());
        if (gr) gs.push_back(gr->gr_gid);
        else logf("MGU_GROUPS: no group %s here: skipped", g.c_str());
    }
    if (setgroups(gs.size(), gs.empty() ? nullptr : gs.data()) != 0 || setgid(gid) != 0 || setuid(uid) != 0) {
        logf("refusing to run as root: cannot become %s: %s", who, strerror(errno));
        return kExitRoot;
    }
    if (getuid() == 0 || geteuid() == 0 || getgid() == 0 || getegid() == 0 || setuid(0) == 0) {
        logf("refusing to run as root: still root after becoming %s", who);
        return kExitRoot;
    }
    logf("running as uid %u gid %u with %zu groups", (unsigned) uid, (unsigned) gid, gs.size());
    return 0;
}

/* --version: what is inside, and whether this unit has libasound (opened at run time, never linked) */
int print_version() {
    std::string dec;
    if (avcodec_find_decoder(AV_CODEC_ID_FLAC)) dec += " flac";
    if (avcodec_find_decoder(AV_CODEC_ID_AAC)) dec += " aac";
    void *h = dlopen(kAlsaLib, RTLD_NOW);
    printf("tidal-player %s (FFmpeg %s, swresample %u; decoders:%s; %s %s)\n", TIDAL_PLAYER_VERSION, av_version_info(),
           swresample_version(), dec.c_str(), kAlsaLib, h ? "found" : "not found");
    if (h) dlclose(h);
    return 0;
}

/* ends the process: the error (if any) as the last event, then its exit code */
[[noreturn]] void finish(int code) {
    fflush(stdout);
    fflush(stderr);
    _exit(code);
}

}  // namespace

int main(int argc, char **argv) {
    if (argc > 1 && !strcmp(argv[1], "--version")) return print_version();
    /* first of all: no longer root (before the environment is used, a file opened or a byte read) */
    if (const int rc = drop_root()) {
        event(fmt("{\"ev\":\"error\",\"code\":\"internal\",\"message\":\"%s\"}",
                  rc == kExitRoot ? "refusing to run as root" : "MGU_RUN_AS is not a user"));
        finish(rc);
    }
    signal(SIGPIPE, SIG_IGN);
    /* no SA_RESTART: a wait for input returns, and the player ends */
    struct sigaction sa;
    memset(&sa, 0, sizeof sa);
    sa.sa_handler = on_term;
    sigaction(SIGTERM, &sa, nullptr);
    sigaction(SIGINT, &sa, nullptr);
    if (!parse_audio(getenv("MGU_AUDIO"), &g_target)) {
        logf("MGU_AUDIO not understood: %s (alsa:<device>, null or wav:<path>)", getenv("MGU_AUDIO"));
        event(fmt("{\"ev\":\"error\",\"code\":\"internal\",\"message\":\"MGU_AUDIO not understood: %s\"}", js(getenv("MGU_AUDIO")).c_str()));
        finish(kExitEnv);
    }
    if (const char *pb = getenv("MGU_PREBUFFER_MS")) {
        char *end = nullptr;
        const long ms = strtol(pb, &end, 10);
        if (*pb && !*end && ms >= 0 && ms <= 10000) g_pre = std::min(ms / 1000.0, kQueueS - 0.5);
        else logf("MGU_PREBUFFER_MS %s not understood: %.0f ms", pb, g_pre * 1000);
    }
    if (const char *sm = getenv("MGU_START_MS")) {
        char *end = nullptr;
        errno = 0;
        const long long ms = strtoll(sm, &end, 10);
        if (*sm && !*end && errno == 0 && ms >= 0) {
            g_start_frames = (unsigned long long) std::min(ms, kStartMaxMs) * (kRate / 1000);
            g_clock.set_origin((double) g_start_frames / kRate);
            g_written = g_start_frames;
            if (ms > 0) logf("starting at %.3f s: the sound before it is thrown away", (double) g_start_frames / kRate);
        } else logf("MGU_START_MS %s not understood: starting at 0", sm);
    }
    read_gain();
    read_eq();
    std::thread(watchdog).detach();
    if (fcntl(3, F_GETFD) != -1) std::thread(control_thread).detach();   /* still in poll at the end: _exit ends it */
    std::thread out(output_thread);
    decode();
    g_q.end();
    if (failed()) { g_quit = true; g_q.wake(); }
    out.join();
    stop_ticks();
    if (failed()) {
        std::string code, msg;
        int ex;
        { std::lock_guard<std::mutex> l(g_err_mu); code = g_err_code; msg = g_err_msg; ex = g_err_exit; }
        event(fmt("{\"ev\":\"error\",\"code\":\"%s\",\"message\":\"%s\"}", code.c_str(), js(msg).c_str()));
        finish(ex);
    }
    if (g_quit) { logf("quit"); finish(kExitOk); }   /* told to end: neither end nor error */
    event("{\"ev\":\"end\"}");
    finish(kExitOk);
}
