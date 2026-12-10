import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { releaseNames, releaseVersion, verifyUpdaterSignature, writeReleaseAssets } from './installer-release.mjs';

const cli = fileURLToPath(new URL('../node_modules/@tauri-apps/cli/tauri.js', import.meta.url));
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^TAURI_SIGNING_/i.test(name)));

function tauriSigner(args, extraEnv = {}) {
  const result = spawnSync(process.execPath, [cli, 'signer', ...args], { env: { ...env, ...extraEnv }, encoding: 'utf8' });
  // The generate command writes a disposable private key to stdout. Avoid including stdout in failures.
  assert.equal(result.status, 0, 'Tauri test signer failed');
  return result.stdout;
}

function newSigner() {
  const keys = tauriSigner(['generate', '--ci']).match(/^[A-Za-z0-9+/=]{40,}\r?$/gm) ?? [];
  assert.equal(keys.length, 2, 'Expected a test key pair from Tauri');
  return { privateKey: keys[0].trim(), publicKey: keys[1].trim() };
}

test('requires the same stable version in all three package manifests', () => {
  assert.equal(releaseVersion('0.1.8', '0.1.8', '0.1.8'), '0.1.8');
  assert.throws(() => releaseVersion('0.1.8', '0.1.8', '0.1.9'), /same stable/);
  assert.throws(() => releaseVersion('1.0.0-rc.1', '1.0.0-rc.1', '1.0.0-rc.1'), /same stable/);
});

test('stages the signed installer, canonical feed, source and checksums without overwriting', (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'weihuda-installer-test-'));
  const version = '0.1.9';
  const { privateKey, publicKey } = newSigner();
  const signingEnv = { TAURI_SIGNING_PRIVATE_KEY: privateKey, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '' };
  const installerPath = join(temp, 'fixture.exe');
  const sourcePath = join(temp, 'source.zip');
  const stage = join(temp, 'assets');
  const names = releaseNames(version);
  t.after(() => {
    for (const file of [
      'fixture.exe', 'fixture.exe.sig', 'source.zip', 'unversioned.exe', 'unversioned.exe.sig',
      ...[names.installer, `${names.installer}.sig`, names.source, names.sums, 'latest.json'].map(name => join('assets', name)),
    ]) rmSync(join(temp, file), { force: true });
    for (const dir of [stage, temp]) {
      try {rmdirSync(dir);} catch (error) {if (error.code !== 'ENOENT') throw error;}
    }
  });
  const bytes = Buffer.from('the installer bytes that must survive staging');
  mkdirSync(stage);
  writeFileSync(installerPath, bytes);
  writeFileSync(sourcePath, 'mock source archive');
  tauriSigner(['sign', installerPath, '--app-version', version], signingEnv);
  const sig = readFileSync(`${installerPath}.sig`, 'utf8');
  assert.throws(() => verifyUpdaterSignature(Buffer.from('tampered'), sig, publicKey, version), /failed updater signature/);
  assert.throws(() => verifyUpdaterSignature(bytes, sig, newSigner().publicKey, version), /does not match/);
  assert.throws(() => verifyUpdaterSignature(bytes, sig, publicKey, '0.1.8'), /bind the installer/);

  const params = { stage, version, installerPath, sourcePath, publicKey, pubDate: new Date('2026-12-10T12:00:00Z') };
  writeReleaseAssets(params);
  assert.throws(() => writeReleaseAssets(params), { code: 'EEXIST' });
  const asset = name => readFileSync(join(stage, name));
  assert.deepEqual(asset(names.installer), bytes);
  assert.equal(asset(`${names.installer}.sig`).toString(), sig);
  assert.deepEqual(asset(names.source), readFileSync(sourcePath));
  assert.deepEqual(JSON.parse(asset('latest.json')), {
    version,
    pub_date: '2026-12-10T12:00:00.000Z',
    platforms: {
      'windows-x86_64': {
        url: 'https://github.com/CuminCom/WeiHuda_PC/releases/download/v0.1.9/WeiHuda_PC_0.1.9_x64-setup.exe',
        signature: sig.trim(),
      },
    },
  });
  const expectedChecksums = [names.installer, `${names.installer}.sig`, names.source, 'latest.json']
    .map(name => `${createHash('sha256').update(asset(name)).digest('hex')}  ${name}\n`).join('');
  assert.equal(asset(names.sums).toString(), expectedChecksums);

  // A valid signature without an app version must still be rejected.
  const legacyInstallerPath = join(temp, 'unversioned.exe');
  writeFileSync(legacyInstallerPath, bytes);
  tauriSigner(['sign', legacyInstallerPath], signingEnv);
  const legacySig = readFileSync(`${legacyInstallerPath}.sig`, 'utf8');
  assert.throws(() => verifyUpdaterSignature(bytes, legacySig, publicKey, version), /bind the installer/);
});
