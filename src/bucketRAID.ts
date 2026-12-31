import {
  type BucketConfig,
  clearCache,
  deleteFile,
  fileExists,
  getBucket,
  initBucket,
  listFiles,
  readBuffer,
  StorageError,
  writeFile,
} from "@pinta365/bucketfs";
import { BucketRAIDError } from "./errors.ts";
import {
  decodePart,
  encodePart,
  joinFile,
  type Part,
  type PartName,
  restorePart,
  splitFile,
} from "./part.ts";

/**
 * Configuration for BucketRAID buckets
 * Either specify as an array [A, B, P] or explicitly map each part to a bucket
 */
export type BucketRAIDConfig =
  | [string, string, string] // [bucketA, bucketB, bucketParity]
  | { A: string; B: string; P: string }; // Explicit mapping

/**
 * The state of a stored part.
 * - `ok`: The part is intact
 * - `missing`: The bucket works, but doesn't have the part
 * - `corrupt`: The content is damaged, or isn't the expected part
 * - `stale`: The part is intact, but belongs to another save than the other parts
 * - `unreachable`: The bucket failed to answer
 */
export type PartStatus =
  | "ok"
  | "missing"
  | "corrupt"
  | "stale"
  | "unreachable";

/**
 * The state of a file.
 * - `healthy`: All parts are intact
 * - `degraded`: The file can be loaded, but can't handle another failure
 * - `unavailable`: The file can't be loaded until more buckets can be reached
 * - `lost`: The file can't be restored
 * - `not-found`: The file doesn't exist
 */
export type FileStatus =
  | "healthy"
  | "degraded"
  | "unavailable"
  | "lost"
  | "not-found";

/** Result of saving a file */
export interface SaveResult {
  /** True if all three parts were stored, false if one bucket failed */
  healthy: boolean;
  /** The part that wasn't stored, if any */
  failedPart?: PartName;
  /** Why the part wasn't stored */
  error?: unknown;
}

/** Result of verifying a file */
export interface VerifyResult {
  /** The state of the file, after any repairs */
  status: FileStatus;
  /** The state of each part, after any repairs */
  parts: Record<PartName, PartStatus>;
  /** The parts that were repaired */
  repaired: PartName[];
  /** What is wrong with the parts that failed to be read or repaired */
  errors: Partial<Record<PartName, unknown>>;
}

/** Options for loading a file */
export interface LoadOptions {
  /**
   * Fail if the parity is missing, damaged or unreachable, even though the file itself is intact.
   * This reads the parity, so it makes loading slower. Default: false
   */
  requireParity?: boolean;
}

/** What was found when reading a part */
type ReadResult =
  | { status: "ok"; part: Part }
  | { status: "missing" }
  | { status: "corrupt" | "unreachable"; error: unknown };

const PART_NAMES: PartName[] = ["A", "B", "P"];

/**
 * BucketRAID - A fault-tolerant storage system using RAID-5 style XOR parity
 *
 * Splits data across 3 buckets: two data parts (A and B) and one parity part (A XOR B).
 * All operations work while any single bucket is failing, except for `delete`.
 */
export class BucketRAID {
  private readonly buckets: Record<PartName, string>;

  /**
   * Initialize all 3 buckets required for BucketRAID
   * @param configA Configuration for bucket A (first data part)
   * @param configB Configuration for bucket B (second data part)
   * @param configP Configuration for bucket P (parity part)
   * @param names Names for the buckets [nameA, nameB, nameP]. Required if any of them have the same bucketName
   * @returns Array of bucket names [nameA, nameB, nameP] that can be used to create BucketRAID instance
   * @throws Error if two buckets are the same or have the same name, or if initialization fails
   */
  static async initBuckets(
    configA: BucketConfig,
    configB: BucketConfig,
    configP: BucketConfig,
    names: [string, string, string] = [
      configA.bucketName,
      configB.bucketName,
      configP.bucketName,
    ],
  ): Promise<[string, string, string]> {
    assertDistinctNames(names);

    const configs = [configA, configB, configP];
    const locations = configs
      // Memory buckets are always separate
      .filter((config) => config.provider !== "memory")
      .map((config) =>
        JSON.stringify([
          config.provider,
          // Not a location for the filesystem provider
          config.provider === "fs" ? "" : config.bucketName,
          config.region,
          config.accountId,
          config.rootDirectory,
          // The same folder name can be used in different Dropbox accounts
          config.provider === "dropbox" ? config.credentials : undefined,
        ])
      );
    if (new Set(locations).size !== locations.length) {
      throw new Error(
        "BucketRAID requires 3 different buckets, but two configurations point to the same one",
      );
    }

    await Promise.all(configs.map((config, i) => initBucket(config, names[i])));

    return names;
  }

