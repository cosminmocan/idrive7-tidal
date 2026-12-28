// SPDX-License-Identifier: GPL-3.0-or-later
/* log.inc - exit codes, the log line, events on stdout, small helpers, the quit flag (PLAYER: the program's name).
 * Shared by native/tidal-player and native/tidal-video, and included in the middle of their player.cpp: inside the
 * unnamed namespace, after the system headers and what it uses. A change here is one to both: run both test suites. */
/* exit codes (docs/PROTOCOL.md) */
enum { kExitOk = 0, kExitEnv = 2, kExitRoot = 3, kExitInput = 4, kExitDecode = 5, kExitAudio = 6 };

/* ---------- log and events ---------- */
void logf(const char *fmt, ...) {
    char buf[1024];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    fprintf(stderr, PLAYER ": %s\n", buf);
}

std::mutex g_out_mu;
void event(const std::string &json) {
    std::lock_guard<std::mutex> l(g_out_mu);
    fprintf(stdout, "MGU %s\n", json.c_str());
    fflush(stdout);
}
/* s as the body of a JSON string: ASCII only (what FFmpeg and libc say is ASCII; anything else becomes ?) */
std::string js(const std::string &s) {
    std::string o;
    for (unsigned char c : s) {
        if (c == '"' || c == '\\') { o += '\\'; o += (char) c; }
        else if (c < 0x20 || c >= 0x7f) o += c == '\n' || c == '\t' ? ' ' : '?';
        else o += (char) c;
    }
    return o;
}
std::string fmt(const char *f, ...) {
    char buf[2048];
    va_list ap;
    va_start(ap, f);
    vsnprintf(buf, sizeof buf, f, ap);
    va_end(ap);
    return buf;
}

double mono() {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return ts.tv_sec + ts.tv_nsec / 1e9;
}
void sleep_s(double s) {
    if (s <= 0) return;
    struct timespec ts;
    ts.tv_sec = (time_t) s;
    ts.tv_nsec = (long) ((s - ts.tv_sec) * 1e9);
    nanosleep(&ts, nullptr);
}

std::atomic<bool> g_quit(false);
