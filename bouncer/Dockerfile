# syntax=docker/dockerfile:1@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
ARG SWIFT=swift:6.4-noble@sha256:bebbd782deedca01bba833c13bc9c59fdedfe021d6ef297d257e2ea316998a64
ARG UBUNTU=ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09
# With "--build-arg IROH=no", the program has only the other ways in, and is built much faster.
ARG IROH=yes

FROM $SWIFT AS client
RUN apt-get update && apt-get install -y --no-install-recommends cmake ninja-build pkg-config \
		libgdk-pixbuf-2.0-dev libsecret-1-dev libsqlite3-dev libssl-dev libunistring-dev libxml2-dev \
	&& rm -rf /var/lib/apt/lists/*
# The commit of wired is that of its submodule.
ARG WIRED_MULTIPLATFORM=1437395007a4d4fb10c2753b3a04d576d527864c
ARG TEPUI=de160118d4ef2de8a56f3b524f5bff64b30bec54
ADD https://github.com/docmeth02/wired-multiplatform.git#$WIRED_MULTIPLATFORM /build/client
ADD https://github.com/docmeth02/TepUI.git#$TEPUI /build/tepui
RUN cmake -G Ninja -S /build/client/wired -B /build/wired -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTING=OFF -DCMAKE_EXE_LINKER_FLAGS=-Wl,--as-needed \
	&& ninja -C /build/wired libwired wired
# Without a window, the package offers nothing to others yet. The adapter also needs what is internal in it.
RUN cat >> /build/client/Package.swift <<'END'

let core = package.targets.first { $0.name == "WiredCore" }!
core.swiftSettings! += [.unsafeFlags(["-enable-testing"])]
core.linkerSettings = libraries
package.products.append(.library(name: "WiredCore", targets: ["WiredCore"]))
END

# For WebRTC, and for the WebSocket to the relay.
FROM $SWIFT AS datachannel
RUN apt-get update && apt-get install -y --no-install-recommends cmake ninja-build libssl-dev && rm -rf /var/lib/apt/lists/*
# 0.25.0
ARG DATACHANNEL=af4d275e6a61ba3da7ed83dec8d2edb63f51a2bc
ARG JOBS=3
RUN git clone --quiet https://github.com/paullouisageneau/libdatachannel.git /build && cd /build && git checkout --quiet $DATACHANNEL \
	&& git submodule update --quiet --init --recursive --depth 1
RUN cmake -G Ninja -S /build -B /build/out -DCMAKE_BUILD_TYPE=Release -DNO_MEDIA=ON -DNO_WEBSOCKET=OFF -DNO_EXAMPLES=ON -DNO_TESTS=ON -DBUILD_SHARED_LIBS=OFF \
	&& ninja -C /build/out -j $JOBS && mkdir -p /datachannel/include /datachannel/lib && cp -R /build/include/rtc /datachannel/include/ \
	&& find /build/out -name "*.a" -exec cp {} /datachannel/lib/ ";" \
	&& mkdir /datachannel/licenses && cp /build/LICENSE /datachannel/licenses/libdatachannel \
	&& for library in usrsctp libjuice plog; do cp "$(find /build/deps/$library -maxdepth 1 -iname "licen[cs]e*" | head -n 1)" /datachannel/licenses/$library; done

# The ready-made library of iroh for Linux on ARM crashes with the first call from Swift. Built here, it works.
FROM rust:1-bookworm@sha256:2c873f08f668851095c2df73442a1a3097ba696d5a3ad46b05b52b69cf6b2e19 AS iroh-yes
RUN apt-get update && apt-get install -y --no-install-recommends unzip && rm -rf /var/lib/apt/lists/*
WORKDIR /build
ARG JOBS=3
RUN git clone --quiet --depth 1 --branch v2.0.0 https://github.com/n0-computer/iroh-ffi.git . && test "$(git rev-parse HEAD)" = ea9c213ac66d898a4c650c8ae6194ad2a6ed8ccb
RUN --mount=type=cache,target=/usr/local/cargo/registry --mount=type=cache,target=/build/target \
	cargo build --release --locked --lib --jobs $JOBS && mkdir -p /iroh/lib /iroh/licenses && cp target/release/libiroh_ffi.a /iroh/lib/ \
	&& cp LICENSE* /iroh/licenses/ && for file in /usr/local/cargo/registry/src/*/*/*; do case ${file##*/} in \
		LICEN[CS]E* | COPYING* | COPYRIGHT* | NOTICE*) [ ! -f "$file" ] || { echo "==== ${file#/usr/local/cargo/registry/src/*/}"; cat "$file"; echo; } ;; \
	esac; done | gzip -9 > /iroh/licenses/packages.gz