  /**
   * Creates a new BucketRAID instance
   * @param config Either an array of 3 bucket names [A, B, P] or an object { A: bucket, B: bucket, P: bucket }
   *               All buckets must be initialized before use (with BucketRAID.initBuckets() or BucketFS.initBucket)
   * @throws Error if config is invalid
   */
  constructor(config: BucketRAIDConfig) {
    if (Array.isArray(config)) {
      if (config.length !== 3) {
        throw new Error(
          `BucketRAID requires exactly 3 buckets, got ${config.length}`,
        );
      }
      const [A, B, P] = config;
      this.buckets = { A, B, P };
    } else {
      const { A, B, P } = config;
      this.buckets = { A, B, P };
    }

    const names = PART_NAMES.map((name) => this.buckets[name]);
    if (names.some((name) => !name)) {
      throw new Error("BucketRAID config must specify A, B, and P buckets");
    }
    assertDistinctNames(names);
  }

  /**
   * Saves data across 3 buckets using RAID-5 style XOR parity.
   *
   * The save succeeds if at least two parts are stored. Check `healthy` in the result to find out if all
   * were, and run `verify(filename, true)` when the failing bucket works again to restore the protection.
   * If the save fails, the previous version of the file is normally still intact.
   *
   * @param filename Name of the file to save
   * @param data Data to save
   * @returns Whether all parts were stored
   * @throws BucketRAIDError with code SAVE_FAILED if more than one bucket fails
   */
  async save(filename: string, data: Uint8Array): Promise<SaveResult> {
    const parts = splitFile(data);
    const results = await this.onAllBuckets(async (bucket, name) => {
      await writeFile(filename, await encodePart(name, parts[name]), bucket);
    });

    const failed = PART_NAMES.filter((_, i) =>
      results[i].status === "rejected"
    );
    const errors = getErrors(results);
    if (failed.length > 1) {
      throw new BucketRAIDError(
        "SAVE_FAILED",
        `Could not save ${filename}: ${failed.length} out of 3 buckets failed: ${
          describe(errors)
        }`,
        errors,
      );
    }
    return failed.length === 0
      ? { healthy: true }
      : { healthy: false, failedPart: failed[0], error: errors[0] };
  }

  /**
   * Loads data from buckets, and restores it if one part is missing, damaged, outdated or unreachable.
   * Only reads the parity when it is needed.
   *
   * @param filename Name of the file to load
   * @param options Options for loading
   * @returns File data, or null if the file doesn't exist
   * @throws BucketRAIDError with code DATA_LOSS or UNAVAILABLE if more than one part can't be used
   * @throws BucketRAIDError with code PARITY_MISSING if the parity can't be used and requireParity is set
   */
  async load(
    filename: string,
    options: LoadOptions = {},
  ): Promise<Uint8Array | null> {
    this.assertInitialized();
    const [A, B, earlyP] = await Promise.all([
      this.readPart(filename, "A"),
      this.readPart(filename, "B"),
      options.requireParity ? this.readPart(filename, "P") : undefined,
    ]);
    const halves = matchParts(A, B);
    if (halves && !earlyP) {
      return joinFile(...halves);
    }

    const parts = { A, B, P: earlyP ?? await this.readPart(filename, "P") };
    const { status, partStatus, errors, intact } = assess(parts);

    if (status === "not-found") {
      return null;
    }
    if (!intact) {
      const details = PART_NAMES.map((name) => `${name} is ${partStatus[name]}`)
        .join(", ");
      const [code, message] = status === "unavailable"
        ? ["UNAVAILABLE", "Too many buckets can't be reached"] as const
        : ["DATA_LOSS", "Data loss"] as const;
      const causes = Object.values(errors);
      throw new BucketRAIDError(
        code,
        `${message}: Cannot load ${filename} (${details})${
          causes.length ? `: ${describe(causes)}` : ""
        }`,
        causes,
      );
    }
    if (options.requireParity && partStatus.P !== "ok") {
      throw new BucketRAIDError(
        "PARITY_MISSING",
        `The parity of ${filename} is ${partStatus.P}. If another part fails, the file can't be restored`,
        "P" in errors ? [errors.P] : [],
      );
    }
    return joinFile(intact.A, intact.B);
  }

