# Dependencies, cooldown and container network access

`bun tools/validate-dependency-pins.ts` is the first gate step. It runs offline and fails when:

- anything fetched from outside is not pinned by content hash: npm packages, crates, Python
  packages, submodules, GitHub actions, container images, apt snapshots and the files in
  `tools/supply-chain/downloads.json`;
- a pinned item was published less than 30 days ago;
- a new line fetches something without an entry in `tools/supply-chain/policy.json`;
- a compose service can reach the network without an entry there.

## Changing a dependency

1. Change the manifest and lock it as usual (`bun install`, `cargo update`, a new commit SHA or
   image digest, or an entry in `downloads.json`).
2. Run `bun tools/supply-chain/update-ledger.ts` (needs network). It writes each item's publish
   date to `ledger.json`. The Supply chain workflow asks the publishers again, so a hand-edited
   date fails there.
3. If the item is younger than 30 days, lock an older one. A security fix that cannot wait goes
   in `exceptions.json` with its reason, for the owner to approve in review. The exception stops
   mattering once the item is 30 days old.

A commit date, used for submodules, actions and pinned source commits, is set by its author, and
an image's build date by whoever built it. They catch haste, not a publisher who lies.

## Container network access

The default is no route off the host. Compose services sit on `internal: true` networks.

| Container | How to grant access, or why it has some |
| --- | --- |
| `dev` | None. |
| `claude` | Add `-f docker-compose.egress.yml`; Claude Code needs the Anthropic API. |
| `forward` | Publishes the dev port. It is on a bridge with NAT off and runs only `tools/dev-forward.ts`. |
| stand, LAN relay | None. Attach your reverse proxy to their internal network. |
| `coturn` | The TURN overlay uses the host network, because it relays media to players. |
| FFmpeg build | `docker run --network none`. |

Image builds do download, from the pinned sources above. GitHub-hosted CI runners have network
access; so do containers you start yourself with `docker run`.

## What is not pinned by hash

- GitHub's runner image and what it preinstalls (node, python, jq, docker).
- `zig`, used by hand to regenerate the Vorbis decoder.
- The benchmark images and the game catalog's store metadata, both marked NOT PINNED in
  `policy.json`.
- Tools you install yourself: Bun, the Rust toolchain, Chrome, LLVM on Windows.
