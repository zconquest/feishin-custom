/* eslint-disable @typescript-eslint/explicit-function-return-type -- Windows delivery packaging script. */
/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS packaging script matches the installed ASAR tool. */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const asar = require('../node_modules/.pnpm/@electron+asar@3.4.1/node_modules/@electron/asar');

const source = path.resolve(__dirname, '..');
const destination = path.resolve(process.argv[2] || '');
const stagingRoot = path.resolve(process.argv[3] || '');
if (!process.argv[2] || !process.argv[3]) {
    throw new Error(
        'Usage: node scripts/package-discovery.cjs <delivery-directory> <staging-directory> [baseline-sha256] [renderer]',
    );
}
const installed = path.join(process.env.LOCALAPPDATA, 'Programs', 'Feishin');
const originalArchive = path.join(installed, 'resources', 'app.asar');
const expectedHash = (
    process.argv[4] || '6A5A6093B069F98E1558CD75620926BB54C42510F58BB386BCEF5FBFE69AA14D'
).toUpperCase();
assert(/^[A-F0-9]{64}$/.test(expectedHash), 'Expected baseline must be a SHA256 hash.');
assert(!process.argv[5] || process.argv[5] === 'renderer', 'Only renderer mode is supported.');
const hash = (file) =>
    crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
assert.equal(
    hash(originalArchive),
    expectedHash,
    'Installed custom baseline changed; investigate before packaging.',
);
assert(!fs.existsSync(destination), 'Delivery already exists; choose a new directory.');
assert(!fs.existsSync(stagingRoot), 'Staging already exists; choose a new directory.');
const targets =
    process.argv[5] === 'renderer' ? ['renderer'] : ['main', 'preload', 'renderer', 'remote'];
for (const name of targets)
    assert(fs.existsSync(path.join(source, 'out', name)), `Missing ${name} build.`);

(async () => {
    fs.mkdirSync(stagingRoot, { recursive: true });
    asar.extractAll(originalArchive, stagingRoot);
    for (const name of targets) {
        const target = path.resolve(stagingRoot, 'out', name);
        assert(target.startsWith(stagingRoot + path.sep), 'Invalid staging target.');
        fs.rmSync(target, { force: true, recursive: true });
        fs.cpSync(path.join(source, 'out', name), target, { recursive: true });
    }
    fs.cpSync(installed, destination, {
        filter: (entry) => {
            const relative = path.relative(installed, entry);
            return (
                !relative.endsWith('.bak') &&
                ![
                    'debug.log',
                    'resources/app.asar',
                    'resources\\app.asar',
                    'Uninstall Feishin.exe',
                ].includes(relative)
            );
        },
        recursive: true,
    });
    const archive = path.join(destination, 'resources', 'app.asar');
    await asar.createPackage(stagingRoot, archive);
    let preserved = 0;
    for (const listed of asar.listPackage(originalArchive)) {
        const entry = listed
            .replace(/^[/\\]+/, '')
            .split(path.sep)
            .join('/');
        if (targets.some((name) => entry === `out/${name}` || entry.startsWith(`out/${name}/`)))
            continue;
        const native = entry.split('/').join(path.sep);
        const before = asar.statFile(originalArchive, native);
        if (before.files) continue;
        const after = asar.statFile(archive, native);
        assert.equal(after.size, before.size, `Changed preserved size: ${entry}`);
        assert.equal(
            after.integrity?.hash,
            before.integrity?.hash,
            `Changed preserved contents: ${entry}`,
        );
        assert.equal(after.link, before.link, `Changed preserved link: ${entry}`);
        preserved++;
    }
    for (const file of ['out/main/index.js', 'out/preload/index.js', 'out/renderer/index.html']) {
        const bundled = asar.extractFile(archive, file.split('/').join(path.sep));
        const original = targets.some((name) => file.startsWith(`out/${name}/`))
            ? fs.readFileSync(path.join(source, file))
            : asar.extractFile(originalArchive, file.split('/').join(path.sep));
        assert.equal(
            crypto.createHash('sha256').update(bundled).digest('hex').toUpperCase(),
            crypto.createHash('sha256').update(original).digest('hex').toUpperCase(),
            `Stale build: ${file}`,
        );
    }
    const manifest = {
        createdAt: new Date().toISOString(),
        executableSha256: hash(path.join(destination, 'Feishin.exe')),
        patchedSha256: hash(archive),
        preservedRuntimeFiles: preserved,
        previousSha256: expectedHash,
        rebuiltTargets: targets,
        upstreamCommit: '5c169aca8d550032c9aa6e8e2b9f624d03d42fec',
        version: '1.17.0',
    };
    fs.writeFileSync(
        path.join(destination, 'discovery-manifest.json'),
        JSON.stringify(manifest, null, 2) + '\n',
    );
    console.log(JSON.stringify(manifest, null, 2));
})();
