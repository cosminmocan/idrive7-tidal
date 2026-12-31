'use strict';
/**
 * The JavaScript rules (make lint). Three groups:
 *   ours      apps/, native/, tests/, tools/: ESLint's recommended rules
 *   copies    others' files kept as they came (the kit, the QR and JPEG code, aurelmarius' modules): real mistakes only
 *   the car   everything that ships: nothing Node 8.9.4 does not have
 */
const js = require('@eslint/js');
const globals = require('globals');
const n = require('eslint-plugin-n');

const CAR = { version: '8.9.4' };
const COPIES = ['kit/**/*.js', 'apps/cmocan_tidal/{qrcode,jpeg,car_audio,cluster_render_client}.js'];
const MISTAKES = ['no-undef', 'no-dupe-keys', 'no-dupe-args', 'no-const-assign', 'no-func-assign', 'no-unreachable', 'no-unsafe-finally', 'use-isnan', 'valid-typeof'];

module.exports = [
    // broken on purpose; pages for a browser, with modules
    { ignores: ['**/node_modules/**', '**/build/**', '**/dist/**', 'preview/**', 'reference/**', 'oap-sdk/**', 'tests/fixtures/**', 'docs/**', 'kit/emu/**'] },
    { files: ['**/*.js'], languageOptions: { ecmaVersion: 2018, sourceType: 'commonjs', globals: globals.node }, linterOptions: { reportUnusedDisableDirectives: 'off' } },
    Object.assign({}, js.configs.recommended, { files: ['**/*.js'], ignores: COPIES }),
    // Node 8 has no `catch {`: the name has to be there, used or not
    { files: ['**/*.js'], ignores: COPIES, rules: { 'no-unused-vars': ['error', { caughtErrors: 'none' }] } },
    { files: COPIES, rules: MISTAKES.reduce((o, r) => { o[r] = 'error'; return o; }, {}) },
    // they also run in a browser
    { files: ['apps/cmocan_tidal/{qrcode,jpeg}.js'], languageOptions: { globals: { window: 'readonly', XMLHttpRequest: 'readonly', define: 'readonly' } } },
    { files: ['apps/**/*.js', 'native/**/*.js', 'kit/runtime/**/*.js'], plugins: { n: n }, rules: {
        'n/no-unsupported-features/es-builtins': ['error', CAR],
        'n/no-unsupported-features/es-syntax': ['error', CAR],
        'n/no-unsupported-features/node-builtins': ['error', CAR],
    } },
];