# The header is only in the package for Apple's systems.
ADD --checksum=sha256:7efda4522c6a8b527a3a9f98520b0dedadde132f601947aa9c7d2bf16acf17ad https://github.com/n0-computer/iroh-ffi/releases/download/v2.0.0/IrohLib.xcframework.zip /
COPY Libraries/Iroh /iroh
RUN mkdir -p /iroh/Sources && cp IrohLib/Sources/IrohLib/IrohLib.swift /iroh/Sources/ \
	&& unzip -p /IrohLib.xcframework.zip Iroh.xcframework/macos-arm64/Headers/iroh_ffiFFI.h > /iroh/Headers/iroh_ffiFFI.h

FROM $SWIFT AS iroh-no
RUN mkdir /iroh

FROM iroh-$IROH AS iroh

FROM client AS build
ENV WIRED_CORE=1 WIRED_CLIENT=/build/client WIRED_BUILD=/build/wired TEPUI=/build/tepui WIRED_DATACHANNEL=/build/datachannel
COPY --from=datachannel /datachannel /build/datachannel
COPY --from=iroh /iroh /build/iroh
WORKDIR /build/bouncer
COPY Package.swift ./
# It has a name of its own because Swift deletes it when only Core is built, which needs no other package.
COPY Package.docker.resolved Package.resolved
COPY Sources Sources
COPY tests/GatewayTests tests/GatewayTests
RUN printf '%s\n' '#!/bin/sh -e' 'if [ -e /build/iroh/Package.swift ]; then export WIRED_IROH=/build/iroh; fi' \
	'swift build -c release --static-swift-stdlib --only-use-versions-from-resolved-file -Xlinker -s -j $JOBS --product $1' 'cp .build/release/$1 $2' > /build/product \
	&& chmod +x /build/product
