'use strict';
/**
 * desktop-drive.js - use the emulator from a script: the page in a headless Chromium (no npm packages, no X server),
 * the mouse, the wheel and the keys as a person has them, the service's status, and pictures of the 1920 x 720 screen.
 *
 *   node tools/desktop-drive.js [desktop.js' options] [--attach] '<step>' '<step>' ...     (or the steps on stdin, one a line)
 *
 * It starts its own desktop (a free port, no window; the fake TIDAL unless --real), does the steps in order and ends
 * everything. --attach: the one `make desktop` runs already, which it leaves running. Steps (x, y in screen pixels):
 *   tap X Y              a finger                     hold X Y [MS]        a finger held still (700)
 *   drag X Y X2 Y2 [MS]  a finger moved               turn N               the knob, N steps (minus: left)
 *   press                the knob pressed             long                 the knob's long press
 *   push N|E|S|W         the knob pushed              key NAME             a key of the page (Backspace, h, o ...)
 *   wait PATH=VALUE [S]  until the service's status has it (wait player.state=playing; wait login=logged-in); 30 s
 *   status [PATH]        prints it                    approve              the fake TIDAL approves the login code
 *   settle               until the app sends no new frame for 0.4 s (3 s at most: a playing screen never rests)
 *   sleep MS             shot FILE.png                the screen as shown, 1920 x 720
 *
 *   const { openDrive } = require('./tools/desktop-drive');
 *   const d = await openDrive({ config }) or openDrive({ url, sock });  await d.tap(300, 200); await d.shot('a.png'); await d.close();
 */
const cp = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const desktop = require('./desktop');

const W = 1920, H = 720, SHOT_S = 20;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- Chromium's DevTools protocol over its pipe (fd 3 and 4, messages ended by NUL) ---------- */

async function openPage(url) {
    const bin = desktop.findBrowser();
    if (!bin) throw new Error('no Chromium or Chrome (Arch: sudo pacman -S chromium; or BROWSER_BIN=<path>)');
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tidal-drive-'));
    // (WebGL without a GPU: SwiftShader)
    const args = ['--headless=new', '--remote-debugging-pipe', '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--mute-audio',
        '--disable-dev-shm-usage', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--window-size=' + W + ',' + H, 'about:blank'];
    if (process.getuid && process.getuid() === 0) args.unshift('--no-sandbox');
    const child = cp.spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
    let err = '', buf = '', n = 0, ended = null;
    const waiting = new Map(), errors = [];
    child.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    const die = (why) => { ended = ended || new Error(why); waiting.forEach((w) => w.reject(ended)); waiting.clear(); };
    child.on('error', (e) => die('the browser did not start: ' + e.message));
    child.on('exit', (code, sig) => die('the browser ended (' + (sig || code) + '): ' + err));
    child.stdio[3].on('error', () => {});
    child.stdio[4].setEncoding('utf8');
    child.stdio[4].on('data', (d) => {
        buf += d;
        for (let i; (i = buf.indexOf('\0')) >= 0;) {
            const m = JSON.parse(buf.slice(0, i));
            buf = buf.slice(i + 1);
            if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception ? m.params.exceptionDetails.exception.description : m.params.exceptionDetails.text);
            const w = waiting.get(m.id);
            if (!w) continue;
            waiting.delete(m.id);
            if (m.error) w.reject(new Error(w.method + ': ' + m.error.message)); else w.resolve(m.result);
        }
    });
    let session = null;
    const send = (method, params) => new Promise((resolve, reject) => {
        if (ended) { reject(ended); return; }
        waiting.set(++n, { method: method, resolve: resolve, reject: reject });
        child.stdio[3].write(JSON.stringify(Object.assign({ id: n, method: method, params: params || {} }, session ? { sessionId: session } : {})) + '\0');
    });
    const close = async () => {
        if (child.exitCode === null && child.signalCode === null && child.pid) {
            const gone = new Promise((r) => child.once('exit', r));
            child.kill('SIGTERM');
            const t = setTimeout(() => child.kill('SIGKILL'), 3000);
            await gone;
            clearTimeout(t);
        }
        for (let i = 0; ; i++) { try { fs.rmSync(profile, { recursive: true, force: true }); break; } catch (e) { if (i > 10) break; await sleep(100); } }
    };
    try {
        const t = await send('Target.createTarget', { url: 'about:blank' });
        session = (await send('Target.attachToTarget', { targetId: t.targetId, flatten: true })).sessionId;
        await send('Runtime.enable');
        await send('Page.enable');
        await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
        await send('Page.navigate', { url: url });
    } catch (e) { await close(); throw e; }
    const evaluate = async (js) => {
        const r = await send('Runtime.evaluate', { expression: js, returnByValue: true, awaitPromise: true });
        if (r.exceptionDetails) throw new Error('in the page: ' + (r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails.text));
        return r.result.value;
    };
    return { send: send, evaluate: evaluate, close: close, errors: errors, pid: child.pid };
}

