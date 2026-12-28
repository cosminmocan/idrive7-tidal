'use strict';
/**
 * cmocan_tidal - a personal TIDAL player for the BMW iDrive 7 head unit (MGU), on the idrive7-apps kit.
 *
 * The app is a screen for the cmocan-tidal service (native/cmocan-tidal, a root tool started by the first
 * connection to its socket): the service talks to TIDAL and plays the music; the app shows the login QR code, the
 * library, lists and now playing, routes the sound (source 287) to the speakers and follows the steering wheel.
 * The wiring is in tidal.js; this file hands it the kit. CMOCAN_TIDAL_SOCK overrides the socket (tests, preview).
 */
const mgu = require('./kit/mgu');
const { setImage } = require('./kit/record');
const { Canvas } = require('./kit/canvas');
const parked = require('./kit/parked');
const renderd = require('./kit/renderd');
const fonts = require('./kit/fonts');
const i18n = require('./kit/i18n');
const { HMI7, HMI8 } = require('./kit/display');
const decodeJpeg = require('./jpeg');
const { createApp } = require('./tidal');
const { useGlyphs } = require('./text');

useGlyphs((cp) => fonts.covers('cjk', cp));

mgu.run({
    start(ctx) {
        createApp(ctx, {
            socketPath: process.env.CMOCAN_TIDAL_SOCK || '/run/cmocan-tidal.sock',
            parked: parked.watch(ctx, ctx.log),
            setImage: setImage,
            decodeJpeg: decodeJpeg,
            useWords: i18n.use,             // the kit's header, bar and settings in the app's language
            Canvas: Canvas,                 // pixels, for the card on the instrument cluster (cluster.js)
            // a video's picture (mgu-render/1); left: the HMI's back column on that screen, px (the kit keeps it see-through)
            video: { setVideo: renderd.setVideo, videoOp: renderd.videoOp,
                left: (scr) => (scr && scr.w === HMI8.screen.w && scr.h === HMI8.screen.h ? HMI8.left : HMI7.left) },
        });
        return Promise.resolve();
    },
});