ARG JOBS=3
ARG TARGETARCH
RUN --mount=type=cache,id=wired-bouncer-$TARGETARCH,sharing=locked,target=/build/bouncer/.build JOBS=$JOBS /build/product Bouncer /mobile-access \
	&& mkdir /licenses && for package in .build/checkouts/*; do mkdir /licenses/${package##*/} && cp $package/LICENSE* /licenses/${package##*/}/ \
		&& if [ -e $package/NOTICE.txt ]; then cp $package/NOTICE.txt /licenses/${package##*/}/; fi; done
# All of what is in the program. The libraries of Ubuntu have theirs in /usr/share/doc.
COPY LICENSE /licenses/
RUN cp /usr/share/swift/LICENSE.txt /licenses/swift && cp -R /build/datachannel/licenses/. /licenses/ && cp /build/client/LICENSE /licenses/wired-multiplatform \
	&& cp /build/client/wired/LICENSE /licenses/wired && if [ -e /build/iroh/licenses ]; then cp -R /build/iroh/licenses /licenses/iroh; fi

# Only for the tests: one writes everything that is said to its output, and the other one is a client with Mobile Access in it.
FROM build AS console
RUN --mount=type=cache,id=wired-bouncer-$TARGETARCH,sharing=locked,target=/build/bouncer/.build JOBS=$JOBS /build/product Console /console \
	&& JOBS=$JOBS /build/product Example /example

FROM $UBUNTU AS bouncer
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates tzdata \
		libcurl4t64 libgdk-pixbuf-2.0-0 libsecret-1-0 libsqlite3-0 libssl3t64 libunistring5 libxml2 \
	&& rm -rf /var/lib/apt/lists/* && useradd --uid 1001 --home-dir /data bouncer \
	&& install -d -o bouncer -g bouncer -m 700 /data /key /run/mobile-access
COPY --from=build /mobile-access /usr/local/bin/
# The version that others see in the user info.
COPY --from=client /build/client/packages/Info.plist /usr/local/bin/
COPY --from=build /licenses /usr/local/share/doc/mobile-access
USER bouncer
# The core of the client keeps the certificates of the servers there.
ENV XDG_CONFIG_HOME=/data
# The key for everything in /data is apart from it, so that a copy of one of them alone is worthless.
VOLUME /data /key
WORKDIR /data
ENTRYPOINT ["mobile-access"]
# Without a version, the one of Ubuntu would be there.
ARG VERSION=
LABEL org.opencontainers.image.title="Wired Classic Mobile Access" \
	org.opencontainers.image.source=https://github.com/docmeth02/wired-mobile \
	org.opencontainers.image.licenses=BSD-2-Clause \
	org.opencontainers.image.version=$VERSION

# A server that only knows Wired 1.1.
FROM client AS old-server
ARG WIRED_OLD=5d63fcb0be1448a3f56abe01eaef0d71c5d679e5
ADD https://github.com/docmeth02/wired.git#$WIRED_OLD /build/old
RUN cmake -G Ninja -S /build/old -B /build/old-build -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTING=OFF -DCMAKE_EXE_LINKER_FLAGS=-Wl,--as-needed \
	&& ninja -C /build/old-build wired

# The final image with servers for the tests.
FROM bouncer AS test
USER root
RUN apt-get update && apt-get install -y --no-install-recommends python3 && rm -rf /var/lib/apt/lists/*
COPY --from=console /console /example /usr/local/bin/
COPY --from=client /build/client/wired/CMakeLists.txt /wired/
COPY --from=client /build/client/wired/tests /wired/tests
COPY --from=client /build/wired/wired/wired /wired/wired
COPY --from=old-server /build/old-build/wired/wired /wired/wired-old
COPY tests /tests
USER bouncer
ENV WIRED_BIN=/wired/wired WIRED_OLD_BIN=/wired/wired-old PYTHONPATH=/wired/tests/integration PYTHONDONTWRITEBYTECODE=1
WORKDIR /tests
ENTRYPOINT ["python3", "-m", "unittest"]
CMD ["-v"]

# The same with the app as a phone and the relay. It needs their folders: --build-context app=../app --build-context relay=../relay
# The test of a full disk needs a small one: docker run --tmpfs /small:size=2m,mode=1777
# That of iroh needs its part for the app, see web/iroh: docker run -v <repository>/app/iroh:/app/iroh:ro
FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS phone
WORKDIR /phone
COPY tests/phone/package.json tests/phone/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tests/phone/*.mjs ./
COPY --from=app js /app/js
COPY --from=relay relay.js wrangler.jsonc /relay/
# All phones of the tests have the same address.
RUN sed -i -E 's/"limit": [0-9]+/"limit": 100000/' /relay/wrangler.jsonc && echo '{"type":"module"}' > /app/package.json && chmod -R a+rwX /relay

FROM test AS phone-test
USER root
COPY --from=phone /usr/local/bin/node /usr/local/bin/
COPY --from=phone /phone /phone
COPY --from=phone /app /app
COPY --from=phone --chown=bouncer:bouncer /relay /relay
# The push service of the tests is trusted only here. `faketime` changes the clock of a single program.
RUN apt-get update && apt-get install -y --no-install-recommends faketime openssl && rm -rf /var/lib/apt/lists/* && mkdir /push && cd /push \
	&& openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 3650 -subj /CN=localhost -addext subjectAltName=DNS:localhost \
		-keyout key.pem -out certificate.pem && chmod a+r key.pem && cp certificate.pem /usr/local/share/ca-certificates/push.crt && update-ca-certificates
USER bouncer

# What is built if no stage is given.
FROM bouncer
