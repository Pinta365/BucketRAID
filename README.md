# BucketRAID

A fault-tolerant storage system using RAID-5 style XOR parity across multiple
BucketFS buckets. BucketRAID splits your data across 3 buckets (two data parts
and one parity part), enabling automatic recovery from any single bucket
failure.

## How the Recovery Works

When you save data, BucketRAID splits it into two parts (A and B) and calculates
a parity part (A XOR B). All three parts are stored on separate buckets. During
file load, if any single bucket fails:

- **If A is missing**: Recover A = Parity XOR B, then merge with B
- **If B is missing**: Recover B = Parity XOR A, then merge with A
- **If Parity is missing**: By default, throws error (data integrity risk). If
  verification is disabled, can still read by merging A and B, but data is
  unprotected

Since XOR is reversible (A XOR B XOR B = A), you can always recover the missing
part using the other two. This provides automatic, transparent recovery without
any manual intervention.

**Storage Efficiency**: For 100MB of data, BucketRAID stores 50MB (A) + 50MB
(B) + 50MB (Parity) = 150MB total (50% overhead). Full replication would require
300MB (200% overhead) for the same fault tolerance.

## Quick Start

```typescript
import { BucketRAID } from "@bucketraid";

// Initialize all 3 buckets across different cloud providers
const [bucketA, bucketB, bucketP] = await BucketRAID.initBuckets(
  {
    provider: "aws-s3",
    bucketName: "my-data-bucket-a",
    region: "us-east-1",
    credentials: {
      accessKeyId: "your-access-key",
      secretAccessKey: "your-secret-key",
    },
  },
  {
    provider: "cf-r2",
    bucketName: "my-data-bucket-b",
    accountId: "your-account-id",
    credentials: {
      accessKeyId: "your-access-key",
      secretAccessKey: "your-secret-key",
    },
  },
  {
    provider: "gcs",
    bucketName: "my-parity-bucket",
    projectId: "your-project-id",
    credentials: {
      clientEmail: "your-service-account",
      privateKey: "your-private-key",
    },
  },
);

// Create BucketRAID instance
const raid = new BucketRAID([bucketA, bucketB, bucketP]);

// Save data
const data = new Uint8Array([1, 2, 3, 4, 5]);
await raid.save("myfile.bin", data);

// Load data (with automatic recovery if one bucket fails)
const loaded = await raid.load("myfile.bin");
console.log(loaded); // Uint8Array [1, 2, 3, 4, 5]
```

### Recovery Scenarios

1. **Both A and B available**: Simply merge them (Parity is verified to exist
   but not read)
2. **A missing, B and Parity available**: Recover A = Parity XOR B
3. **B missing, A and Parity available**: Recover B = Parity XOR A
4. **Parity missing, A and B available**: By default, throws error (data
   integrity risk). Can be disabled with `verifyParity: false`
5. **2+ buckets fail**: Data loss (cannot recover)

## API Reference

### Static Methods

#### `BucketRAID.initBuckets(configA, configB, configP, names?): Promise<[string, string, string]>`

Initialize all 3 buckets required for BucketRAID. This is the recommended way to
set up buckets.

```typescript
// Using cloud providers
const [bucketA, bucketB, bucketP] = await BucketRAID.initBuckets(
  {
    provider: "aws-s3",
    bucketName: "my-bucket-a",
    region: "us-east-1",
    credentials: { accessKeyId: "...", secretAccessKey: "..." },
  },
  {
    provider: "cf-r2",
    bucketName: "my-bucket-b",
    accountId: "...",
    credentials: { accessKeyId: "...", secretAccessKey: "..." },
  },
  {
    provider: "gcs",
    bucketName: "my-bucket-p",
    projectId: "...",
    credentials: { clientEmail: "...", privateKey: "..." },
  },
);

// With custom bucket instance names
const [a, b, p] = await BucketRAID.initBuckets(
  {
    provider: "aws-s3",
    bucketName: "my-storage",
    region: "us-west-2",
    credentials: { accessKeyId: "...", secretAccessKey: "..." },
  },
  {
    provider: "aws-s3",
    bucketName: "my-storage",
    region: "eu-west-1",
    credentials: { accessKeyId: "...", secretAccessKey: "..." },
  },
  {
    provider: "aws-s3",
    bucketName: "my-storage",
    region: "ap-southeast-1",
    credentials: { accessKeyId: "...", secretAccessKey: "..." },
  },
  ["us-west-bucket", "eu-west-bucket", "ap-southeast-bucket"],
);
```

### Constructor

```typescript
// Array syntax (A, B, P in order)
const raid = new BucketRAID(["bucket-a", "bucket-b", "bucket-p"]);

// Object syntax (explicit mapping - useful for cost optimization)
const raid = new BucketRAID({
  A: "premium-bucket",
  B: "premium-bucket",
  P: "cheap-bucket", // Parity on cheaper storage (only read when A or B fails)
});
```

**Performance Note**: Since Parity is only read when A or B is missing, you can
safely put it on slower/cheaper storage. Normal reads only access A and B,
making them faster.

### Methods

#### `save(filename: string, data: Uint8Array): Promise<void>`

Saves data across all 3 buckets.

```typescript
const data = new Uint8Array([1, 2, 3, 4, 5]);
await raid.save("file.bin", data);
```

#### `load(filename: string, verifyParity?: boolean): Promise<Uint8Array | null>`

Loads data with automatic recovery if one bucket fails. **Optimized**: Only
reads Parity data when needed, but always verifies Parity exists by default for
data integrity.

- Returns `null` if file doesn't exist on any bucket
- Throws error if 2+ buckets fail (data loss)
- **Performance**: If both A and B are available, returns immediately without
  reading Parity data
