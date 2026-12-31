import { spawnSync } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { prepareEnrollmentRuntime } from './enrollment-runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const repo = 'https://github.com/CuminCom/WeiHuda_PC';
const target = 'x86_64-pc-windows-msvc';
const platform = 'windows-x86_64';

export function releaseVersion(packageVersion, tauriVersion, cargoVersion) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(packageVersion)
      || packageVersion !== tauriVersion || packageVersion !== cargoVersion) {
    throw new Error('Set the same stable X.Y.Z version in package.json, tauri.conf.json and Cargo.toml.');
  }
  return packageVersion;
}

function minisignLines(text) {
  return Buffer.from(text.trim(), 'base64').toString('utf8').trimEnd().split(/\r?\n/);
}

function updaterPublicKey(text) {
  const [comment, blob, ...extra] = minisignLines(text);
  const raw = Buffer.from(blob ?? '', 'base64');
  if (!comment.startsWith('untrusted comment: ') || extra.length !== 0
      || raw.length !== 42 || raw.subarray(0, 2).toString() !== 'Ed') {
    throw new Error('TAURI_UPDATER_PUBLIC_KEY must contain the base64 value from the Tauri signer .pub file.');
  }
  const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw.subarray(10)]);
  return { id: raw.subarray(2, 10), key: createPublicKey({ key: spki, format: 'der', type: 'spki' }) };
}

