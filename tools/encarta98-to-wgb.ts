#!/usr/bin/env bun
/**
 * Build a bundle from the Encarta 98 Encyclopedia disc (the MindMaze game is inside it),
 * reproducing what its 16-bit Wise setup would have installed on a Windows 98 machine.
 *
 * Usage: bun tools/encarta98-to-wgb.ts <disc.iso> <out.wgb>
 */
import { closeSync, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { IsoImage, parseIso9660 } from '../packages/formats/src/iso';
import { parseWise } from '../packages/formats/src/wise';
import { resolveArchiveExtractPath } from './internal/archive-extract-path';

const [iso, out] = process.argv.slice(2);
if (!iso || !out) {
    console.error('usage: bun tools/encarta98-to-wgb.ts <disc.iso> <out.wgb>');
    process.exit(1);
}

const APP = 'Program Files/Microsoft Reference/Encarta Encyclopedia';
const SYSTEM = 'Windows/System';
/** Runtime DLLs the setup puts in the system directory; kept beside the exe, where the loader looks first. */
const APP_RUNTIME = new Set(['mfc42.dll', 'mfc40.dll', 'msvcrt40.dll']);
const SYSTEM_FILES = new Set(['swflash.ocx', 'ctl3d32.dll', 'olepro32.dll']);

const work = mkdtempSync(join(tmpdir(), 'encarta98-'));
const game = join(work, 'game');
const write = (name: string, data: Uint8Array) => {
    const path = resolveArchiveExtractPath(game, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
};

try {
    const fd = openSync(iso, 'r');
    const size = fstatSync(fd).size;
    let setup: Uint8Array | undefined;
    try {
        const image = IsoImage.mount({
            size,
            readRangeSync(start: number, end: number) {
                const buffer = new Uint8Array(Math.max(0, Math.min(end, size) - start));
                readSync(fd, buffer, 0, buffer.length, start);
                return buffer;
            },
        });
        for (const file of parseIso9660(image).files) {
            const lower = file.path.toLowerCase();
            const onDisc = lower.startsWith('encyc98/') || lower === 'enc98.cd1' || lower === 'enc98.cd2';
            if (onDisc) write(file.path, image.readExtent(file.lba, file.size));
            else if (lower === 'setup.exe') setup = image.readExtent(file.lba, file.size);
        }
    } finally {
        closeSync(fd);
    }
    if (!setup) throw new Error('No Setup.EXE on the disc');

    // Records for the same destination are OS variants; the later one applies to Windows 98.
    const installed = new Map<string, Uint8Array>();
    for (const entry of parseWise(setup).entries) {
        if (entry.service) continue;
        const [variable, ...rest] = entry.name.replace(/\\/g, '/').split('/');
        const name = rest.join('/');
        if (variable === '%MAINDIR%') installed.set(`${APP}/${name}`, entry.data);
        else if (variable === '%SYS%' && APP_RUNTIME.has(name.toLowerCase())) installed.set(`${APP}/${name}`, entry.data);
        else if (variable === '%SYS%' && SYSTEM_FILES.has(name.toLowerCase())) installed.set(`${SYSTEM}/${name}`, entry.data);
    }
    for (const [name, data] of installed) write(name, data);

    // The shipped INI still names the authoring machine's media paths; setup points it at the CD.
    const ini = join(game, APP, 'E98spam.ini');
    writeFileSync(ini, readFileSync(ini, 'latin1')
        .replace(/^mdf1=.*$/m, 'mdf1=D:\\encyc98\\e98spam.mdf')
        .replace(/^cmf1=.*$/m, 'cmf1=D:\\encyc98\\e98spam.cmf')
        .replace(/^root1=.*$/m, 'root1=D:\\encyc98'), 'latin1');

    const installDir = `C:\\${APP.replaceAll('/', '\\')}\\`;
    const quoted = (value: string) => `"${value.replaceAll('\\', '\\\\')}"`;
    const values: Record<string, string> = {
        BookPath: 'D:\\ENCYC98\\', CodePath: installDir, DatPath: installDir, InstPath: installDir,
        UpdatesPath: `${installDir}Update98\\`, UpdatesDAT: `${installDir}YBBDAT\\`,
        ProductName: 'Encarta 98 Encyclopedia', NumDiscs: '1', Edition: '0', PID: '00000-000-0000000',
        UserName: 'User', DiscPath0: 'D:\\', DiscPath1: 'D:\\', ShowInfo: '0', ConfirmWebLink: '1', LocalUpdates: '1',
    };
    const key = 'HKEY_LOCAL_MACHINE\\Software\\Microsoft\\Microsoft Reference\\Encarta Encyclopedia\\98';
    const reg = join(work, 'encarta98.reg');
    writeFileSync(reg, [
        'REGEDIT4', '',
        `[${key}]`, ...Object.entries(values).map(([name, value]) => `"${name}"=${quoted(value)}`), '',
        `[${key}\\Version]`, '@="98"', '',
        '[HKEY_CLASSES_ROOT\\CLSID\\{D27CDB6E-AE6D-11cf-96B8-444553540000}\\InprocServer32]',
        `@=${quoted('C:\\Windows\\System\\swflash.ocx')}`, '"ThreadingModel"="Apartment"', '',
    ].join('\r\n'), 'latin1');

    const packed = Bun.spawnSync([
        process.execPath, join(import.meta.dir, 'make-wgb.ts'), game, out,
        '--name', 'Encarta 98 Encyclopedia', '--game-id', 'app:microsoft.encarta98',
        '--exe', `${APP.replaceAll('/', '\\')}\\enc98.exe`,
        '--width', '800', '--height', '600', '--bpp', '16', '--ram', '128', '--os', 'win98',
        '--cd-path', 'C:\\', '--cd-label', 'ENC98ENC', '--reg-import', reg,
    ], { stdout: 'inherit', stderr: 'inherit' });
    if (packed.exitCode !== 0) throw new Error(`make-wgb failed (${packed.exitCode})`);
} finally {
    rmSync(work, { recursive: true, force: true });
}
