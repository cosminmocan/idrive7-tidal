#!/bin/sh
# test-release.sh - checks `make release` (tools/release.sh) against a made-up GitHub, in a scratch repository with a
# scratch "remote": only packages GitHub built and tested for exactly the released commit are ever published.
#   1. a change: both versions go up, one commit, pushed; what is published was built from that commit, after its run passed
#   2. nothing changed since the published release: nothing is committed or published
#   3. GitHub's run failed, was cancelled, or is not there; its packages are missing, another commit's, damaged, or at
#      other versions: refused, nothing committed, pushed or published
#   4. the run for the release's own commit fails: nothing published; run again once it passes: published, no new commit
#      and so does one whose push failed, or after another change came to main meanwhile (its entry joins the release)
#   5. no changelog entry (also when only the packages show that something changed), uncommitted changes, another branch, not level with GitHub: refused before GitHub is asked
# gh and docker are stubs (docker runs the node command here), publish-catalog.sh only writes down what it was given;
# PATH is cut to the stubs and /usr/bin:/bin, with the stubs first, so the real gh is never reached.
# Usage: sh tools/test-release.sh     (git, sh, node; exit 0 = all passed)
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
T=$(mktemp -d "${TMPDIR:-/tmp}/release-test.XXXXXX")
trap 'rm -rf "$T"' EXIT
failed=0
check() { if [ "$2" = "$3" ]; then echo "ok    $1"; else echo "FAIL  $1 (expected \"$3\", got \"$2\")"; failed=$((failed + 1)); fi; }
has() { if grep -q "$3" "$2" 2>/dev/null; then echo "ok    $1"; else echo "FAIL  $1 (\"$3\" not in $2:)"; sed 's/^/      /' "$2" 2>/dev/null; failed=$((failed + 1)); fi; }
absent() { if [ ! -e "$2" ]; then echo "ok    $1"; else echo "FAIL  $1:"; sed 's/^/      /' "$2"; failed=$((failed + 1)); fi; }

mkdir -p "$T/bin"
ln -s "$(command -v node)" "$T/bin/node"
cat > "$T/bin/docker" <<'EOS'
#!/bin/sh
# docker run ... node:22-slim node <args>: the same node command, here
while [ "$1" != node:22-slim ]; do shift; done
shift; exec "$@"
EOS
# GitHub: a run for every commit on the remote's main, looked at once while it is still going. RUN (or RUN_RELEASE, for a
# commit "Release: ...") is how it ends; PACKAGES says what is wrong with its packages
cat > "$T/bin/gh" <<'EOS'
#!/bin/sh
echo "$*" >> "$LOG/gh"
remote() { git -C "$T/remote.git" "$@"; }
case "$1 $2" in
    "run list")
        # GH_FAILS: the looks that GitHub does not answer, after LOOKS that found the run still going
        n=$(($(cat "$LOG/looks" 2>/dev/null || echo 0) + 1)); echo "$n" > "$LOG/looks"
        if [ "$n" -gt "${LOOKS:-0}" ] && [ "$n" -le $((${LOOKS:-0} + ${GH_FAILS:-0})) ]; then echo 'no network' >&2; exit 1; fi
        [ "$n" -gt "${LOOKS:-0}" ] || { echo "7 in_progress "; exit 0; }
        while [ "$1" != --commit ]; do shift; done
        sha=$2 end=$RUN
        case "$(remote log -1 --format=%s "$sha")" in Release:*) end=${RUN_RELEASE:-$RUN} ;; esac
        [ "$end" = none ] && exit 0
        [ -e "$LOG/seen-$sha" ] || { : > "$LOG/seen-$sha"; echo "7 in_progress "; exit 0; }
        echo "$sha" > "$LOG/run"; echo "7 completed $end" ;;
    "run download")
        [ "${PACKAGES:-}" != missing ] || { echo "no artifact" >&2; exit 1; }
        while [ "$1" != -D ]; do shift; done
        out=$(cd "$2" && pwd) sha=$(cat "$LOG/run") src=$T/built
        rm -rf "$src"; mkdir "$src"; remote archive "$sha" | tar -x -C "$src"
        [ "${PACKAGES:-}" != versions ] || sed -i.bak 's/"version": "[^"]*"/"version": "9.9.9"/' "$src/native/cmocan-tidal/component.json"
        node "$T/pack.js" "$src" "$out"
        echo "$sha" > "$out/commit"
        [ "${PACKAGES:-}" != commit ] || echo 1234 > "$out/commit"
        [ "${PACKAGES:-}" != damaged ] || for f in "$out"/cmocan_tidal@*; do echo x >> "$f"; done ;;
    "release view") [ -f "$T/published.json" ] ;;
    "release download") cp "$T/published.json" build/published-catalog.json ;;
    *) echo "the stub does not know: gh $*" >&2; exit 1 ;;