/** one request on the service's socket (docs/PROTOCOL.md section 1) */
function ask(sock, req) {
    return new Promise((resolve, reject) => {
        const c = net.connect(sock);
        let buf = '';
        c.setEncoding('utf8');
        c.setTimeout(10000, () => c.destroy(new Error('the service does not answer')));
        c.on('connect', () => c.write(JSON.stringify(Object.assign({ id: 1 }, req)) + '\n'));
        c.on('data', (d) => { buf += d; const i = buf.indexOf('\n'); if (i >= 0) { c.destroy(); resolve(JSON.parse(buf.slice(0, i))); } });
        c.on('error', reject);
    });
}
const at = (o, p) => (p ? p.split('.').reduce((v, k) => (v === null || v === undefined ? undefined : v[k]), o) : o);

/* ---------- a person at the screen ---------- */

const KEYS = { Enter: ['Enter', 13], Backspace: ['Backspace', 8], ArrowUp: ['ArrowUp', 38], ArrowRight: ['ArrowRight', 39], ArrowDown: ['ArrowDown', 40], ArrowLeft: ['ArrowLeft', 37] };
const PUSH = { N: 'ArrowUp', E: 'ArrowRight', S: 'ArrowDown', W: 'ArrowLeft' };

/** o: { config } (startDesktop's: its own desktop) or { url, sock } (one that runs) */
async function openDrive(o) {
    const own = o.url ? null : await desktop.startDesktop(o.config || {});
    const sock = own ? own.sock : o.sock;
    let page;
    try { page = await openPage((own ? own.url : o.url) + '?screen'); } catch (e) { if (own) await own.stop(); throw e; }
    let capture = Promise.resolve();
    const mouse = (type, x, y, extra) => page.send('Input.dispatchMouseEvent', Object.assign({ type: type, x: x, y: y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 }, extra));
    const keyEvent = (type, name) => {
        const k = KEYS[name] || [name, name.toUpperCase().charCodeAt(0)];
        return page.send('Input.dispatchKeyEvent', { type: type, key: k[0], code: KEYS[name] ? k[0] : 'Key' + name.toUpperCase(), windowsVirtualKeyCode: k[1] });
    };
    const d = {
        desktop: own, page: page, sock: sock,
        async hold(x, y, ms) { await mouse('mousePressed', x, y); await sleep(ms === undefined ? 700 : ms); await mouse('mouseReleased', x, y); },
        tap: (x, y) => d.hold(x, y, 60),
        async drag(x, y, x2, y2, ms) {
            const steps = 12;
            await mouse('mousePressed', x, y);
            for (let i = 1; i <= steps; i++) { await sleep((ms || 240) / steps); await mouse('mouseMoved', Math.round(x + (x2 - x) * i / steps), Math.round(y + (y2 - y) * i / steps)); }
            await mouse('mouseReleased', x2, y2);
        },
        async key(name, ms) { await keyEvent('rawKeyDown', name); await sleep(ms || 60); await keyEvent('keyUp', name); },
        // (each step by itself, as the car sends them)
        async turn(n) { for (let i = 0; i < Math.abs(n); i++) { await d.key(n > 0 ? ']' : '['); await sleep(30); } },
        press: () => d.key('Enter'),
        long: () => d.key('l', 200),
        push: (to) => { if (!PUSH[to]) throw new Error('push N, E, S or W'); return d.key(PUSH[to]); },
        status: () => ask(sock, { cmd: 'status' }).then((r) => { if (!r.ok) throw new Error('status: ' + r.error); return r.state; }),
        /** until ok(status) (a function), or what the path has is the value */
        async wait(want, value, seconds) {
            const ok = typeof want === 'function' ? want : (s) => String(at(s, want)) === String(value);
            const until = Date.now() + (seconds || 30) * 1000;
            for (;;) {
                const s = await d.status();
                if (ok(s)) return s;
                if (Date.now() > until) throw new Error('still not ' + (typeof want === 'function' ? want : want + '=' + value + ' (it is ' + JSON.stringify(at(s, want)) + ')'));
                await sleep(100);
            }
        },
        state: () => page.evaluate('window.emu ? window.emu.state() : null'),
        async settle(quiet, most) {
            const end = Date.now() + (most || 3000);
            let n = -1, since = Date.now();
            while (Date.now() < end) {
                const f = (await d.state()).frames;
                if (f !== n) { n = f; since = Date.now(); } else if (Date.now() - since >= (quiet || 400)) return true;
                await sleep(50);
            }
            return false;
        },
        /** the screen (or a part of it: { x, y, width, height }) as a PNG; in `file` when given */
        async shot(file, part) {
            // one at a time, a late one waited for too: two pictures taken at once can show parts of each other
            const before = capture;
            const job = (async () => {
                await before;
                return page.send('Page.captureScreenshot', { format: 'png', clip: Object.assign({ x: 0, y: 0, width: W, height: H, scale: 1 }, part) });
            })();
            capture = job.catch(() => {});
            let timer = null;
            const late = new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('no picture of the screen in ' + SHOT_S + ' s: the page hardly repaints (computer too busy?)')), SHOT_S * 1000); });
            const r = await Promise.race([job, late]).finally(() => clearTimeout(timer));
            const png = Buffer.from(r.data, 'base64');
            if (file) { fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true }); fs.writeFileSync(file, png); }
            return png;
        },
        approve() { if (!own || !own.fake) throw new Error('approve: only its own fake TIDAL'); own.fake.approve(); },
        async close() { await page.close(); if (own) await own.stop(); },
    };
    try {
        for (const end = Date.now() + 30000; ;) {
            const s = await d.state();
            if (s && s.shown && s.renderer && s.frames) break;
            if (Date.now() > end) throw new Error('the app is not on the page: ' + JSON.stringify(s) + ' ' + page.errors.join('\n'));
            await sleep(100);
        }
        await d.settle();
    } catch (e) { await d.close(); throw e; }
    return d;
}

