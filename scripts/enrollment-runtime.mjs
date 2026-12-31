import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const runtimeVersion = '24.18.0';
const nodeSha256 = '9a4eb5f1c29c6a2e93852ead46b999e284a6a5ca8bab4d4e241d587d025a52de';
const licenseSha256 = '148eacf7863ef4329224a29398623077200a27194aa075569faf4a0a85566ca5';

export function prepareEnrollmentRuntime(root, output) {
  const node = process.env.WEIHUDA_ENROLLMENT_NODE_EXE || process.execPath;
  const license = process.env.WEIHUDA_ENROLLMENT_NODE_LICENSE;
  const digest = createHash('sha256').update(readFileSync(node)).digest('hex');
  if (digest !== nodeSha256) {
    throw new Error(`Provide the official Windows x64 Node.js v${runtimeVersion} binary via WEIHUDA_ENROLLMENT_NODE_EXE.`);
  }
  if (!license || createHash('sha256').update(readFileSync(license)).digest('hex') !== licenseSha256) {
    throw new Error(`Provide LICENSE from the official Node.js v${runtimeVersion} distribution via WEIHUDA_ENROLLMENT_NODE_LICENSE.`);
  }
  mkdirSync(output);
  copyFileSync(node, join(output, 'node.exe'));
  copyFileSync(license, join(output, 'LICENSE-Node.js'));
  for (const file of ['live-school.cjs', 'live-navigation.cjs']) {
    copyFileSync(join(root, 'enrollment-preview', file), join(output, file));
  }

  const { packages } = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  for (const name of ['playwright', 'playwright-core']) {
    const source = join(root, 'node_modules', name);
    const { name: installedName, version } = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
    if (installedName !== name || version !== packages[`node_modules/${name}`]?.version) {
      throw new Error(`Restore the locked ${name} dependency before bundling.`);
    }
    cpSync(source, join(output, 'node_modules', name), {
      recursive: true,
      filter: path => {
        if (lstatSync(path).isSymbolicLink()) throw new Error(`Unexpected link in the ${name} package.`);
        return true;
      },
    });
  }
}