esac
EOS
# "packages": the bytes of each component's files, so a changed component is a changed package, as with make dist
cat > "$T/pack.js" <<'EOS'
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const src = process.argv[2], out = process.argv[3];
const read = (f) => fs.readFileSync(path.join(src, f), 'utf8');
const comp = (id, manifest, files) => {
    const version = JSON.parse(read(manifest)).version, name = id + '@' + version + '.tgz', data = files.map(read).join('');
    fs.writeFileSync(path.join(out, name), data);
    return { id: id, version: version, artifact: { name: name, size: data.length, sha256: crypto.createHash('sha256').update(data).digest('hex'), url: name } };
};
fs.writeFileSync(path.join(out, 'catalog.json'), JSON.stringify({ components: [
    comp('cmocan-tidal', 'native/cmocan-tidal/component.json', ['native/cmocan-tidal/component.json', 'native/cmocan-tidal/service.js']),
    comp('cmocan_tidal', 'apps/cmocan_tidal/app.json', ['apps/cmocan_tidal/app.json'])] }));
EOS
chmod +x "$T/bin/docker" "$T/bin/gh"
export T LOG="$T/log" RELEASE_POLL=0 GIT_CONFIG_GLOBAL="$T/gitconfig" GIT_CONFIG_NOSYSTEM=1
git config --file "$T/gitconfig" user.name test
git config --file "$T/gitconfig" user.email test@example.invalid

R=$T/repo
save() { (cd "$R" && git add -A && git commit -q -m "$1" && git push -q origin main) || { echo "FAIL  the scratch repository"; exit 1; }; }
# a scratch repository at 0.1.0, published as it is, then a change to the service with its changelog entry
fresh() {
    rm -rf "$R" "$T/remote.git" "$LOG" "$T/published.json"; mkdir -p "$LOG"
    git init -q --bare -b main "$T/remote.git" && git init -q -b main "$R" && git -C "$R" remote add origin "$T/remote.git"
    mkdir -p "$R/tools" "$R/native/cmocan-tidal" "$R/apps/cmocan_tidal"
    cp "$ROOT/tools/release.sh" "$ROOT/tools/release.js" "$ROOT/tools/changelog-check.sh" "$R/tools/"
    # shellcheck disable=SC2016  # expanded when the stub runs
    printf 'cat dist/idrive7-tidal/commit > "$LOG/published"\nnode tools/release.js versions >> "$LOG/published"\n' > "$R/tools/publish-catalog.sh"
    printf 'dist/\nbuild/\n' > "$R/.gitignore"
    printf '{\n  "version": "0.1.0"\n}\n' > "$R/native/cmocan-tidal/component.json"
    printf "const VERSION = '0.1.0';\n" > "$R/native/cmocan-tidal/service.js"
    printf '{\n  "version": "0.1.0",\n  "requires": { "cmocan-tidal": "0.1.0" }\n}\n' > "$R/apps/cmocan_tidal/app.json"
    printf "# Changelog\n\n## Unreleased\n\n## App 0.1.0, service 0.1.0 (2026-01-01)\n\n### What's new\n\n- Old.\n" > "$R/CHANGELOG.md"
    save first
    mkdir -p "$T/pub"; node "$T/pack.js" "$R" "$T/pub"; cp "$T/pub/catalog.json" "$T/published.json"
    [ "${1:-}" = unchanged ] && return
    echo '// a change' >> "$R/native/cmocan-tidal/service.js"
    sed -i.bak "s/^## Unreleased\$/## Unreleased\n\n### What's new\n\n- New./" "$R/CHANGELOG.md"; rm "$R/CHANGELOG.md.bak"
    save change
}
release() { (cd "$R" && PATH="$T/bin:/usr/bin:/bin" sh tools/release.sh test/test) > "$LOG/out" 2>&1; }
head_() { git -C "$1" rev-parse main; }
untouched() {
    check "$1: no commit made" "$(head_ "$R")" "$before"
    check "$1: nothing pushed" "$(head_ "$T/remote.git")" "$before"
    absent "$1: nothing published" "$LOG/published"
}
export RUN=success RUN_RELEASE='' PACKAGES=''
V1='{"tool":"0.1.1","service":"0.1.1","app":"0.1.1","appRequiresTool":"0.1.1"}'

echo "-- 1. a change"
fresh; before=$(head_ "$R"); release; check "1. make release passes" $? 0
check "1. one commit" "$(git -C "$R" rev-list --count "$before..main")" 1
check "1. pushed" "$(head_ "$T/remote.git")" "$(head_ "$R")"
check "1. published: built from the release's commit, both at 0.1.1" "$(tr '\n' ' ' < "$LOG/published")" "$(head_ "$R") $V1 "
has "1. the changelog has the release" "$R/CHANGELOG.md" "^## App 0.1.1, service 0.1.1 ("
check "1. the tree is clean" "$(git -C "$R" status --porcelain)" ""

