/**
 * BucketRAID - A fault-tolerant storage system using RAID-5 style XOR parity
 *
 * Splits data across 3 BucketFS buckets with automatic recovery from single bucket failures.
 */

export { BucketRAID, type BucketRAIDConfig } from "./src/bucketRAID.ts";
export type { BucketConfig } from "@pinta365/bucketfs";
export { initBucket, resetBucket } from "@pinta365/bucketfs";
