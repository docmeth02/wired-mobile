# Builds the WebAssembly for the app, see README.md.
FROM rust:1-trixie@sha256:6b610a3d7898d4531aee71ec90b7ac072f128c323e5719af8ff8a97fd1fbe663 AS build
# ring has parts in C.
RUN apt-get update && apt-get install -y --no-install-recommends clang binaryen && rm -rf /var/lib/apt/lists/*
RUN rustup target add wasm32-unknown-unknown
WORKDIR /build
COPY Cargo.toml Cargo.lock ./
COPY src src
ENV RUSTFLAGS='--cfg getrandom_backend="wasm_js"'
RUN --mount=type=cache,target=/usr/local/cargo/registry --mount=type=cache,target=/build/target \
	cargo build --release --locked --target wasm32-unknown-unknown && cp target/wasm32-unknown-unknown/release/wired_mobile_iroh.wasm /iroh.wasm
# The tool must have the same version as the library.
RUN version=$(grep -A1 'name = "wasm-bindgen"' Cargo.lock | sed -n 's/version = "\(.*\)"/\1/p') \
	&& name=wasm-bindgen-$version-$(uname -m)-unknown-linux-$([ "$(uname -m)" = x86_64 ] && echo musl || echo gnu) \
	&& curl -fsSL https://github.com/wasm-bindgen/wasm-bindgen/releases/download/$version/$name.tar.gz | tar xz --strip-components=1 -C /usr/local/bin $name/wasm-bindgen
# Only what Safari of iOS 16.4 understands.
RUN wasm-bindgen /iroh.wasm --out-dir /out --out-name iroh --target web --no-typescript \
	&& wasm-opt --enable-bulk-memory --enable-mutable-globals --enable-nontrapping-float-to-int --enable-reference-types --enable-sign-ext --enable-multivalue -Oz -o /out/iroh_bg.wasm /out/iroh_bg.wasm

FROM scratch
COPY --from=build /out/ /