echo "-- 2. nothing changed"
fresh unchanged; before=$(head_ "$R"); release; check "2. make release ends well" $? 0
has "2. it says so" "$LOG/out" "nothing to publish"
untouched 2

echo "-- 3. GitHub's run or packages are not good"
for c in "failure:" "cancelled:" "none:" "success:missing" "success:commit" "success:damaged" "success:versions"; do
    RUN=${c%%:*} PACKAGES=${c#*:}; what="3. run $RUN${PACKAGES:+, packages: $PACKAGES}"
    fresh; before=$(head_ "$R"); release; check "$what: exits non-zero" $? 1
    has "$what: it says it refused" "$LOG/out" "release: refused"
    untouched "$what"
done
RUN=success PACKAGES=
fresh; before=$(head_ "$R"); LOOKS=20 GH_FAILS=3 release; check "3. GitHub does not answer for a moment, late: goes on" $? 0
fresh; before=$(head_ "$R"); GH_FAILS=99 release; check "3. GitHub never answers: exits non-zero" $? 1
has "3. GitHub never answers: it says so" "$LOG/out" "refused: GitHub does not answer"
untouched "3. GitHub never answers"

echo "-- 4. the release's own run"
fresh; RUN_RELEASE=failure; release; check "4. it fails: exits non-zero" $? 1
absent "4. nothing published" "$LOG/published"
before=$(head_ "$R"); RUN_RELEASE=success; release; check "4. run again once it passes" $? 0
check "4. no new commit" "$(head_ "$R")" "$before"
check "4. published" "$(tr '\n' ' ' < "$LOG/published")" "$before $V1 "
fresh; RUN_RELEASE=cancelled; release; check "4. it is cancelled: exits non-zero" $? 1
echo '// meanwhile' >> "$R/native/cmocan-tidal/service.js"
sed -i.bak "s/^## Unreleased\$/## Unreleased\n\n### Bug fixes\n\n- Meanwhile./" "$R/CHANGELOG.md"; rm "$R/CHANGELOG.md.bak"; save meanwhile
RUN_RELEASE=success; release; check "4. another change came meanwhile: run again" $? 0
check "4. published with it, at the same versions" "$(tr '\n' ' ' < "$LOG/published")" "$(head_ "$T/remote.git") $V1 "
check "4. its entry is in the release" "$(grep -E '^(#|-)' "$R/CHANGELOG.md" | sed 's/ (.*//' | tr '\n' '|')" \
    "# Changelog|## Unreleased|## App 0.1.1, service 0.1.1|### What's new|- New.|### Bug fixes|- Meanwhile.|## App 0.1.0, service 0.1.0|### What's new|- Old.|"
fresh; printf '#!/bin/sh\nexit 1\n' > "$R/.git/hooks/pre-push"; chmod +x "$R/.git/hooks/pre-push"
release; check "4. its push fails: exits non-zero" $? 1
absent "4. its push fails: nothing published" "$LOG/published"
rm "$R/.git/hooks/pre-push"; before=$(head_ "$R"); release; check "4. its push failed: run again" $? 0
check "4. published, no new commit" "$(tr '\n' ' ' < "$LOG/published")" "$before $V1 "

echo "-- 5. refused before GitHub is asked"
early() { release; check "5. $1: exits non-zero" $? 1; absent "5. $1: gh never called" "$LOG/gh"; absent "5. $1: nothing published" "$LOG/published"; }
fresh; sed -i.bak '/^- New/d' "$R/CHANGELOG.md"; rm "$R/CHANGELOG.md.bak"
sed -i.bak 's/0\.1\.0/0.1.1/' "$R/apps/cmocan_tidal/app.json"; rm "$R/apps/cmocan_tidal/app.json.bak"; save 'no entry'
early "no changelog entry"; has "5. it says why" "$LOG/out" "refused: no changelog entry"
fresh; sed -i.bak '/^- New/d' "$R/CHANGELOG.md"; rm "$R/CHANGELOG.md.bak"; save 'no entry'; before=$(head_ "$R")
release; check "5. a changed package without an entry: exits non-zero" $? 1
has "5. it says why" "$LOG/out" "refused: no changelog entry for what changed"
untouched "5. a changed package without an entry"; check "5. the tree is clean" "$(git -C "$R" status --porcelain)" ""
fresh; echo x > "$R/left"; early "uncommitted changes"
fresh; git -C "$R" switch -q -c other; early "another branch"
fresh; git -C "$R" commit -q --allow-empty -m ahead; early "not level with GitHub"

[ "$failed" -eq 0 ] && echo "== release: all passed" || echo "== release: $failed failed"
[ "$failed" -eq 0 ]
