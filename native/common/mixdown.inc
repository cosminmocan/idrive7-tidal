// SPDX-License-Identifier: GPL-3.0-or-later
/* mixdown.inc - any channel layout down to stereo float.
 * Shared by native/tidal-player and native/tidal-video, and included in the middle of their player.cpp: inside the
 * unnamed namespace, after the system headers and what it uses. A change here is one to both: run both test suites. */
/* the mix-down weights of one input channel into left and right (tvh-player) */
void weights(AVChannel c, float *l, float *r) {
    const float k = 0.7071f;
    switch (c) {
    case AV_CHAN_FRONT_LEFT: case AV_CHAN_FRONT_LEFT_OF_CENTER: case AV_CHAN_WIDE_LEFT: *l = 1; *r = 0; break;
    case AV_CHAN_FRONT_RIGHT: case AV_CHAN_FRONT_RIGHT_OF_CENTER: case AV_CHAN_WIDE_RIGHT: *l = 0; *r = 1; break;
    case AV_CHAN_FRONT_CENTER: *l = *r = k; break;
    case AV_CHAN_LOW_FREQUENCY: case AV_CHAN_LOW_FREQUENCY_2: *l = *r = 0; break;
    case AV_CHAN_BACK_LEFT: case AV_CHAN_SIDE_LEFT: *l = k; *r = 0; break;
    case AV_CHAN_BACK_RIGHT: case AV_CHAN_SIDE_RIGHT: *l = 0; *r = k; break;
    default: *l = *r = 0.5f; break;
    }
}

/* a decoded frame -> interleaved stereo float; mono on both channels, more than two mixed down (tvh-player) */
void to_stereo(const AVFrame *f, std::vector<float> *out) {
    const int n = f->nb_samples, ch = f->ch_layout.nb_channels > 0 ? f->ch_layout.nb_channels : 1;
    std::vector<float> wl((size_t) ch), wr((size_t) ch);
    if (ch == 1) { wl[0] = wr[0] = 1; }
    else if (ch == 2) { wl[0] = 1; wr[0] = 0; wl[1] = 0; wr[1] = 1; }
    else {
        float sl = 0;
        for (int c = 0; c < ch; c++) {
            weights(av_channel_layout_channel_from_index(&f->ch_layout, (unsigned) c), &wl[(size_t) c], &wr[(size_t) c]);
            sl += wl[(size_t) c];
        }
        const float norm = sl > 1 ? 1.0f / sqrtf(sl) : 1.0f;
        for (int c = 0; c < ch; c++) { wl[(size_t) c] *= norm; wr[(size_t) c] *= norm; }
    }
    out->resize((size_t) n * 2);
    const bool planar = av_sample_fmt_is_planar((AVSampleFormat) f->format) != 0;
    for (int i = 0; i < n; i++) {
        float L = 0, R = 0;
        for (int c = 0; c < ch; c++) {
            const int plane = planar ? c : 0, at = planar ? i : i * ch + c;
            const uint8_t *d = f->extended_data[plane];
            float x;
            switch (f->format) {
            case AV_SAMPLE_FMT_FLTP: case AV_SAMPLE_FMT_FLT: x = ((const float *) d)[at]; break;
            case AV_SAMPLE_FMT_S16P: case AV_SAMPLE_FMT_S16: x = ((const int16_t *) d)[at] / 32768.0f; break;
            case AV_SAMPLE_FMT_S32P: case AV_SAMPLE_FMT_S32: x = (float) (((const int32_t *) d)[at] / 2147483648.0); break;
            default: x = 0; break;
            }
            L += x * wl[(size_t) c]; R += x * wr[(size_t) c];
        }
        (*out)[(size_t) i * 2] = L; (*out)[(size_t) i * 2 + 1] = R;
    }
}

/* stereo float at the input's rate -> 48 kHz stereo S16 -> the queue */
