'use strict';
/**
 * A7: the parts of tools/live-check.js that can be tested without the real TIDAL: what the first bytes of a
 * download say (FLAC, or MP4 with its index before or after the audio), the QR code in the terminal, the
 * scrubbing of recorded fixtures, and the whole flow against the fake TIDAL.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, run } = require('./lib/t');
const F = require('./fakes/fake_tidal');
const L = require('../tools/live-check');

function box(type, payload) {
    const p = payload || Buffer.alloc(0);
    const h = Buffer.alloc(8);
    h.writeUInt32BE(8 + p.length, 0);
    h.write(type, 4, 'latin1');
    return Buffer.concat([h, p]);
}
/** a box whose header says it is bigger than what we have (the download was cut at 256 KiB) */
function bigBoxHead(type, size) {
    const h = Buffer.alloc(8);
    h.writeUInt32BE(size, 0);
    h.write(type, 4, 'latin1');
    return Buffer.concat([h, Buffer.alloc(100)]);
}

test('containerOf: FLAC, MP4, or unknown', () => {
    assert.strictEqual(L.containerOf(Buffer.from('fLaC\u0000\u0000\u0000"')), 'flac');
    assert.strictEqual(L.containerOf(box('ftyp', Buffer.from('M4A isom'))), 'mp4');
    assert.strictEqual(L.containerOf(Buffer.from('<html>')), 'unknown');
    assert.strictEqual(L.containerOf(Buffer.alloc(0)), 'unknown');
});

test('mp4Layout: the index (moov) before the audio (mdat)', () => {
    const buf = Buffer.concat([box('ftyp', Buffer.from('M4A isom')), box('moov', box('trak')), bigBoxHead('mdat', 5000000)]);
    const l = L.mp4Layout(buf);
    assert.deepStrictEqual(l.boxes, ['ftyp', 'moov', 'mdat']);
    assert.strictEqual(l.moovBeforeMdat, true);
    assert.strictEqual(l.fragmented, false);
});

test('mp4Layout: the audio first and the index at the end', () => {
    const buf = Buffer.concat([box('ftyp', Buffer.from('M4A isom')), box('free'), bigBoxHead('mdat', 9000000)]);
    const l = L.mp4Layout(buf);
    assert.deepStrictEqual(l.boxes, ['ftyp', 'free', 'mdat']);
    assert.strictEqual(l.moovBeforeMdat, false);
});

test('mp4Layout: fragmented MP4 (moov with mvex, then moof/mdat pairs)', () => {
    const buf = Buffer.concat([box('ftyp', Buffer.from('iso6')), box('moov', Buffer.concat([box('trak'), box('mvex')])), box('sidx'), box('moof'), box('mdat', Buffer.alloc(10)), box('moof')]);
    const l = L.mp4Layout(buf);
    assert.strictEqual(l.moovBeforeMdat, true);
    assert.strictEqual(l.fragmented, true);
    assert.deepStrictEqual(l.boxes, ['ftyp', 'moov', 'sidx', 'moof', 'mdat', 'moof']);
});

test('mp4Layout: neither box within the bytes we have is unknown (null); garbage does not throw', () => {
    assert.strictEqual(L.mp4Layout(Buffer.concat([box('ftyp'), bigBoxHead('free', 9000000)])).moovBeforeMdat, null);
    const junk = Buffer.alloc(300);
    for (let i = 0; i < junk.length; i++) junk[i] = (i * 37) % 256;
    assert.doesNotThrow(() => L.mp4Layout(junk));
    const sixtyFour = Buffer.concat([Buffer.from([0, 0, 0, 1]), Buffer.from('mdat'), Buffer.from([0, 0, 0, 0, 0, 0, 0, 16])]);
    assert.deepStrictEqual(L.mp4Layout(Buffer.concat([box('ftyp'), sixtyFour])).boxes, ['ftyp', 'mdat']);
});

test('qrLines draws two module rows per line with a quiet zone, from qrcode.js\'s interface', () => {
    const fakeQr = () => ({ addData() {}, make() {}, getModuleCount: () => 2, isDark: (r, c) => r === c });
    const lines = L.qrLines('https://link.tidal.com/ABCDE', fakeQr, 1);
    // 2 modules + 1 quiet module each side = 4 rows -> 2 lines, 4 columns
    // light is a full block, dark is blank; the upper half block is light above dark
    assert.deepStrictEqual(lines, ['█▀██', '██▄█']);
    assert.strictEqual(L.qrLines('x', null), null);
});