  /**
   * Reads and checks all three parts of a file.
   *
   * Clears the BucketFS caches of the three buckets, so that the stored parts are checked.
   *
   * @param filename Name of the file to verify
   * @param autoRecover If true, writes back parts that are missing, damaged or outdated. Default: false
   * @returns The state of the file and its parts, and what was repaired
   */
  async verify(
    filename: string,
    autoRecover: boolean = false,
  ): Promise<VerifyResult> {
    this.assertInitialized();
    PART_NAMES.forEach((name) => clearCache(this.buckets[name]));
    const [A, B, P] = await Promise.all(
      PART_NAMES.map((name) => this.readPart(filename, name)),
    );
    const { status, partStatus, errors, intact } = assess({ A, B, P });
    const result: VerifyResult = {
      status,
      parts: partStatus,
      repaired: [],
      errors,
    };

    // At most one part can be broken when the file is intact
    const broken = PART_NAMES.find((name) => partStatus[name] !== "ok");
    if (
      autoRecover && intact && broken && partStatus[broken] !== "unreachable"
    ) {
      try {
        await writeFile(
          filename,
          await encodePart(broken, intact[broken]),
          this.buckets[broken],
        );
        result.status = "healthy";
        result.parts[broken] = "ok";
        result.repaired.push(broken);
        delete result.errors[broken];
      } catch (error) {
        result.errors[broken] = error;
      }
    }

    return result;
  }

  /**
   * Deletes a file from all 3 buckets. Does nothing if the file doesn't exist.
   * @param filename Name of the file to delete
   * @throws BucketRAIDError with code DELETE_FAILED if any bucket fails. The others have then deleted their
   *         part, so delete the file again when the failing bucket works
   */
  async delete(filename: string): Promise<void> {
    const errors = getErrors(
      await this.onAllBuckets((bucket) => deleteFile(filename, bucket)),
    );
    if (errors.length > 0) {
      throw new BucketRAIDError(
        "DELETE_FAILED",
        `Could not delete ${filename} from ${errors.length} out of 3 buckets: ${
          describe(errors)
        }`,
        errors,
      );
    }
  }

  /**
   * Checks if any part of a file exists. Use verify() to find out if the file is intact.
   * @param filename Name of the file to check
   * @returns True if the file exists on at least one bucket, false otherwise
   * @throws BucketRAIDError with code UNAVAILABLE if too many buckets fail to tell
   */
  async exists(filename: string): Promise<boolean> {
    const results = await this.onAllBuckets((bucket) =>
      fileExists(filename, bucket)
    );
    if (results.some((r) => r.status === "fulfilled" && r.value)) {
      return true;
    }
    assertEnoughBuckets(results, `check if ${filename} exists`);
    return false;
  }

  /**
   * Lists all files across all 3 buckets
   * Returns a deduplicated list of filenames that exist on at least one bucket
   * @returns Sorted array of unique filenames
   * @throws BucketRAIDError with code UNAVAILABLE if more than one bucket fails
   */
  async listFiles(): Promise<string[]> {
    const results = await this.onAllBuckets((bucket) =>
      listFiles(undefined, bucket)
    );
    // Every saved file has parts on at least two buckets, so two lists are enough
    assertEnoughBuckets(results, "list files");
    const files = results.flatMap((r) =>
      r.status === "fulfilled" ? r.value : []
    );
    return Array.from(new Set(files)).sort();
  }

  /** Fail early for buckets that aren't initialized, that is a mistake and not an outage */
  private assertInitialized(): void {
    for (const name of PART_NAMES) {
      getBucket(this.buckets[name]);
    }
  }

  private async onAllBuckets<T>(
    operation: (bucket: string, name: PartName) => Promise<T>,
  ): Promise<PromiseSettledResult<T>[]> {
    this.assertInitialized();
    const results = await Promise.allSettled(
      PART_NAMES.map((name) => operation(this.buckets[name], name)),
    );
    getErrors(results).forEach(throwIfInvalidPath);
    return results;
  }