- **Safety**: By default, verifies Parity exists (lightweight check). Throws
  error if Parity is missing to prevent running with unprotected data.
- `verifyParity` (default: `true`): Set to `false` to skip parity verification
  for performance (not recommended)

```typescript
// Normal usage - verifies parity exists
const data = await raid.load("file.bin");
if (data) {
  console.log("File loaded:", data);
} else {
  console.log("File not found");
}

// Skip parity verification (not recommended - data integrity risk)
const data = await raid.load("file.bin", false);
```

**Why verify Parity by default?** If Parity is missing and you don't know,
you're running with unprotected data. If A or B fails later, recovery will be
impossible. The verification is lightweight (just checks if file exists) and
doesn't slow down normal reads.

#### `delete(filename: string): Promise<void>`

Deletes file from all 3 buckets.

```typescript
await raid.delete("file.bin");
```

#### `exists(filename: string): Promise<boolean>`

Checks if file exists on any bucket.

```typescript
if (await raid.exists("file.bin")) {
  console.log("File exists");
}
```

#### `listFiles(): Promise<string[]>`

Lists all files across all buckets (deduplicated).

```typescript
const files = await raid.listFiles();
console.log("Files:", files);
```

#### `verify(filename: string, autoRecover?: boolean): Promise<{partA, partB, parity, healthy, recovered?}>`

Verifies the health of all parts for a file. Useful for periodic health checks
without reading the full file.

- `autoRecover` (default: `false`): If `true`, automatically recovers and writes
  back any missing parts that can be recovered
- Returns status of each part and optionally which parts were recovered

```typescript
// Basic verification (read-only)
const health = await raid.verify("file.bin");
console.log(health);
// { partA: true, partB: true, parity: true, healthy: true }
// healthy = true means at least 2 parts exist (can recover from 1 failure)

// Auto-recover missing parts
const health = await raid.verify("file.bin", true);
console.log(health);
// {
//   partA: true, partB: true, parity: true, healthy: true,
//   recovered: { parity: true }  // Parity was missing and has been recovered
// }
```

#### `verifyParity(filename: string): Promise<boolean>`

Quick check if parity exists for a file. Useful for ensuring data integrity.

```typescript
if (await raid.verifyParity("file.bin")) {
  console.log("Parity exists - data is protected");
}
```

## Examples

### Using Different Storage Providers

```typescript
import { BucketRAID } from "@bucketraid";

// Mix different cloud providers for redundancy
const [s3Bucket, r2Bucket, gcsBucket] = await BucketRAID.initBuckets(
  {
    provider: "aws-s3",
    bucketName: "my-s3-bucket",
    region: "us-east-1",
    credentials: {
      accessKeyId: "your-key",
      secretAccessKey: "your-secret",
    },
  },
  {
    provider: "cf-r2",
    bucketName: "my-r2-bucket",
    accountId: "your-account-id",
    credentials: {
      accessKeyId: "your-key",
      secretAccessKey: "your-secret",
    },
  },
  {
    provider: "gcs",
    bucketName: "my-parity-bucket",
    projectId: "your-project-id",
    credentials: {
      clientEmail: "your-service-account",
      privateKey: "your-private-key",
    },
  },
);

const raid = new BucketRAID({
  A: s3Bucket,
  B: r2Bucket,
  P: gcsBucket, // Parity on GCS
});
```

### Handling Large Files

```typescript
// Works with files of any size
const largeFile = await Deno.readFile("large-video.mp4");
await raid.save("video.mp4", largeFile);

// Load with automatic recovery
const recovered = await raid.load("video.mp4");
await Deno.writeFile("recovered-video.mp4", recovered!);
```

### Error Handling

```typescript
try {
  const data = await raid.load("file.bin");
  if (!data) {
    console.log("File not found");
  }
} catch (error) {
  if (error.message.includes("Data loss")) {
    console.error("Multiple buckets failed - data cannot be recovered");
  } else if (error.message.includes("Data integrity risk")) {
    console.error(
      "Parity missing - data is unprotected. Restore parity immediately!",
    );
  } else {
    console.error("Error:", error);
  }
}
```

### Auto-Recovery with verify()

Use `verify()` with `autoRecover: true` to automatically repair missing parts:

```typescript
// Check health and automatically recover any missing parts
const health = await raid.verify("file.bin", true);

if (health.recovered) {
  console.log("Recovered missing parts:", health.recovered);
  // { partA: true } - A was missing and has been recovered
  // { parity: true } - Parity was missing and has been recalculated
}

if (health.healthy) {
  console.log("File is healthy - all parts exist or have been recovered");
} else {
  console.error("File is unhealthy - cannot recover (2+ parts missing)");
}
```

## Cost Optimization

Since parity is only used for recovery (not normal reads), you can optimize
costs by putting parity on cheaper storage:

```typescript
import { BucketRAID } from "@bucketraid";

// Initialize with premium storage for data, cheaper storage for parity
const [premiumA, premiumB, cheapP] = await BucketRAID.initBuckets(
  {
    provider: "aws-s3",
    bucketName: "premium-fast",
    region: "us-east-1",
    credentials: { accessKeyId: "...", secretAccessKey: "..." },
  },
  {
    provider: "aws-s3",
    bucketName: "premium-fast",
    region: "us-west-2",
    credentials: { accessKeyId: "...", secretAccessKey: "..." },
  },
  {
    provider: "gcs",
    bucketName: "cheap-storage",
    projectId: "...",
    credentials: { clientEmail: "...", privateKey: "..." },
  },
);

const raid = new BucketRAID({
  A: premiumA, // Fast storage for data
  B: premiumB, // Fast storage for data
  P: cheapP, // Cheaper storage for parity (only read when A or B fails)
});
```

## License

MIT
