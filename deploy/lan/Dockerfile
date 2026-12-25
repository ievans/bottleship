# bottleship-lan: the multiplayer relay (packages/lan-rust) as a small container.
# Build context is packages/lan-rust; see deploy/lan/docker-compose.yml.
FROM rust:1.94-bookworm@sha256:6ae102bdbf528294bc79ad6e1fae682f6f7c2a6e6621506ba959f9685b308a55 AS build
WORKDIR /src
COPY . .
RUN cargo build --release --locked && strip target/release/bottleship-lan

FROM debian:bookworm-20261123-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e
RUN useradd --system --uid 10001 --no-create-home bslan
COPY --from=build /src/target/release/bottleship-lan /usr/local/bin/bottleship-lan
USER 10001
EXPOSE 9001
ENTRYPOINT ["/usr/local/bin/bottleship-lan", "--config", "/etc/bottleship-lan/server.json"]
