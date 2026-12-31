# BucketRAID

A fault-tolerant storage system using RAID-5 style XOR parity across multiple
BucketFS buckets. BucketRAID splits your data across 3 buckets (two data parts
and one parity part), enabling automatic recovery from any single bucket
failure.

## How the Recovery Works

When you save data, BucketRAID splits it into two parts (A and B) and calculates
a parity part (A XOR B). All three parts are stored on separate buckets. Since
XOR is reversible (A XOR B XOR B = A), any part can be restored from the other
two.

A part is restored when it is:

- **missing** from its bucket
- **unreachable**, for example because the provider has an outage
- **corrupt**, every part is stored with a SHA-256 checksum
- **stale**, because its bucket failed during the last save. All parts of a save
  share a random ID, so parts of different versions are never mixed

This happens automatically when you load a file. Use
[`verify()`](#verifyfilename-string-autorecover-boolean-promiseverifyresult) to
check files and write back the restored parts.

**Storage Efficiency**: For 100MB of data, BucketRAID stores 50MB (A) + 50MB
(B) + 50MB (Parity) = 150MB total (50% overhead). Storing three full copies
would require 300MB (200% overhead). Each part also has 64 bytes for the save
ID, length and checksum.

## Quick Start

```typescript
import { BucketRAID } from "@pinta365/bucketraid";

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

1. **A and B are usable**: Merge them, the parity isn't read
2. **A or B is not usable**: Restore it from the parity and the other part
3. **The parity is not usable**: Loading works, but another failure would make
   the file unreadable. Use `verify()` to find and repair this
4. **Two or more parts are not usable**: Loading throws an error, with a code
   that tells an outage (`UNAVAILABLE`) from permanent data loss (`DATA_LOSS`)

### Limitations

- There is no locking. Don't save, repair or delete the same file from several
  places at the same time
- Files are processed in memory as a whole

## API Reference

### Static Methods

#### `BucketRAID.initBuckets(configA, configB, configP, names?): Promise<[string, string, string]>`

Initialize all 3 buckets required for BucketRAID. This is the recommended way to
set up buckets. Names are required if any buckets have the same `bucketName`.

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

// Object syntax (explicit mapping)
const raid = new BucketRAID({
  A: "bucket-a",
  B: "bucket-b",
  P: "cheap-bucket", // Parity on cheaper storage (rarely read)
});
```

The three buckets must be different. For real protection, use different regions
or providers.

### Methods

#### `save(filename: string, data: Uint8Array): Promise<SaveResult>`

Saves data across all 3 buckets. The save succeeds if at least two parts are
stored, so it works during an outage of one bucket. Check `healthy` in the
result to find out if the file is fully protected:

```typescript
const data = new Uint8Array([1, 2, 3, 4, 5]);
const result = await raid.save("file.bin", data);
if (!result.healthy) {
  console.warn(`Part ${result.failedPart} was not stored:`, result.error);
  // Run raid.verify("file.bin", true) when the bucket works again
}
```

Throws an error with the code `SAVE_FAILED` if two or more buckets fail. The
previous version of the file is then normally still intact.

#### `load(filename: string, options?: LoadOptions): Promise<Uint8Array | null>`

Loads data, and restores it if one part can't be used. Only reads the parity
when it is needed.

- Returns `null` if the file doesn't exist
- Throws an error with the code `UNAVAILABLE` or `DATA_LOSS` if two or more
  parts can't be used
- `requireParity` (default: `false`): Set to `true` to throw an error with the
  code `PARITY_MISSING` if the parity can't be used, even though the file is
  intact. This always reads the parity

```typescript
const data = await raid.load("file.bin");
if (data) {
  console.log("File loaded:", data);
} else {
  console.log("File not found");
}
```

#### `verify(filename: string, autoRecover?: boolean): Promise<VerifyResult>`

Reads all three parts of a file and checks their content. Use it for periodic
health checks, and after an outage. Clears the BucketFS caches of the three
buckets, so that the stored parts are checked.

- `autoRecover` (default: `false`): If `true`, writes back a part that is
  missing, corrupt or stale

```typescript
const health = await raid.verify("file.bin", true);
console.log(health);
// {
//   status: "healthy",
//   parts: { A: "ok", B: "ok", P: "ok" },
//   repaired: ["B"], // B was missing, corrupt or stale, and is now restored
//   errors: {},
// }
```

| `status`      | Meaning                                                    |
| ------------- | ---------------------------------------------------------- |
| `healthy`     | All parts are intact                                       |
| `degraded`    | The file can be loaded, but can't handle another failure   |
| `unavailable` | The file can't be loaded until more buckets can be reached |
| `lost`        | The file can't be restored                                 |
| `not-found`   | The file doesn't exist                                     |

Each part is `ok`, `missing`, `corrupt`, `stale` or `unreachable`.

#### `delete(filename: string): Promise<void>`

Deletes the file from all 3 buckets. Throws an error with the code
`DELETE_FAILED` if any bucket fails. Delete the file again when the bucket
works, otherwise a part is left behind.

```typescript
await raid.delete("file.bin");
```

#### `exists(filename: string): Promise<boolean>`

Checks if any part of the file exists. Use `verify()` to find out if the file is
intact.

```typescript
if (await raid.exists("file.bin")) {
  console.log("File exists");
}
```

#### `listFiles(): Promise<string[]>`

Lists all files across all buckets (deduplicated). Works while one bucket is
failing.

```typescript
const files = await raid.listFiles();
console.log("Files:", files);
```

## Examples

### Using Different Storage Providers

```typescript
import { BucketRAID } from "@pinta365/bucketraid";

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
// The whole file is held in memory
const largeFile = await Deno.readFile("large-video.mp4");
await raid.save("video.mp4", largeFile);

// Load with automatic recovery
const recovered = await raid.load("video.mp4");
await Deno.writeFile("recovered-video.mp4", recovered!);
```

### Error Handling

```typescript
import { BucketRAIDError } from "@pinta365/bucketraid";

try {
  const data = await raid.load("file.bin");
  if (!data) {
    console.log("File not found");
  }
} catch (error) {
  if (error instanceof BucketRAIDError && error.code === "UNAVAILABLE") {
    console.error("Too many buckets are down, try again later", error.errors);
  } else if (error instanceof BucketRAIDError && error.code === "DATA_LOSS") {
    console.error("The file can't be restored");
  } else {
    throw error;
  }
}
```

### Checking All Files

```typescript
for (const file of await raid.listFiles()) {
  const { status, repaired } = await raid.verify(file, true);
  if (repaired.length > 0) console.log(`Repaired ${file}:`, repaired);
  if (status !== "healthy") console.error(`${file} is ${status}`);
}
```

## Cost Optimization

Since parity is only used for recovery (not normal reads), you can optimize
costs by putting parity on cheaper storage:

```typescript
import { BucketRAID } from "@pinta365/bucketraid";

// Initialize with premium storage for data, cheaper storage for parity
const [premiumA, premiumB, cheapP] = await BucketRAID.initBuckets(
  {
    provider: "aws-s3",
    bucketName: "premium-fast-east",
    region: "us-east-1",
    credentials: { accessKeyId: "...", secretAccessKey: "..." },
  },
  {
    provider: "aws-s3",
    bucketName: "premium-fast-west",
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
  P: cheapP, // Cheaper storage for parity (rarely read)
});
```

## License

MIT
