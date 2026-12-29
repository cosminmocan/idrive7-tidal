// SPDX-License-Identifier: GPL-3.0-or-later
/* fail.inc - the one error a player ends with: the first one set wins.
 * Shared by native/tidal-player and native/tidal-video, and included in the middle of their player.cpp: inside the
 * unnamed namespace, after the system headers and what it uses. A change here is one to both: run both test suites. */
std::mutex g_err_mu;
bool g_failed = false;
std::string g_err_code, g_err_msg;
int g_err_exit = 0;
void fail(const char *code, int exit_code, const std::string &msg) {
    std::lock_guard<std::mutex> l(g_err_mu);
    if (g_failed) return;
    g_failed = true;
    g_err_code = code; g_err_msg = msg; g_err_exit = exit_code;
    logf("error %s: %s", code, msg.c_str());
}
bool failed() { std::lock_guard<std::mutex> l(g_err_mu); return g_failed; }