export function verifyUpdaterSignature(installerBytes, signature, publicKey, version) {
  const { id, key } = updaterPublicKey(publicKey);
  const [untrusted, blob, trusted, globalBlob, ...extra] = minisignLines(signature);
  const raw = Buffer.from(blob ?? '', 'base64');
  const global = Buffer.from(globalBlob ?? '', 'base64');
  const trustedPrefix = 'trusted comment: ';
  if (!untrusted.startsWith('untrusted comment: ') || !trusted?.startsWith(trustedPrefix)
      || extra.length !== 0 || raw.length !== 74 || raw.subarray(0, 2).toString() !== 'ED'
      || global.length !== 64) {
    throw new Error('The NSIS .sig is not a Tauri Minisign signature.');
  }
  if (!raw.subarray(2, 10).equals(id)) {
    throw new Error('The signing key does not match TAURI_UPDATER_PUBLIC_KEY.');
  }
  const detached = raw.subarray(10);
  const comment = trusted.slice(trustedPrefix.length);
  const digest = createHash('blake2b512').update(installerBytes).digest();
  if (!verify(null, digest, key, detached)
      || !verify(null, Buffer.concat([detached, Buffer.from(comment)]), key, global)) {
    throw new Error('The NSIS bytes or trusted comment failed updater signature verification.');
  }
  const versions = comment.split('\t').filter(field => field.startsWith('version:'));
  if (versions.length !== 1 || versions[0] !== `version:${version}`) {
    throw new Error(`The trusted signature comment must bind the installer to version ${version}.`);
  }
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function releaseNames(version) {
  return {
    installer: `WeiHuda_PC_${version}_x64-setup.exe`,
    source: `WeiHuda_PC_${version}-source.zip`,
    sums: `SHA256SUMS-${version}.txt`,
  };
}

export function writeReleaseAssets({ stage, version, installerPath, sourcePath, publicKey, pubDate = new Date() }) {
  const names = releaseNames(version);
  const signatureName = `${names.installer}.sig`;
  const installer = readFileSync(installerPath);
  const signatureFile = readFileSync(`${installerPath}.sig`);
  const signature = signatureFile.toString('utf8').trim();
  const source = readFileSync(sourcePath);
  verifyUpdaterSignature(installer, signature, publicKey, version);

  const feed = {
    version,
    pub_date: pubDate.toISOString(),
    platforms: {
      [platform]: { url: `${repo}/releases/download/v${version}/${names.installer}`, signature },
    },
  };
  const feedBytes = Buffer.from(`${JSON.stringify(feed, null, 2)}\n`);
  const assets = new Map([
    [names.installer, installer],
    [signatureName, signatureFile],
    [names.source, source],
    ['latest.json', feedBytes],
  ]);
  const checksums = [...assets].map(([name, bytes]) => `${sha256(bytes)}  ${name}`).join('\n');
  assets.set(names.sums, Buffer.from(`${checksums}\n`));
  for (const [name, bytes] of assets) {
    writeFileSync(join(stage, name), bytes, { flag: 'wx' });
  }
}

function run(command, args, env) {
  const result = spawnSync(command, args, { cwd: root, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Build command failed (${result.signal ?? result.status}).`);
}

function ensureNewDirectory(path) {
  if (existsSync(path)) throw new Error(`Release directory already exists: ${path}`);
}

function buildRelease() {
  if (process.platform !== 'win32') throw new Error('The official x64 NSIS release requires Windows.');
  const publicKey = process.env.TAURI_UPDATER_PUBLIC_KEY?.trim();
  if (!publicKey || !process.env.TAURI_SIGNING_PRIVATE_KEY?.trim()) {
    throw new Error('Set TAURI_UPDATER_PUBLIC_KEY and TAURI_SIGNING_PRIVATE_KEY in the build environment.');
  }
  updaterPublicKey(publicKey);
  const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const tauri = JSON.parse(readFileSync(join(root, 'src-tauri/tauri.conf.json'), 'utf8'));
  const cargo = readFileSync(join(root, 'src-tauri/Cargo.toml'), 'utf8');
  const cargoPackage = cargo.match(/^\[package\]\s*\r?\n([^[]*)/m)?.[1];
  const cargoVersion = cargoPackage?.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
  const version = releaseVersion(packageJson.version, tauri.version, cargoVersion);
  if (tauri.identifier !== 'org.weihuda.desktop' || tauri.bundle?.windows?.nsis?.installMode !== 'currentUser') {
    throw new Error('Expected the official org.weihuda.desktop currentUser NSIS configuration.');
  }

  const updater = tauri.plugins?.updater;
  if (tauri.bundle.createUpdaterArtifacts !== false || updater?.pubkey !== ''
      || updater.requireSignedVersion !== true
      || updater.endpoints?.length !== 1
      || updater.endpoints[0] !== `${repo}/releases/latest/download/latest.json`) {
    throw new Error('Expected the official update endpoint, version-bound signatures and disabled updater signing in the base Tauri config.');
  }

  const finalDir = join(root, 'release', `v${version}`);
  const stage = join(root, 'release', '.installer-release-staging');
  ensureNewDirectory(finalDir);
  mkdirSync(join(root, 'release'), { recursive: true });
  mkdirSync(stage); // Exclusive across official builds sharing docs/corresponding-source.zip.
  const names = releaseNames(version);
  let complete = false;
  try {
    const runtimeStage = mkdtempSync(join(root, 'release', '.enrollment-runtime-'));
    const runtime = join(runtimeStage, 'enrollment-runtime');
    prepareEnrollmentRuntime(root, runtime);
    const sourcePath = join(root, 'docs/corresponding-source.zip');
    const buildEnv = { ...process.env, CARGO_TARGET_DIR: join(root, 'src-tauri/target') };
    const sourceEnv = { ...buildEnv };
    for (const key of Object.keys(sourceEnv)) {
      if (/^(TAURI_SIGNING_|TAURI_UPDATER_PUBLIC_KEY$)/i.test(key)) delete sourceEnv[key];
    }
    run('pwsh', ['-NoProfile', '-File', join(root, 'scripts/source-archive.ps1')], sourceEnv);
    // Keep the official override out of the checkout, source archive and release assets.
    const config = JSON.stringify({
      bundle: { createUpdaterArtifacts: true, resources: { [runtime]: 'enrollment-runtime/' } },
      plugins: { updater: { pubkey: publicKey } },
    });
    const installerPath = join(buildEnv.CARGO_TARGET_DIR, target, 'release/bundle/nsis', `${tauri.productName}_${version}_x64-setup.exe`);
    const started = Date.now();
    run(process.execPath, [join(root, 'node_modules/@tauri-apps/cli/tauri.js'),
      'build', '--ci', '--target', target, '--bundles', 'nsis', '--features', 'plugin-evaluation-submit,enrollment-plugin-host', '--config', config, '--', '--locked'], buildEnv);
    for (const artifact of [installerPath, `${installerPath}.sig`]) {
      if (!existsSync(artifact) || statSync(artifact).mtimeMs < started) {
        throw new Error(`The current Tauri build did not produce a fresh artifact: ${artifact}`);
      }
    }
    writeReleaseAssets({ stage, version, installerPath, sourcePath, publicKey });
    ensureNewDirectory(finalDir);
    renameSync(stage, finalDir);
    complete = true;
    console.log(`GitHub Release v${version} assets: ${finalDir}`);
  } finally {
    if (!complete) {
      for (const name of [names.installer, `${names.installer}.sig`, names.source, names.sums, 'latest.json']) {
        const path = join(stage, name);
        if (existsSync(path)) unlinkSync(path);
      }
      rmdirSync(stage);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    buildRelease();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
