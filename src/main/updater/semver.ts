export interface SemVer {
  major: number;
  minor: number;
  patch: number;
  prerelease: Array<string | number>;
}

export function parseSemver(input: string): SemVer | null {
  const value = input.trim().replace(/^v/i, '');
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(value);
  if (!match) return null;
  const [, major, minor, patch, prerelease] = match;
  const parsed: SemVer = {
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
    prerelease: [],
  };
  if (prerelease) {
    parsed.prerelease = prerelease.split('.').map((part) => {
      if (/^\d+$/.test(part)) return Number(part);
      return part;
    });
  }
  return parsed;
}

function compareIdentifiers(a: string | number, b: string | number): number {
  const aNumber = typeof a === 'number';
  const bNumber = typeof b === 'number';
  if (aNumber && bNumber) return a === b ? 0 : a < b ? -1 : 1;
  if (aNumber) return -1;
  if (bNumber) return 1;
  return a === b ? 0 : String(a) < String(b) ? -1 : 1;
}

/** 遵循 semver 2.0.0 的优先级比较。 */
export function compareSemver(a: string, b: string): number {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (!left || !right) throw new Error(`无效版本号: ${!left ? a : b}`);
  if (left.major !== right.major) return left.major < right.major ? -1 : 1;
  if (left.minor !== right.minor) return left.minor < right.minor ? -1 : 1;
  if (left.patch !== right.patch) return left.patch < right.patch ? -1 : 1;

  if (left.prerelease.length === 0 && right.prerelease.length === 0) return 0;
  if (left.prerelease.length === 0) return 1;
  if (right.prerelease.length === 0) return -1;

  const length = Math.max(left.prerelease.length, right.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = left.prerelease[index];
    const rightPart = right.prerelease[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    const compared = compareIdentifiers(leftPart, rightPart);
    if (compared !== 0) return compared;
  }
  return 0;
}

export function isNewerVersion(remote: string, local: string): boolean {
  return compareSemver(remote, local) > 0;
}

export function isPrerelease(version: string): boolean {
  return (parseSemver(version)?.prerelease.length ?? 0) > 0;
}
