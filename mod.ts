/**
 * BucketRAID - A fault-tolerant storage system using RAID-5 style XOR parity
 *
 * Splits data across 3 BucketFS buckets with automatic recovery from single bucket failures.
 */

export {
  BucketRAID,
  type BucketRAIDConfig,
  type FileStatus,
  type LoadOptions,
  type PartStatus,
  type SaveResult,
  type VerifyResult,
} from "./src/bucketRAID.ts";
export { BucketRAIDError, type BucketRAIDErrorCode } from "./src/errors.ts";
export type { PartName } from "./src/part.ts";
export type { BucketConfig } from "@pinta365/bucketfs";
export { initBucket, resetBucket } from "@pinta365/bucketfs";
