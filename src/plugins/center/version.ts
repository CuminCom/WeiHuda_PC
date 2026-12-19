function compareNumericIdentifiers(left: string, right: string): number {
  return left.length === right.length ? left.localeCompare(right) : left.length - right.length;
}

/** Compare valid SemVer versions; build metadata has no precedence. */
export function isNewerVersion(candidate: string, current: string): boolean {
  const parse = (value: string) => /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(value);
  const next = parse(candidate);
  const installed = parse(current);
  if (!next || !installed) return false;

  for (let index = 1; index <= 3; index++) {
    const comparison = compareNumericIdentifiers(next[index], installed[index]);
    if (comparison !== 0) return comparison > 0;
  }

  const nextPre = next[4]?.split('.');
  const installedPre = installed[4]?.split('.');
  if (!nextPre) return !!installedPre;
  if (!installedPre) return false;

  for (let index = 0; index < Math.max(nextPre.length, installedPre.length); index++) {
    const left = nextPre[index];
    const right = installedPre[index];
    if (left === undefined) return false;
    if (right === undefined) return true;
    if (left === right) continue;
    const leftNumeric = /^\d+$/.test(left);
    const rightNumeric = /^\d+$/.test(right);
    if (leftNumeric && rightNumeric) return compareNumericIdentifiers(left, right) > 0;
    if (leftNumeric !== rightNumeric) return !leftNumeric;
    return left > right;
  }
  return false;
}