test('qrLines: all dark is blank, all light is full blocks (works on a dark terminal)', () => {
    const allDark = () => ({ addData() {}, make() {}, getModuleCount: () => 2, isDark: () => true });
    const lines = L.qrLines('x', allDark, 0);
    assert.deepStrictEqual(lines, ['  ']);
    const allLight = () => ({ addData() {}, make() {}, getModuleCount: () => 2, isDark: () => false });
    assert.deepStrictEqual(L.qrLines('x', allLight, 0), ['██']);
});

test('scrub removes tokens, account fields, emails and stream addresses from recordings', () => {
    const raw = {
        access_token: 'eyJabc', refresh_token: 'r', user: { userId: 987654321, email: 'someone@example.com', username: 'me', countryCode: 'RO' },
        sessionId: 's-1', items: [{ item: { id: 5, title: 'Song by a@b.co', url: 'http://www.tidal.com/track/5' } }],
        urls: ['https://sp-pr-fa.audio.tidal.com/mediatracks/abc/0.flac?token=xyz'], securityToken: null, deviceCode: 'dc',
    };
    const s = L.scrub(raw);
    const text = JSON.stringify(s);
    assert.ok(!/eyJabc|someone@|"me"|s-1|xyz|987654321|"dc"/.test(text), text);
    assert.strictEqual(s.user.countryCode, 'RO');
    assert.strictEqual(s.items[0].item.id, 5);
    assert.strictEqual(s.items[0].item.url, 'http://www.tidal.com/track/5');
    assert.strictEqual(s.urls[0], 'https://stream.example.invalid/track');
    assert.strictEqual(s.securityToken, null);
    assert.strictEqual(raw.access_token, 'eyJabc', 'the original is not changed');
});

test('dnsFromResolvConf takes the IPv4 name servers, with a fallback', () => {
    assert.deepStrictEqual(L.dnsFromResolvConf('# x\nnameserver 192.168.65.7\nnameserver fe80::1\nnameserver 10.0.0.1\nsearch lan\n'), ['192.168.65.7', '10.0.0.1']);
    assert.deepStrictEqual(L.dnsFromResolvConf(''), ['1.1.1.1']);
});

