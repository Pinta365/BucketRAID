import {
  type BucketConfig,
  deleteFile,
  fileExists,
  initBucket,
  listFiles,
  readBuffer,
  writeFile,
} from "@pinta365/bucketfs";

/**
 * Configuration for BucketRAID buckets
 * Either specify as an array [A, B, P] or explicitly map each part to a bucket
 */
export type BucketRAIDConfig =
  | [string, string, string] // [bucketA, bucketB, bucketParity]
  | { A: string; B: string; P: string }; // Explicit mapping

/**
 * BucketRAID - A fault-tolerant storage system using RAID-5 style XOR parity
 *
 * Splits data across 3 buckets: two data parts (A and B) and one parity part (A XOR B).
 * Can recover from the failure of any single bucket.
 */
export class BucketRAID {
  private readonly bucketA: string;
  private readonly bucketB: string;
  private readonly bucketP: string;

  /**
   * Initialize all 3 buckets required for BucketRAID
   * @param configA Configuration for bucket A (first data part)
   * @param configB Configuration for bucket B (second data part)
   * @param configP Configuration for bucket P (parity part)
   * @param names Optional names for the buckets [nameA, nameB, nameP]. If not provided, uses bucketName from configs
   * @returns Array of bucket names [nameA, nameB, nameP] that can be used to create BucketRAID instance
   * @throws Error if initialization fails
   */
  static async initBuckets(
    configA: BucketConfig,
    configB: BucketConfig,
    configP: BucketConfig,
    names?: [string, string, string],
  ): Promise<[string, string, string]> {
    const [nameA, nameB, nameP] = names || [
      configA.bucketName,
      configB.bucketName,
      configP.bucketName,
    ];

    await Promise.all([
      initBucket(configA, nameA),
      initBucket(configB, nameB),
      initBucket(configP, nameP),
    ]);

    return [nameA, nameB, nameP];
  }

  /**
   * Creates a new BucketRAID instance
   * @param config Either an array of 3 bucket names [A, B, P] or an object { A: bucket, B: bucket, P: bucket }
   *               All buckets must be pre-initialized (use BucketRAID.initBuckets() or BucketFS.initBucket)
   * @throws Error if config is invalid
   */
  constructor(config: BucketRAIDConfig) {
    if (Array.isArray(config)) {
      if (config.length !== 3) {
        throw new Error(
          `BucketRAID requires exactly 3 buckets, got ${config.length}`,
        );
      }
      this.bucketA = config[0];
      this.bucketB = config[1];
      this.bucketP = config[2];
    } else {
      if (!config.A || !config.B || !config.P) {
        throw new Error(
          "BucketRAID config object must specify A, B, and P buckets",
        );
      }
      this.bucketA = config.A;
      this.bucketB = config.B;
      this.bucketP = config.P;
    }
  }

  /**
   * XORs two byte arrays element-wise
   * If lengths differ, pads the shorter array with zeros
   * @param a First byte array
   * @param b Second byte array
   * @returns New Uint8Array containing the XOR result
   */
  private xor(a: Uint8Array, b: Uint8Array): Uint8Array {
    const maxLength = Math.max(a.length, b.length);
    const result = new Uint8Array(maxLength);

    for (let i = 0; i < maxLength; i++) {
      const aVal = i < a.length ? a[i] : 0;
      const bVal = i < b.length ? b[i] : 0;
      result[i] = aVal ^ bVal;
    }

    return result;
  }

  /**
   * Splits data into two halves
   * For odd-length data, the first half gets the extra byte
   * @param data Data to split
   * @returns Tuple [Part A, Part B]
   */
  private split(data: Uint8Array): [Uint8Array, Uint8Array] {
    const midPoint = Math.ceil(data.length / 2);
    const partA = data.slice(0, midPoint);
    const partB = data.slice(midPoint);
    return [partA, partB];
  }

