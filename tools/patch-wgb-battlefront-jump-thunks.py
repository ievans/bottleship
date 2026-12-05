#!/usr/bin/env python3
"""Fold incremental-linker jump thunks in an owned GOG Battlefront WGB.

Requires Bun and Python's capstone package (tested with 5.0.7).
Usage: python3 tools/patch-wgb-battlefront-jump-thunks.py <input.wgb> <output.wgb>

Use the repaired retail bundle from repair-wgb-battlefront.ts as input.
Only relative branch displacements change. Imports, indirect branches, and
entry points in the thunk table retain their original addresses.
"""

import argparse
from collections import deque
from hashlib import sha256
import os
from pathlib import Path
from struct import pack_into, unpack_from
import subprocess
from tempfile import TemporaryDirectory

import capstone

ENTRY = "rom/Battlefront.exe"
RETAIL_SHA256 = "f5d7b3c2fd4ae6602180d20630869a89c415f3100228ee250cf8493f80826596"
FOLDED_SHA256 = "5f62c16a58bbc454e97bcfe0330f7d6112c1afcbd11310130a963ef84267f7f9"
TEXT_VA = 0x401000
TEXT_OFFSET = 0x400
FIRST_THUNK = 0x401005
THUNK_END = 0x41BFFE
FIRST_BODY = 0x41C000
TEXT_END = 0x7D564A
# The runtime ADPCM fix checks the original displacement in its helper signature.
ADPCM_SIGNATURE_CALL = 0x732726


def fold_branches(image: bytes) -> tuple[bytes, int]:
    if sha256(image).hexdigest() != RETAIL_SHA256:
        raise ValueError("Battlefront.exe does not match the supported GOG retail build.")

    code = memoryview(image)[TEXT_OFFSET:TEXT_OFFSET + TEXT_END - TEXT_VA]
    thunks = {}
    for address in range(FIRST_THUNK, THUNK_END, 5):
        offset = address - TEXT_VA
        if code[offset] != 0xE9:
            raise ValueError(f"Unexpected linker thunk at {address:#x}.")
        target = address + 5 + unpack_from("<i", code, offset + 1)[0]
        if FIRST_BODY <= target < TEXT_END:
            thunks[address] = target

    # Follow decoded control flow from the linker's function entries. Searching
    # code for E8/E9 bytes would also match operands and embedded data.
    pending = deque(dict.fromkeys(thunks.values()))
    visited = set()
    sites = {}
    decoder = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_32)
    decoder.detail = True

    while pending:
        address = pending.popleft()
        if address in visited or not FIRST_BODY <= address < TEXT_END:
            continue
        offset = address - TEXT_VA
        next_ip = address
        for insn in decoder.disasm(code[offset:offset + 512], address):
            if insn.address in visited:
                break
            visited.add(insn.address)
            next_ip = insn.address + insn.size
            if insn.group(capstone.CS_GRP_CALL) or insn.group(capstone.CS_GRP_JUMP):
                if insn.operands and insn.operands[0].type == capstone.CS_OP_IMM:
                    destination = insn.operands[0].imm
                    target = thunks.get(destination, destination)
                    if target not in visited:
                        pending.append(target)
                    if destination in thunks and insn.size == 5 and insn.bytes[0] in (0xE8, 0xE9):
                        sites[insn.address] = target - next_ip
            if insn.mnemonic in ("jmp", "ljmp", "int3", "ud2") or (
                insn.group(capstone.CS_GRP_RET) or insn.group(capstone.CS_GRP_IRET)
            ):
                break
        else:
            if next_ip != address and next_ip not in visited:
                pending.append(next_ip)

    sites.pop(ADPCM_SIGNATURE_CALL)
    patched = bytearray(image)
    for address, displacement in sites.items():
        pack_into("<i", patched, TEXT_OFFSET + address - TEXT_VA + 1, displacement)
    if sha256(patched).hexdigest() != FOLDED_SHA256:
        raise ValueError("Decoded branch set differs from the tested build. Use capstone 5.0.7.")
    return bytes(patched), len(sites)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    wgb_tool = Path(__file__).with_name("wgb.ts")

    def wgb(*command: str | Path) -> None:
        subprocess.run(["bun", wgb_tool, *command], check=True)

    try:
        if args.output.exists():
            raise FileExistsError(f"Output already exists: {args.output}")
        with TemporaryDirectory(prefix=".battlefront-jumps-", dir=args.output.parent) as staging:
            exe = Path(staging) / "Battlefront.exe"
            archive = Path(staging) / "battlefront.wgb"
            wgb("extract", args.input, ENTRY, exe)
            patched, count = fold_branches(exe.read_bytes())
            exe.write_bytes(patched)
            wgb("replace", args.input, ENTRY, exe, archive)
            os.link(archive, args.output)
        print(f"Folded {count:,} direct branches in {args.output}")
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
