/**
 * The shape a release version must have before it is trusted anywhere — it
 * names folders and lands in the update .bat files, where anything but a
 * plain semver could inject a command.
 */
const RELEASE_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;

export function isReleaseVersion(value: string): boolean {
  return RELEASE_VERSION.test(value);
}
