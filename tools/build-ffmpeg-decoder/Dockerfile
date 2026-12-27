# Dockerfile for building video-decoder.wasm
# Optional: use this if you prefer a containerised build instead of WSL2/native.
#
# Build:
#   docker build -t bottleship-ffmpeg-builder tools/build-ffmpeg-decoder/
#
# Run with `bun run build:video-decoder`, which builds this image and then runs build.sh in it
# with no network.

FROM emscripten/emsdk:3.1.64@sha256:8847dad4171ebc8a53d9ae5cda86a2546ef5b2e68834c14dc1ba2b2962e125cc

# A dated snapshot, so apt's signed indexes fix the content hash of every package.
ARG UBUNTU_SNAPSHOT=20261120T000000Z
RUN . /etc/os-release \
    && rm -rf /etc/apt/sources.list.d/* \
    && for suite in "$VERSION_CODENAME" "$VERSION_CODENAME-updates" "$VERSION_CODENAME-security"; do \
         echo "deb http://snapshot.ubuntu.com/ubuntu/$UBUNTU_SNAPSHOT $suite main universe"; \
       done > /etc/apt/sources.list \
    && apt-get -o Acquire::Check-Valid-Until=false update \
    && apt-get install -y --no-install-recommends git make pkg-config python3 \
    && rm -rf /var/lib/apt/lists/*

# Fetched while the image is built: the build container itself runs with --network none.
RUN git init -q /ffbuild/ffmpeg \
    && git -C /ffbuild/ffmpeg fetch -q --depth 1 https://github.com/FFmpeg/FFmpeg.git d4ff0020b40b524a490cf62eccbd3a318f4c0e58 \
    && git -C /ffbuild/ffmpeg checkout -q FETCH_HEAD \
    && chmod -R a+rwX /ffbuild

WORKDIR /project