  private async readPart(
    filename: string,
    name: PartName,
  ): Promise<ReadResult> {
    let bytes: Uint8Array | null;
    try {
      bytes = await readBuffer(filename, this.buckets[name]);
    } catch (error) {
      throwIfInvalidPath(error);
      return { status: "unreachable", error };
    }
    if (bytes === null) {
      return { status: "missing" };
    }
    try {
      return { status: "ok", part: await decodePart(name, bytes) };
    } catch (error) {
      return { status: "corrupt", error };
    }
  }
}

/** An invalid filename is a mistake by the caller, not a failing bucket */
function throwIfInvalidPath(error: unknown): void {
  if (error instanceof StorageError && error.kind === "invalid-path") {
    throw error;
  }
}

/** What is known about a file after reading all its parts */
interface Assessment {
  status: FileStatus;
  partStatus: Record<PartName, PartStatus>;
  errors: Partial<Record<PartName, unknown>>;
  /** All parts of the file, where one may be restored. Undefined if the file can't be restored */
  intact?: Record<PartName, Part>;
}

/**
 * Find out which parts can be used. A file is intact if two parts from the same save are, which also
 * settles which version counts after a save that only reached some of the buckets.
 */
function assess(results: Record<PartName, ReadResult>): Assessment {
  let intact: Record<PartName, Part> | undefined;
  for (
    const [one, other, third] of [["A", "B", "P"], ["A", "P", "B"], [
      "B",
      "P",
      "A",
    ]] as PartName[][]
  ) {
    const pair = matchParts(results[one], results[other]);
    if (pair) {
      const restored = restorePart(third, ...pair);
      intact = {
        [one]: pair[0],
        [other]: pair[1],
        [third]: restored,
      } as Record<PartName, Part>;
      break;
    }
  }

  const partStatus = {} as Record<PartName, PartStatus>;
  const errors: Partial<Record<PartName, unknown>> = {};
  const usable = PART_NAMES.filter((name) => results[name].status === "ok");
  for (const name of PART_NAMES) {
    const result = results[name];
    partStatus[name] = result.status;
    if (result.status === "ok") {
      // Without two matching parts there is no telling which one is current
      const isStale = intact
        ? result.part.saveId !== intact.A.saveId
        : usable.length > 1;
      if (isStale) partStatus[name] = "stale";
    } else if (result.status !== "missing") {
      errors[name] = result.error;
    }
  }

  const count = (status: PartStatus) =>
    PART_NAMES.filter((name) => partStatus[name] === status).length;
  let status: FileStatus;
  if (intact) {
    status = count("ok") === 3 ? "healthy" : "degraded";
  } else if (count("missing") + count("unreachable") === 3) {
    // Every saved file has at least two parts, so it doesn't exist if two are missing
    status = count("missing") >= 2 ? "not-found" : "unavailable";
  } else {
    // An unreachable part can only help if there is a usable part to combine it with
    status = count("unreachable") > 0 &&
        usable.length + count("unreachable") >= 2
      ? "unavailable"
      : "lost";
  }
  return { status, partStatus, errors, intact };
}

/** Get two parts if both are usable and belong to the same save */
function matchParts(
  one: ReadResult,
  other: ReadResult,
): [Part, Part] | undefined {
  if (
    one.status === "ok" && other.status === "ok" &&
    one.part.saveId === other.part.saveId
  ) {
    return [one.part, other.part];
  }
}

function assertDistinctNames(names: string[]): void {
  if (new Set(names).size !== names.length) {
    throw new Error(
      `BucketRAID requires 3 buckets with different names, got ${
        names.join(", ")
      }`,
    );
  }
}

function assertEnoughBuckets(
  results: PromiseSettledResult<unknown>[],
  action: string,
): void {
  const errors = getErrors(results);
  if (errors.length > 1) {
    throw new BucketRAIDError(
      "UNAVAILABLE",
      `Could not ${action}: ${errors.length} out of 3 buckets failed: ${
        describe(errors)
      }`,
      errors,
    );
  }
}

function getErrors(results: PromiseSettledResult<unknown>[]): unknown[] {
  return results.flatMap((r) => r.status === "rejected" ? [r.reason] : []);
}

function describe(errors: unknown[]): string {
  return errors.map((error) =>
    error instanceof Error ? error.message : String(error)
  ).join("; ");
}