  /**
   * Merges two halves back into original data
   * @param a Part A
   * @param b Part B
   * @returns Merged Uint8Array
   */
  private merge(a: Uint8Array, b: Uint8Array): Uint8Array {
    const result = new Uint8Array(a.length + b.length);
    result.set(a, 0);
    result.set(b, a.length);
    return result;
  }

  /**
   * Saves data across 3 buckets using RAID-5 style XOR parity
   * @param filename Name of the file to save
   * @param data Data to save
   * @throws Error if write operations fail
   */
  async save(filename: string, data: Uint8Array): Promise<void> {
    const [partA, partB] = this.split(data);
    const parity = this.xor(partA, partB);

    await Promise.all([
      writeFile(filename, partA, this.bucketA),
      writeFile(filename, partB, this.bucketB),
      writeFile(filename, parity, this.bucketP),
    ]);
  }

  /**
   * Loads data from buckets with automatic recovery if one bucket fails
   * Optimized: Only reads Parity data when needed, but always verifies Parity exists for data integrity
   * @param filename Name of the file to load
   * @param verifyParity Whether to verify parity exists (default: true). Set to false to skip verification for performance.
   * @returns File data, or null if file doesn't exist on any bucket
   * @throws Error if more than 1 bucket fails (data loss scenario)
   * @throws Error if verifyParity is true and parity doesn't exist (data integrity risk)
   */
  async load(
    filename: string,
    verifyParity: boolean = true,
  ): Promise<Uint8Array | null> {
    const [partA, partB, parityExists] = await Promise.all([
      readBuffer(filename, this.bucketA),
      readBuffer(filename, this.bucketB),
      verifyParity ? fileExists(filename, this.bucketP) : Promise.resolve(true),
    ]);

    if (partA !== null && partB !== null) {
      if (verifyParity && !parityExists) {
        throw new Error(
          `Data integrity risk: Parity missing for ${filename}. Data is unprotected - if A or B fails, recovery will be impossible.`,
        );
      }
      return this.merge(partA, partB);
    }

    const parity = await readBuffer(filename, this.bucketP);

    const nullCount = [partA, partB, parity].filter((x) => x === null).length;

    if (nullCount === 3) {
      return null;
    }

    if (nullCount > 1) {
      throw new Error(
        `Data loss: ${nullCount} out of 3 buckets failed. Cannot recover data for ${filename}`,
      );
    }

    if (partA === null && partB !== null && parity !== null) {
      const recoveredA = this.xor(parity, partB);
      return this.merge(recoveredA, partB);
    }

    if (partB === null && partA !== null && parity !== null) {
      let recoveredB = this.xor(parity, partA);
      if (
        recoveredB.length === partA.length && recoveredB.length > 0 &&
        recoveredB[recoveredB.length - 1] === 0
      ) {
        recoveredB = recoveredB.slice(0, recoveredB.length - 1);
      }
      return this.merge(partA, recoveredB);
    }

    throw new Error(`Unexpected state when loading ${filename}`);
  }

  /**
   * Verifies that parity exists for a file (health check)
   * Useful for ensuring data integrity without reading the full file
   * @param filename Name of the file to verify
   * @returns True if parity exists, false otherwise
   */
  async verifyParity(filename: string): Promise<boolean> {
    return await fileExists(filename, this.bucketP);
  }

