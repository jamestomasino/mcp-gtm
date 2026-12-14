import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  statSync
} from "node:fs";
import {
  basename,
  delimiter,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep
} from "node:path";
import { IoError, ValidationError } from "./errors.js";

const MAX_EXPORT_BYTES = 32 * 1024 * 1024;
const MAX_EXPORT_DEPTH = 128;

function checkJsonDepth(json: string): void {
  let inString = false;
  let depth = 0;
  for (let index = 0; index < json.length; index++) {
    const character = json[index];
    if (inString) {
      if (character === "\\") index++;
      else if (character === '"') inString = false;
    } else if (character === '"') {
      inString = true;
    } else if (character === "{" || character === "[") {
      if (++depth > MAX_EXPORT_DEPTH) {
        throw new ValidationError(
          `GTM container JSON exceeds ${MAX_EXPORT_DEPTH} levels of nesting.`
        );
      }
    } else if (character === "}" || character === "]") {
      depth--;
    }
  }
}

export class GtmFilePolicy {
  private readonly roots: string[];

  constructor(configuredRoots = process.env.GTM_FILE_ROOTS) {
    this.roots =
      configuredRoots?.split(delimiter).map((root) => {
        if (!root.trim()) {
          throw new IoError(
            "GTM_FILE_ROOTS must contain existing directory paths."
          );
        }
        const canonicalRoot = realpathSync(root);
        if (!statSync(canonicalRoot).isDirectory()) {
          throw new IoError(
            "GTM_FILE_ROOTS must contain existing directory paths."
          );
        }
        return canonicalRoot;
      }) ?? [];
  }

  private requireAllowed(path: string): void {
    const allowed = this.roots.some((root) => {
      const fromRoot = relative(root, path);
      return (
        fromRoot !== ".." &&
        !fromRoot.startsWith(`..${sep}`) &&
        !isAbsolute(fromRoot)
      );
    });
    if (!allowed) throw new IoError("File path is outside GTM_FILE_ROOTS.");
  }

  readJson(filePath: string): unknown {
    const path = this.roots.length ? realpathSync(filePath) : resolve(filePath);
    if (this.roots.length) this.requireAllowed(path);
    if (!statSync(path).isFile()) {
      throw new IoError("GTM input must be a regular file.");
    }

    const flags =
      constants.O_RDONLY |
      (constants.O_NONBLOCK ?? 0) |
      (this.roots.length ? (constants.O_NOFOLLOW ?? 0) : 0);
    const descriptor = openSync(path, flags);
    let json: string;
    try {
      const stats = fstatSync(descriptor);
      if (!stats.isFile())
        throw new IoError("GTM input must be a regular file.");
      if (stats.size > MAX_EXPORT_BYTES) {
        throw new ValidationError("GTM export exceeds the 32 MiB input limit.");
      }
      // An extra byte detects growth without allocating or reading an unbounded file.
      const buffer = Buffer.allocUnsafe(stats.size + 1);
      let count = 0;
      while (count < buffer.length) {
        const bytes = readSync(
          descriptor,
          buffer,
          count,
          buffer.length - count,
          null
        );
        if (bytes === 0) break;
        count += bytes;
      }
      if (count !== stats.size) {
        throw new IoError("GTM export changed size while it was being read.");
      }
      json = buffer.toString("utf8", 0, count);
    } finally {
      closeSync(descriptor);
    }
    checkJsonDepth(json);
    try {
      return JSON.parse(json);
    } catch {
      throw new ValidationError("Invalid GTM container JSON.");
    }
  }

  exportDestination(filePath: string): string {
    const destination = resolve(filePath);
    if (!this.roots.length) return destination;

    const parent = realpathSync(dirname(destination));
    this.requireAllowed(parent);
    const target = join(parent, basename(destination));
    const info = lstatSync(target, { throwIfNoEntry: false });
    if (info && !info.isFile()) {
      throw new IoError(
        "GTM export destination must be a regular file or a new path."
      );
    }
    return target;
  }
}
