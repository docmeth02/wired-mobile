#!/bin/bash
# Builds the image and runs all tests with real Wired servers in it, in parts side by side. A played phone uses the code of the app.
#   bouncer/tests/run.sh [folder]     the tested image is saved there, as mobile-access.tar
# PARTS is how many run at once. VERSION is that of the image. CACHE is a name in the cache of GitHub Actions, to keep there what takes long to build.

set -euo pipefail

images=${1:-}
[ -z "$images" ] || { mkdir -p "$images" && images=$(cd "$images" && pwd); }
cd "$(dirname "$0")/../.."

# A tag begins with a v, the version of an image doesn't.
version=${VERSION:-} version=${version#v}
cores=$(getconf _NPROCESSORS_ONLN)
# Each part has a relay of its own, which starts too slowly if there are many.
export PARTS=${PARTS:-$((cores < 6 ? cores : 6))}
export image=mobile-access-test logs app=$PWD/app/iroh
logs=$(mktemp -d)
trap 'rm -rf "$logs"' EXIT

build() {
	local scope=$1
	shift
	[ -z "${CACHE:-}" ] || set -- --cache-from "type=gha,scope=$scope-$CACHE" --cache-to "type=gha,mode=max,ignore-error=true,scope=$scope-$CACHE" "$@"
	docker buildx build --build-arg VERSION="$version" "$@"
}

# Which parts there are is asked of the tests, so that none is forgotten. The slow classes run one test at a time.
list() {
	docker run --rm --entrypoint python3 "$image-phone" -c '
import unittest
def tests(suite):
	for one in suite:
		if isinstance(one, unittest.TestSuite): yield from tests(one)
		else: yield one.id()
slow, parts = ("test_example.", "test_phone.PushTest."), {}
for name in tests(unittest.defaultTestLoader.discover(".")):
	part = name if name.startswith(slow) else name.rpartition(".")[0]
	parts[part] = parts.get(part, 0) + 1
for part, count in sorted(parts.items(), key=lambda part: -part[1]): print(part, count)'
}

part() {
	local log=$logs/$1.log
	# The test of a full disk needs a small one. One that is left out, as something for it is missing, counts as failed.
	if docker run --rm --cpus 1 --tmpfs /small:size=2m,mode=1777 -v "$app:/app/iroh:ro" "$image-phone" -v "$1" > "$log" 2>&1 \
		&& grep -q "^Ran $2 test" "$log" && ! grep -q "skipped=" "$log"; then
		echo "ok      $1, $(sed -n 's/^Ran //p' "$log")"
	else
		echo "FAILED  $1"
		touch "$log.failed"
	fi
}
export -f part

echo "== build"
[ -e "$app/iroh.js" ] || build iroh --output "$app" web/iroh
build bouncer --load --target phone-test --build-context app=app --build-context relay=relay -t "$image-phone" bouncer
docker buildx build --build-arg VERSION="$version" --load -t "$image" bouncer
# What is tested has to be this image, with more on top of it.
layers() { docker image inspect --format '{{ range .RootFS.Layers }}{{ . }} {{ end }}' "$1"; }
[[ $(layers "$image-phone") == "$(layers "$image")"* ]] || { echo "The tests are for another image."; exit 1; }
[ -z "$images" ] || docker save -o "$images/mobile-access.tar" "$image"

echo "== test, $PARTS parts at once"
list > "$logs/parts"
[ -s "$logs/parts" ] || { echo "No tests were found."; exit 1; }
xargs -P "$PARTS" -L 1 bash -c 'part "$@"' part < "$logs/parts"

for failed in "$logs"/*.failed; do
	[ -e "$failed" ] || { echo "All $(awk '{ sum += $2 } END { print sum }' "$logs/parts") tests passed."; exit 0; }
	echo "== ${failed##*/}"
	tail -n 80 "${failed%.failed}"
done
exit 1