  /**
   * Verifies all parts (A, B, and Parity) exist for a file
   * @param filename Name of the file to verify
   * @param autoRecover If true, automatically recovers and writes back any missing parts that can be recovered
   * @returns Object with status of each part and recovery information
   */
  async verify(
    filename: string,
    autoRecover: boolean = false,
  ): Promise<{
    partA: boolean;
    partB: boolean;
    parity: boolean;
    healthy: boolean; // True if at least 2 parts exist (can recover from 1 failure)
    recovered?: {
      partA?: boolean; // True if A was recovered
      partB?: boolean; // True if B was recovered
      parity?: boolean; // True if Parity was recovered
    };
  }> {
    const [partA, partB, parity] = await Promise.all([
      fileExists(filename, this.bucketA),
      fileExists(filename, this.bucketB),
      fileExists(filename, this.bucketP),
    ]);

    const existingCount = [partA, partB, parity].filter((x) => x).length;
    const healthy = existingCount >= 2;

    const result: {
      partA: boolean;
      partB: boolean;
      parity: boolean;
      healthy: boolean;
      recovered?: {
        partA?: boolean;
        partB?: boolean;
        parity?: boolean;
      };
    } = { partA, partB, parity, healthy };

    if (autoRecover && existingCount >= 2) {
      const recovered: {
        partA?: boolean;
        partB?: boolean;
        parity?: boolean;
      } = {};

      if (!partA && partB && parity) {
        const [partBData, parityData] = await Promise.all([
          readBuffer(filename, this.bucketB),
          readBuffer(filename, this.bucketP),
        ]);
        if (partBData !== null && parityData !== null) {
          const recoveredA = this.xor(parityData, partBData);
          await writeFile(filename, recoveredA, this.bucketA);
          recovered.partA = true;
          result.partA = true;
        }
      }

      if (!partB && partA && parity) {
        const [partAData, parityData] = await Promise.all([
          readBuffer(filename, this.bucketA),
          readBuffer(filename, this.bucketP),
        ]);
        if (partAData !== null && parityData !== null) {
          let recoveredB = this.xor(parityData, partAData);
          if (
            recoveredB.length === partAData.length && recoveredB.length > 0 &&
            recoveredB[recoveredB.length - 1] === 0
          ) {
            recoveredB = recoveredB.slice(0, recoveredB.length - 1);
          }
          await writeFile(filename, recoveredB, this.bucketB);
          recovered.partB = true;
          result.partB = true;
        }
      }

      if (!parity && partA && partB) {
        const [partAData, partBData] = await Promise.all([
          readBuffer(filename, this.bucketA),
          readBuffer(filename, this.bucketB),
        ]);
        if (partAData !== null && partBData !== null) {
          const recoveredParity = this.xor(partAData, partBData);
          await writeFile(filename, recoveredParity, this.bucketP);
          recovered.parity = true;
          result.parity = true;
        }
      }

      if (Object.keys(recovered).length > 0) {
        result.recovered = recovered;
        result.healthy = true;
      }
    }

    return result;
  }

  /**
   * Deletes a file from all 3 buckets
   * @param filename Name of the file to delete
   * @throws Error if delete operations fail
   */
  async delete(filename: string): Promise<void> {
    await Promise.allSettled([
      deleteFile(filename, this.bucketA),
      deleteFile(filename, this.bucketB),
      deleteFile(filename, this.bucketP),
    ]);
  }

  /**
   * Checks if a file exists on any of the 3 buckets
   * @param filename Name of the file to check
   * @returns True if file exists on at least one bucket, false otherwise
   */
  async exists(filename: string): Promise<boolean> {
    const [existsA, existsB, existsP] = await Promise.all([
      fileExists(filename, this.bucketA),
      fileExists(filename, this.bucketB),
      fileExists(filename, this.bucketP),
    ]);
    return existsA || existsB || existsP;
  }

  /**
   * Lists all files across all 3 buckets
   * Returns a deduplicated list of filenames that exist on at least one bucket
   * @returns Array of unique filenames
   */
  async listFiles(): Promise<string[]> {
    const [filesA, filesB, filesP] = await Promise.all([
      listFiles(undefined, this.bucketA),
      listFiles(undefined, this.bucketB),
      listFiles(undefined, this.bucketP),
    ]);

    const allFiles = new Set<string>();
    filesA.forEach((f) => allFiles.add(f));
    filesB.forEach((f) => allFiles.add(f));
    filesP.forEach((f) => allFiles.add(f));

    return Array.from(allFiles).sort();
  }
}