/* ---------- the command ---------- */

async function step(d, line, print) {
    const w = line.trim().split(/\s+/), n = w.slice(1).map(Number), cmd = w[0];
    const nums = (count) => { if (n.length < count || n.slice(0, count).some((x) => !isFinite(x))) throw new Error('"' + line + '": ' + count + ' numbers wanted'); };
    switch (cmd) {
    case 'tap': nums(2); return d.tap(n[0], n[1]);
    case 'hold': nums(2); return d.hold(n[0], n[1], n[2]);
    case 'drag': nums(4); return d.drag(n[0], n[1], n[2], n[3], n[4]);
    case 'turn': nums(1); return d.turn(n[0]);
    case 'press': return d.press();
    case 'long': return d.long();
    case 'push': return d.push(w[1]);
    case 'key': return d.key(w[1]);
    case 'settle': return d.settle();
    case 'sleep': nums(1); return sleep(n[0]);
    case 'approve': return d.approve();
    case 'wait': {
        const m = /^wait\s+([\w.]+)=(.*?)(?:\s+(\d+))?$/.exec(line.trim());
        if (!m) throw new Error('"' + line + '": wait PATH=VALUE [SECONDS]');
        return d.wait(m[1], m[2], Number(m[3]) || 30);
    }
    case 'status': return d.status().then((s) => print(JSON.stringify(at(s, w[1]), null, 2)));
    case 'shot': if (!w[1]) throw new Error('shot FILE.png'); return d.shot(w[1]).then(() => print(w[1]));
    default: throw new Error('unknown step "' + line + '"');
    }
}

/** this file's own first comment: the steps are described there only */
function help() {
    const text = fs.readFileSync(__filename, 'utf8');
    return text.slice(text.indexOf('/**') + 4, text.indexOf('\n */')).replace(/^ \* ?/gm, '');
}

async function main(argv) {
    const print = (l) => process.stdout.write(l + '\n');
    if (argv.indexOf('--help') >= 0 || argv.indexOf('-h') >= 0) { print(help()); return; }
    const opts = [], steps = [];
    let attach = false;
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--attach') attach = true;
        else if (/^--(players|audio|port)$/.test(argv[i])) opts.push(argv[i], argv[++i]);
        else (/^--/.test(argv[i]) ? opts : steps).push(argv[i]);
    }
    let o;
    if (attach) {
        let run;
        try { run = JSON.parse(fs.readFileSync(desktop.RUNNING, 'utf8')); process.kill(run.pid, 0); } catch (e) { throw new Error('--attach: no `make desktop` is running', { cause: e }); }
        o = { url: run.url, sock: run.sock };
    } else {
        const c = desktop.parseArgs(opts);
        if (opts.indexOf('--port') < 0) c.port = 0;
        if (opts.indexOf('--audio') < 0) c.audio = 'null';
        o = { config: Object.assign(c, { print: (l) => process.stderr.write(l + '\n'), onExit: (why) => { process.stderr.write(why + '\n'); process.exit(1); } }) };
    }
    const d = await openDrive(o);
    let closing = null;
    const close = () => closing || (closing = d.close());
    ['SIGINT', 'SIGTERM'].forEach((s) => process.on(s, () => close().then(() => process.exit(1))));
    try {
        if (steps.length) for (const s of steps) await step(d, s, print);
        else {
            // the steps come one a line, each done before the next: another program can look at a picture and decide
            let chain = Promise.resolve();
            await new Promise((resolve, reject) => {
                const lines = require('readline').createInterface({ input: process.stdin });
                lines.on('line', (l) => { if (l.trim() && l[0] !== '#') chain = chain.then(() => step(d, l, print)).then(() => print('ok')); chain.catch(reject); });
                lines.on('close', () => chain.then(resolve, reject));
            });
        }
    } finally { await close(); }
}

module.exports = { openDrive: openDrive };
if (require.main === module) main(process.argv.slice(2)).then(() => process.exit(0), (e) => { process.stderr.write('desktop-drive: ' + e.message + '\n'); process.exit(1); });