test('the whole check against the fake TIDAL: login, ten favourites, the HIGH stream address only (F0: no LOSSLESS asked), 256 KiB of it, fixtures', () =>
    F.createFakeTidal({ loginInterval: 1 }).then((fake) => {
        const dir = F.tmpDir('live-check');
        fake.files['77777703.flac'] = Buffer.concat([Buffer.from('fLaC'), Buffer.alloc(300 * 1024, 7)]);
        fake.files['77777703.m4a'] = Buffer.concat([box('ftyp', Buffer.from('M4A isom')), box('moov', box('trak')), bigBoxHead('mdat', 400 * 1024), Buffer.alloc(300 * 1024)]);
        const out = [];
        const approveSoon = setTimeout(() => fake.approve(), 300);
        return L.main({
            state: dir, record: true, baseUrls: fake.baseUrls, dns: ['192.0.2.53'], quiet: true,
            print: (s) => out.push(String(s)), qrcode: null, pollMs: 100,
        }).then((report) => {
            clearTimeout(approveSoon);
            const text = out.join('\n');
            assert.ok(/https:\/\/link\.tidal\.com\//.test(text), 'the link is printed');
            assert.strictEqual(report.loggedIn, true);
            assert.strictEqual(report.favorites.length, 7, 'up to ten: all seven of the fake');
            assert.deepStrictEqual(Object.keys(report.streams), ['HIGH']);
            assert.strictEqual(report.streams.HIGH.bytes, 256 * 1024);
            // F4: the module asks playbackinfopostpaywall for the address; urlpostpaywall: its recording and L5's look for replay gain in it
            assert.deepStrictEqual(fake.log.filter((e) => /urlpostpaywall/.test(e.path)).map((e) => e.query.audioquality), ['HIGH', 'HIGH'], 'the recording, and L5\'s look for replay gain in it');
            assert.deepStrictEqual(fake.log.filter((e) => /playbackinfopostpaywall/.test(e.path)).map((e) => e.query.audioquality), ['HIGH', 'HIGH'], 'the address (the module), and L5\'s replay gain');
            assert.strictEqual(report.streams.HIGH.container, 'mp4');
            assert.strictEqual(report.streams.HIGH.moovBeforeMdat, true);
            assert.ok(/moov.*before.*mdat/i.test(text), text);
            const fx = fs.readdirSync(path.join(dir, 'fixtures')).sort();
            ['favorites_tracks.json', 'urlpostpaywall_HIGH.json'].forEach((f) => assert.ok(fx.indexOf(f) >= 0, fx.join(',')));
            assert.strictEqual(fx.indexOf('urlpostpaywall_LOSSLESS.json'), -1, fx.join(','));
            const all = fx.map((f) => fs.readFileSync(path.join(dir, 'fixtures', f), 'utf8')).join('\n');
            assert.ok(!/fake-access|fake-refresh|192837465/.test(all), 'scrubbed');
            assert.ok(fs.existsSync(path.join(dir, 'session.json')));
            const ranges = fake.log.filter((e) => /^\/files\//.test(e.path)).map((e) => e.headers.range);
            assert.deepStrictEqual(ranges, ['bytes=0-262143']);
        }).then(() => fake.close(), (e) => { clearTimeout(approveSoon); return fake.close().then(() => { throw e; }); });   // a failed assert closes the fake too (else the file never ends)
    }), { timeout: 30000 });

/* ---------- L5 (Q5, phase 5): lyrics, track radio, replay gain: read-only probes ---------- */
// TIDAL's shapes (tidalapi media.py Lyrics, Track.get_track_radio; playbackinfopostpaywall), made up, no real lyrics
const LYRICS_TIMED = { trackId: 77777703, lyricsProvider: 'SomeProvider', providerCommontrackId: '1', providerLyricsId: '2',
    lyrics: 'One more time\nWe are gonna celebrate\n\nOh yeah', subtitles: '[00:12.34] One more time\n[00:15.00] We are gonna celebrate\n[01:02.5]\n[1:03.00] Oh yeah', isRightToLeft: false };
const LYRICS_PLAIN = { trackId: 17927864, lyricsProvider: 'SomeProvider', lyrics: 'Line one\nLine two', subtitles: null, isRightToLeft: false };
const BTS = (o) => Buffer.from(JSON.stringify(Object.assign({ mimeType: 'audio/mp4', codecs: 'mp4a.40.2', encryptionType: 'NONE',
    urls: ['https://sp-pr-fa.audio.tidal.com/mediatracks/abc/0.mp4?token=secret-token-xyz'] }, o || {}))).toString('base64');
const PLAYBACKINFO = { trackId: 77777703, assetPresentation: 'FULL', audioMode: 'STEREO', audioQuality: 'HIGH', manifestMimeType: 'application/vnd.tidal.bts',
    manifestHash: 'h', manifest: BTS(), albumReplayGain: -9.1, albumPeakAmplitude: 0.999969, trackReplayGain: -9.6, trackPeakAmplitude: 0.988, streamingSessionId: 'sess-1' };

test('L5 lyricsFacts: timed lines (LRC subtitles) and plain text are told apart and counted; the provider named', () => {
    const t = L.lyricsFacts(LYRICS_TIMED);
    assert.strictEqual(t.timed, true);
    assert.strictEqual(t.timedLines, 4, 'every [mm:ss.xx] line, the empty one too');
    assert.strictEqual(t.firstMs, 12340);
    assert.strictEqual(t.lastMs, 63000);
    assert.strictEqual(t.plain, true);
    assert.strictEqual(t.plainLines, 4);
    assert.strictEqual(t.provider, 'SomeProvider');
    assert.strictEqual(t.rightToLeft, false);
    const p = L.lyricsFacts(LYRICS_PLAIN);
    assert.strictEqual(p.timed, false); assert.strictEqual(p.timedLines, 0); assert.strictEqual(p.plain, true); assert.strictEqual(p.firstMs, null);
    const none = L.lyricsFacts({ lyrics: '', subtitles: '' });
    assert.strictEqual(none.timed, false); assert.strictEqual(none.plain, false);
    assert.doesNotThrow(() => L.lyricsFacts(null));
    assert.strictEqual(L.lyricsFacts('garbage').plain, false);
});

test('L5 parseLrcTimes: [mm:ss.xx], [mm:ss.xxx], [m:ss] and [mm:ss] in ms; other lines left out', () => {
    assert.deepStrictEqual(L.parseLrcTimes('[00:12.34] a\n[01:02.5]\n[1:03.00] b\n[00:07.123]c\n[02:00] d\nno time\n[ar: someone]'), [12340, 62500, 63000, 7123, 120000]);
    assert.deepStrictEqual(L.parseLrcTimes(null), []);
});

test('L5 radioFacts: how many tracks TIDAL\'s track radio gives, whether they are tracks and whether the seed comes first', () => {
    const f = L.radioFacts({ limit: 10, offset: 0, totalNumberOfItems: 100, items: [{ id: 5, title: 'A', duration: 100, streamReady: true }, { id: 6, title: 'B', duration: 90, streamReady: false }] }, 5);
    assert.deepStrictEqual(f, { count: 2, total: 100, tracks: true, seedFirst: true, streamable: 1 });
    assert.strictEqual(L.radioFacts({ items: [] }, 5).count, 0);
    assert.strictEqual(L.radioFacts(null, 5).count, 0);
});

test('L5 gainFacts: the replay-gain and peak fields there are, as numbers; absent ones null', () => {
    assert.deepStrictEqual(L.gainFacts(PLAYBACKINFO), { trackReplayGain: -9.6, trackPeakAmplitude: 0.988, albumReplayGain: -9.1, albumPeakAmplitude: 0.999969, replayGain: null, peak: null,
        present: ['trackReplayGain', 'trackPeakAmplitude', 'albumReplayGain', 'albumPeakAmplitude'] });
    const t = L.gainFacts({ id: 1, replayGain: -9.6, peak: 0.99 });
    assert.deepStrictEqual(t.present, ['replayGain', 'peak']);
    assert.deepStrictEqual(L.gainFacts({}).present, []);
    assert.deepStrictEqual(L.gainFacts(null).present, []);
});

test('L5 probeOutcome: 404 is "none", 401 / 403 / not-available is "refused", anything else its code', () => {
    const err = (code, status) => Object.assign(new Error('x'), { code: code, status: status });
    assert.strictEqual(L.probeOutcome(err('not-found', 404)), 'none');
    assert.strictEqual(L.probeOutcome(err('tidal-error', 403)), 'refused');
    assert.strictEqual(L.probeOutcome(err('tidal-error', 401)), 'refused');
    assert.strictEqual(L.probeOutcome(err('not-available', 401)), 'refused');
    assert.strictEqual(L.probeOutcome(err('rate-limited', 429)), 'rate-limited');
    assert.strictEqual(L.probeOutcome(err('tidal-error', 500)), 'tidal-error');
});

test('L5 scrub: a playbackinfo manifest keeps its format but loses its stream address; the session id goes', () => {
    const s = L.scrub(PLAYBACKINFO);
    const text = JSON.stringify(s);
    assert.ok(!/secret-token-xyz|sp-pr-fa|sess-1/.test(text), text);
    const m = JSON.parse(Buffer.from(s.manifest, 'base64').toString('utf8'));
    assert.strictEqual(m.codecs, 'mp4a.40.2');
    assert.strictEqual(m.encryptionType, 'NONE');
    assert.deepStrictEqual(m.urls, ['https://stream.example.invalid/track']);
    assert.strictEqual(s.trackReplayGain, -9.6);
    assert.strictEqual(L.scrub({ manifest: Buffer.from('<MPD>https://x/?token=1</MPD>').toString('base64') }).manifest, 'redacted (not a BTS manifest)');
    assert.strictEqual(L.scrub({ manifest: 'not base64 json' }).manifest, 'redacted (not a BTS manifest)');
});

test('L5 the whole check against the fake TIDAL: lyrics (timed, plain, none), track radio, the track mix, replay gain; read-only; fixtures scrubbed', () =>
    F.createFakeTidal({ loginInterval: 1 }).then((fake) => {
        const dir = F.tmpDir('live-check-l5');
        fake.files['77777703.m4a'] = Buffer.concat([box('ftyp', Buffer.from('M4A isom')), box('moov', box('trak')), bigBoxHead('mdat', 400 * 1024), Buffer.alloc(300 * 1024)]);
        fake.lyrics[77777703] = LYRICS_TIMED;
        fake.lyrics[17927864] = LYRICS_PLAIN;
        fake.radio[77777703] = [77777703, 17927864, 17927865];
        // F4: the module plays from this answer's manifest now: its address is the fake's file (the token still to be scrubbed)
        fake.playbackInfo[77777703] = { HIGH: Object.assign({}, PLAYBACKINFO, { manifest: BTS({ urls: [fake.fileUrl('77777703.m4a') + '?token=secret-token-xyz'] }) }) };
        const out = [];
        const approveSoon = setTimeout(() => fake.approve(), 300);
        return L.main({
            state: dir, record: true, baseUrls: fake.baseUrls, dns: ['192.0.2.53'], quiet: true,
            print: (s) => out.push(String(s)), qrcode: null, pollMs: 100,
        }).then((report) => {
            clearTimeout(approveSoon);
            const text = out.join('\n');
            const l5 = report.phase5;
            assert.ok(l5, 'a phase-5 report');
            assert.strictEqual(l5.trackId, 77777703, 'the first playable favourite');
            const lyr = l5.lyrics.filter((x) => x.trackId === 77777703)[0];
            assert.strictEqual(lyr.outcome, 'ok'); assert.strictEqual(lyr.timed, true); assert.strictEqual(lyr.timedLines, 4);
            const plain = l5.lyrics.filter((x) => x.trackId === 17927864)[0];
            assert.strictEqual(plain.outcome, 'ok'); assert.strictEqual(plain.timed, false); assert.strictEqual(plain.plain, true);
            assert.ok(l5.lyrics.some((x) => x.outcome === 'none'), 'a track without lyrics: 404, "none"');
            assert.strictEqual(l5.radio.outcome, 'ok'); assert.strictEqual(l5.radio.count, 3); assert.strictEqual(l5.radio.seedFirst, true);
            assert.strictEqual(l5.trackMix.outcome, 'none', 'the fake\'s 77777703 has no TRACK_MIX');
            assert.deepStrictEqual(l5.gain.playbackinfo.present, ['trackReplayGain', 'trackPeakAmplitude', 'albumReplayGain', 'albumPeakAmplitude']);
            assert.ok(/lyrics/i.test(text) && /radio/i.test(text) && /replay gain/i.test(text), text);
            // read-only: nothing but GETs to the API (the login and the token are the auth server's)
            const writes = fake.log.filter((e) => /^\/api\//.test(e.path) && e.method !== 'GET');
            assert.deepStrictEqual(writes, []);
            assert.ok(fake.log.some((e) => /\/tracks\/77777703\/radio$/.test(e.path)), 'tracks/<id>/radio asked');
            assert.ok(fake.log.some((e) => /\/tracks\/77777703\/playbackinfopostpaywall$/.test(e.path) && e.query.audioquality === 'HIGH'), 'playbackinfo HIGH asked');
            const fx = fs.readdirSync(path.join(dir, 'fixtures')).sort();
            ['lyrics_77777703.json', 'lyrics_17927864.json', 'track_radio.json', 'playbackinfo_HIGH.json', 'track.json'].forEach((f) => assert.ok(fx.indexOf(f) >= 0, f + ' in ' + fx.join(',')));
            const all = fx.map((f) => fs.readFileSync(path.join(dir, 'fixtures', f), 'utf8')).join('\n');
            assert.ok(!/fake-access|fake-refresh|192837465|secret-token-xyz|sess-1/.test(all), 'scrubbed');
        }).then(() => fake.close(), (e) => { clearTimeout(approveSoon); return fake.close().then(() => { throw e; }); });
    }), { timeout: 30000 });

test('L5 the track mix: a track with TRACK_MIX in its mixes is probed as a mix (pages/mix), the radio\'s fallback', () =>
    F.createFakeTidal({ loginInterval: 1 }).then((fake) => {
        const dir = F.tmpDir('live-check-l5b');
        // the first playable favourite becomes 17927864, which carries a TRACK_MIX in the fake catalogue
        fake.data.favoriteTracks = [17927864];
        fake.data.mixes.push({ id: '0019e8d1f3b56a5b0fa2bb86a4b0c1', title: 'One More Time Mix', subTitle: 'Daft Punk', mixType: 'TRACK_MIX' });
        fake.data.mixTracks['0019e8d1f3b56a5b0fa2bb86a4b0c1'] = [17927864, 17927865];
        fake.files['17927864.m4a'] = Buffer.concat([box('ftyp', Buffer.from('M4A isom')), box('moov', box('trak')), bigBoxHead('mdat', 400 * 1024), Buffer.alloc(300 * 1024)]);
        const approveSoon = setTimeout(() => fake.approve(), 300);
        return L.main({ state: dir, record: false, baseUrls: fake.baseUrls, dns: ['192.0.2.53'], quiet: true, print: () => {}, qrcode: null, pollMs: 100 }).then((report) => {
            clearTimeout(approveSoon);
            const m = report.phase5.trackMix;
            assert.strictEqual(m.outcome, 'ok');
            assert.strictEqual(m.mixId, '0019e8d1f3b56a5b0fa2bb86a4b0c1');
            assert.strictEqual(m.count, 2);
            assert.strictEqual(report.phase5.radio.outcome, 'none', 'no radio in the fake for it: 404');
            assert.deepStrictEqual(report.phase5.gain.track.present, ['replayGain', 'peak'], 'the track object\'s own replayGain and peak');
        }).then(() => fake.close(), (e) => { clearTimeout(approveSoon); return fake.close().then(() => { throw e; }); });
    }), { timeout: 30000 });

test('contract 7: the read-only questions (orders, artist lists, own playlists, the ETag, v2 folders and mixes, moods and genres), scrubbed; whose a playlist is worked out before', () =>
    F.createFakeTidal({ loginInterval: 1 }).then((fake) => {
        const dir = F.tmpDir('live-check-c7'), d = fake.data;
        d.favoriteTracks = [17927864];
        d.playlists[0].creator = { id: d.userId, name: 'Jane Doe', picture: null };
        d.savedMixes = [d.mixes[0]];
        d.folders = [{ id: 'aaaaaaaa-0000-4000-8000-000000000001', name: 'Trips', playlists: [d.playlists[1].uuid] }];
        d.artistRadio = { 8847: [17927864] }; d.artistMix = { 8847: '00fedcba9876543210fedcba987654' };
        d.artistAlbums = { 8847: { ALBUMS: [17927863], EPSANDSINGLES: [58990485] } };
        d.pages = { moods: { title: 'Moods', rows: [{ modules: [{ type: 'PAGE_LINKS', title: 'Moods', pagedList: { items: [{ title: 'Party', icon: 'x', apiPath: 'pages/mood_party', imageId: null }] } }] }] },
            mood_party: { title: 'Party', rows: [{ modules: [{ type: 'PLAYLIST_LIST', title: 'Playlists', pagedList: { items: [d.playlists[1]] } }] }] } };
        // the page has three of its five playlists, "show more" four; one playlist in a folder the listing leaves out
        const party = d.pages.mood_party.rows[0].modules[0];
        party.pagedList.totalNumberOfItems = 5;
        party.showMore = { title: 'Secret title', apiPath: 'pages/more_party' };
        const other = Object.assign({}, d.playlists[1], { uuid: 'dddddddd-7777-4888-9999-cccccccccccc', type: 'ARTIST' });
        d.pages.more_party = { title: 'All', rows: [{ modules: [{ type: 'PLAYLIST_LIST', title: 'All', pagedList: { totalNumberOfItems: 5, items: [d.playlists[1], other, other, other] } }] }] };
        d.folderPlaylists = [other];
        d.folders[0].playlists.push(other.uuid);
        d.folders.push({ id: 'aaaaaaaa-0000-4000-8000-000000000002', name: 'Trips inside', parent: d.folders[0].id, playlists: [] });
        fake.files['17927864.m4a'] = Buffer.concat([box('ftyp', Buffer.from('M4A isom')), box('moov', box('trak')), bigBoxHead('mdat', 400 * 1024), Buffer.alloc(300 * 1024)]);
        const out = [], approveSoon = setTimeout(() => fake.approve(), 300);
        return L.main({ state: dir, record: true, baseUrls: fake.baseUrls, dns: ['192.0.2.53'], quiet: true, print: (s) => out.push(String(s)), qrcode: null, pollMs: 100 }).then((report) => {
            clearTimeout(approveSoon);
            const c = report.contract7, by = (n) => c.checks.filter((x) => x.name === n)[0];
            ['favorites_tracks_NAME', 'favorites_albums_RELEASE_DATE', 'favorites_artists_NAME', 'favorites_videos_ARTIST', 'artist_radio', 'artist_mix', 'artist_albums', 'artist_eps', 'own_playlists', 'playlist', 'v2_mixes',
                'v2_folders', 'v2_playlists', 'page_moods', 'page_moods_link'].forEach((n) => assert.strictEqual((by(n) || {}).outcome, 'ok', n + ': ' + JSON.stringify(by(n))));
            assert.strictEqual(by('album_similar').outcome, 'none', 'a 404 is an answer too');
            assert.strictEqual(by('page_genre_page').outcome, 'none');
            assert.strictEqual(c.etag, true);
            assert.strictEqual(c.folders, 1);
            assert.deepStrictEqual(c.showMore, { outcome: 'ok', here: 1, hereTotal: 5, there: 4, thereTotal: 5 });
            assert.deepStrictEqual(c.inFolders, { folders: 1, nested: 1, playlists: 2, listed: 1, missing: 1, each: [{ count: 2, playlists: 2, folders: 1, total: 3 }, { count: 0, playlists: 0, folders: 0, total: 0 }] });
            assert.deepStrictEqual(c.listing, { count: d.playlists.length, total: d.playlists.length, words: { USER_CREATED: 1, USER_FAVORITE: 1 }, types: { USER: 1, EDITORIAL: 1 } });
            assert.ok(out.indexOf('  of the 2 playlists in folders the account\'s listing has 1, and leaves out 1') >= 0, out.join('\n'));
            assert.ok(out.indexOf('  folder 1: its own count 2; 2 playlists and 1 folder(s) came, TIDAL counts 3') >= 0, out.join('\n'));
            assert.ok(!/Secret title|more_party|Trips|dddddddd/.test(out.join('\n')), 'counts only');
            assert.deepStrictEqual(by('page_moods').modules, ['PAGE_LINKS "Moods": 1']);
            assert.deepStrictEqual(fake.log.filter((e) => /^\/api\//.test(e.path) && e.method !== 'GET'), [], 'nothing written');
            const read = (n) => fs.readFileSync(path.join(dir, 'fixtures', n + '.json'), 'utf8');
            assert.deepStrictEqual(JSON.parse(read('own_playlists')).items.map((x) => [x.own, x.creator.id, x.creator.name]), [[true, 0, 'redacted']]);
            const all = fs.readdirSync(path.join(dir, 'fixtures')).map((f) => fs.readFileSync(path.join(dir, 'fixtures', f), 'utf8')).join('\n') + out.join('\n');
            assert.ok(!/fake-access|192837465|Jane Doe/.test(all), 'scrubbed');
            assert.ok(all.indexOf(JSON.stringify(fake.etagOf(d.playlists[0].uuid)).slice(1, -1)) < 0, 'only that there is an ETag');
        }).then(() => fake.close(), (e) => { clearTimeout(approveSoon); return fake.close().then(() => { throw e; }); });
    }), { timeout: 30000 });

test('contract 7: a list of folders that never ends is given up, not asked for on and on', () =>
    F.createFakeTidal({ loginInterval: 1 }).then((fake) => {
        const dir = F.tmpDir('live-check-end'), FOLDERS = /playlists\/folders$/, approveSoon = setTimeout(() => fake.approve(), 300);
        for (let i = 0; i < 300; i++) fake.fault({ path: FOLDERS, status: 200, body: { items: [], totalNumberOfItems: 9, cursor: 'c' + i } });
        return L.main({ state: dir, baseUrls: fake.baseUrls, dns: ['192.0.2.53'], quiet: true, print: () => {}, qrcode: null, pollMs: 100 }).then(() => {
            const n = fake.log.filter((e) => FOLDERS.test(e.path)).length;
            assert.ok(n < 60, n + ' questions');
        }).then(() => { clearTimeout(approveSoon); return fake.close(); }, (e) => { clearTimeout(approveSoon); return fake.close().then(() => { throw e; }); });
    }), { timeout: 30000 });

run();
