// SPDX-License-Identifier: GPL-3.0-or-later
/* pcm_queue.inc - the queue of decoded sound (48 kHz stereo S16) between the decoder and the output thread.
 * Shared by native/tidal-player and native/tidal-video, and included in the middle of their player.cpp: inside the
 * unnamed namespace, after the system headers and what it uses. A change here is one to both: run both test suites. */
class PcmQueue {
public:
    explicit PcmQueue(size_t frames) : cap_(frames), ring_(frames * 2) {}
    /* waits for room; false: quit */
    bool push(const int16_t *s, size_t n) {
        while (n > 0) {
            std::unique_lock<std::mutex> l(mu_);
            if (!cv_.wait_for(l, std::chrono::milliseconds(100), [&] { return len_ < cap_ || g_quit.load(); })) continue;
            if (g_quit) return false;
            const size_t k = std::min(n, cap_ - len_);
            for (size_t i = 0; i < k; i++) {
                const size_t at = ((head_ + len_ + i) % cap_) * 2;
                ring_[at] = s[2 * i]; ring_[at + 1] = s[2 * i + 1];
            }
            len_ += k; s += 2 * k; n -= k;
            l.unlock();
            cv_.notify_all();
        }
        return true;
    }
    /* up to max frames into dst, waiting at most wait_s for any; the number taken */
    size_t pop(int16_t *dst, size_t max, double wait_s) {
        std::unique_lock<std::mutex> l(mu_);
        cv_.wait_for(l, std::chrono::microseconds((long long) (wait_s * 1e6)), [&] { return len_ > 0 || eof_ || g_quit.load(); });
        const size_t k = std::min(max, len_);
        for (size_t i = 0; i < k; i++) {
            const size_t at = ((head_ + i) % cap_) * 2;
            dst[2 * i] = ring_[at]; dst[2 * i + 1] = ring_[at + 1];
        }
        head_ = (head_ + k) % cap_;
        len_ -= k;
        l.unlock();
        if (k) cv_.notify_all();
        return k;
    }
    void end() { { std::lock_guard<std::mutex> l(mu_); eof_ = true; } cv_.notify_all(); }
    void wake() { cv_.notify_all(); }
    bool drained() { std::lock_guard<std::mutex> l(mu_); return eof_ && len_ == 0; }
    bool eof() { std::lock_guard<std::mutex> l(mu_); return eof_; }
    size_t frames() { std::lock_guard<std::mutex> l(mu_); return len_; }

private:
    std::mutex mu_;
    std::condition_variable cv_;
    size_t cap_, head_ = 0, len_ = 0;
    std::vector<int16_t> ring_;
    bool eof_ = false;
};
