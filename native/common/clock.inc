// SPDX-License-Identifier: GPL-3.0-or-later
/* clock.inc - the clock: positions in seconds; stands before the start, while paused and while the input is dry.
 * Shared by native/tidal-player and native/tidal-video, and included in the middle of their player.cpp: inside the
 * unnamed namespace, after the system headers and what it uses. A change here is one to both: run both test suites. */
class Clock {
public:
    double now() {
        std::lock_guard<std::mutex> l(mu_);
        return running_locked() ? base_ + (mono() - t0_) : base_;
    }
    bool started() { std::lock_guard<std::mutex> l(mu_); return started_; }
    bool paused() { std::lock_guard<std::mutex> l(mu_); return paused_; }
    bool stalled() { std::lock_guard<std::mutex> l(mu_); return stalled_; }
    /* where playing starts: before start() */
    void set_origin(double s) { std::lock_guard<std::mutex> l(mu_); if (!started_) base_ = s; }
    void start() {
        std::lock_guard<std::mutex> l(mu_);
        if (started_) return;
        started_ = true;
        t0_ = mono();
    }
    void set_paused(bool p) { set(&paused_, p); }
    void set_stalled(bool s) { set(&stalled_, s); }
    /* while it stands: back to what was really played, when it had run ahead of the sound */
    void set_back(double s) { std::lock_guard<std::mutex> l(mu_); if (!running_locked() && s < base_) base_ = s; }

private:
    bool running_locked() const { return started_ && !paused_ && !stalled_; }
    void set(bool *flag, bool v) {
        std::lock_guard<std::mutex> l(mu_);
        if (*flag == v) return;
        if (running_locked()) base_ += mono() - t0_;   /* freeze where it is */
        *flag = v;
        if (running_locked()) t0_ = mono();
    }
    std::mutex mu_;
    bool started_ = false, paused_ = false, stalled_ = false;
    double base_ = 0, t0_ = 0;
};
Clock g_clock;
