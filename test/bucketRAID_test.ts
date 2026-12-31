/**
 * Test file for BucketRAID
 */
import { test } from "@cross/test";
import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import {
  type BucketConfig,
  BucketRAID,
  BucketRAIDError,
  type BucketRAIDErrorCode,
  initBucket,
  type PartName,
  resetBucket,
} from "../mod.ts";
import {
  deleteFile,
  getBucket,
  readBuffer,
  StorageError,
  writeFile,
} from "@pinta365/bucketfs";

const FILE = "dir/file.bin";
const PARTS: PartName[] = ["A", "B", "P"];
const DATA = new Uint8Array([1, 2, 3, 0, 5, 6, 7, 0]);
const NEW_DATA = new Uint8Array([9, 9, 9, 9, 9, 9, 9]);

/** Create a BucketRAID on empty memory buckets named A, B and P */
async function createRaid(
  options: Partial<BucketConfig> = {},
): Promise<BucketRAID> {
  resetBucket();
  const config: BucketConfig = {
    provider: "memory",
    bucketName: "bucket",
    ...options,
  };
  return new BucketRAID(
    await BucketRAID.initBuckets(config, config, config, ["A", "B", "P"]),
  );
}

/** Make operations of a bucket fail like an unreachable service, until the returned function is called */
function breakBucket(
  name: PartName,
  methods: Array<"write" | "readBuffer" | "delete" | "exists" | "list"> = [
    "write",
    "readBuffer",
    "delete",
    "exists",
    "list",
  ],
): () => void {
  const { plugin } = getBucket(name);
  for (const method of methods) {
    const fail = () => Promise.reject(new TypeError(`fetch failed (${name})`));
    Object.assign(plugin, { [method]: fail });
  }
  return () => {
    for (const method of methods) {
      delete (plugin as Partial<typeof plugin>)[method];
    }
  };
}

async function corrupt(name: PartName, position: number): Promise<void> {
  const bytes = (await readBuffer(FILE, name))!;
  bytes[position < 0 ? bytes.length + position : position] ^= 1;
  await writeFile(FILE, bytes, name);
}

async function assertFails(
  operation: () => Promise<unknown>,
  code: BucketRAIDErrorCode,
): Promise<BucketRAIDError> {
  const error = await assertRejects(operation, BucketRAIDError);
  assertEquals(error.code, code);
  return error;
}

/** Contents where restoring is easy to get wrong */
const CONTENTS: Uint8Array[] = [
  new Uint8Array(),
  new Uint8Array([0]),
  new Uint8Array([7]),
  new Uint8Array([0, 0]),
  new Uint8Array([1, 2, 3, 0]),
  new Uint8Array([1, 2, 3, 0, 0]),
  new Uint8Array([1, 2, 3, 4, 5]),
  new Uint8Array(100_001).map((_, i) => i * 31),
];

test("Save and load", async () => {
  const raid = await createRaid();
  for (const content of CONTENTS) {
    assertEquals(await raid.save(FILE, content), { healthy: true });
    assertEquals(await raid.load(FILE), content);
    assertEquals(await raid.load(FILE, { requireParity: true }), content);
  }
});

test("Buckets can be given as an object", async () => {
  await createRaid();
  const raid = new BucketRAID({ A: "P", B: "A", P: "B" });
  await raid.save(FILE, DATA);
  assertEquals(await raid.load(FILE), DATA);
});

test("Any missing part is restored", async () => {
  const raid = await createRaid();
  for (const content of CONTENTS) {
    for (const name of PARTS) {
      await raid.save(FILE, content);
      const original = await readBuffer(FILE, name);
      await deleteFile(FILE, name);
      assertEquals(await raid.load(FILE), content);

      const result = await raid.verify(FILE, true);
      assertEquals(result.repaired, [name]);
      assertEquals(result.status, "healthy");
      assertEquals(await readBuffer(FILE, name), original);
    }
  }
});

test("Any unreachable bucket is tolerated", async () => {
  for (const name of PARTS) {
    const raid = await createRaid();
    await raid.save(FILE, DATA);
    const repair = breakBucket(name);

    assertEquals(await raid.load(FILE), DATA);
    assertEquals(await raid.load("missing"), null);
    assertEquals(await raid.exists(FILE), true);
    assertEquals(await raid.exists("missing"), false);
    assertEquals(await raid.listFiles(), [FILE]);
    const { status, parts, errors } = await raid.verify(FILE, true);
    assertEquals(status, "degraded");
    assertEquals(parts[name], "unreachable");
    assertStringIncludes(String(errors[name]), "fetch failed");

    // Saves work too, and the outdated part is not used once the bucket is back
    const result = await raid.save(FILE, NEW_DATA);
    assertEquals([result.healthy, result.failedPart], [false, name]);
    assertEquals(await raid.load(FILE), NEW_DATA);
    repair();
    assertEquals(await raid.load(FILE), NEW_DATA);
    assertEquals((await raid.verify(FILE)).parts[name], "stale");
    assertEquals((await raid.verify(FILE, true)).repaired, [name]);
    for (const other of PARTS) {
      const works = breakBucket(other);
      assertEquals(await raid.load(FILE), NEW_DATA);
      works();
    }
  }
});

test("Damaged parts are detected and restored", async () => {
  const raid = await createRaid();
  for (const name of PARTS) {
    // The magic bytes, the format version, the save ID, the file length, the data and the checksum
    for (const position of [0, 4, 10, 31, 32, -1]) {
      await raid.save(FILE, DATA);
      await corrupt(name, position);
      assertEquals(await raid.load(FILE), DATA);
      assertEquals((await raid.verify(FILE)).parts[name], "corrupt");
      assertEquals((await raid.verify(FILE, true)).repaired, [name]);
      assertEquals((await raid.verify(FILE)).status, "healthy");
    }
    await writeFile(FILE, "too short", name);
    assertEquals(await raid.load(FILE), DATA);
  }
});

test("A failed save keeps the previous version", async () => {
  for (const working of PARTS) {
    const raid = await createRaid();
    await raid.save(FILE, DATA);
    const repairs = PARTS.filter((name) => name !== working)
      .map((name) => breakBucket(name, ["write"]));
    const error = await assertFails(
      () => raid.save(FILE, NEW_DATA),
      "SAVE_FAILED",
    );
    assertEquals(error.errors.length, 2);
    repairs.forEach((repair) => repair());

    assertEquals(await raid.load(FILE), DATA);
    assertEquals((await raid.verify(FILE)).parts[working], "stale");
    assertEquals((await raid.verify(FILE, true)).repaired, [working]);
  }
});

test("Data loss is told apart from an outage", async () => {
  const raid = await createRaid();
  await raid.save(FILE, DATA);
  await deleteFile(FILE, "A");
  const repair = breakBucket("B");
  await assertFails(() => raid.load(FILE), "UNAVAILABLE");
  assertEquals((await raid.verify(FILE, true)).status, "unavailable");
  repair();
  assertEquals(await raid.load(FILE), DATA);

  await deleteFile(FILE, "B");
  const error = await assertFails(() => raid.load(FILE), "DATA_LOSS");
  assertStringIncludes(error.message, "Data loss");
  assertEquals(await raid.verify(FILE, true), {
    status: "lost",
    parts: { A: "missing", B: "missing", P: "ok" },
    repaired: [],
    errors: {},
  });
});

test("Parts from three different saves are never combined", async () => {
  const raid = await createRaid();
  const parts: Record<string, Uint8Array> = {};
  for (const name of PARTS) {
    await raid.save(FILE, DATA);
    parts[name] = (await readBuffer(FILE, name))!;
  }
  for (const name of PARTS) await writeFile(FILE, parts[name], name);
  await assertFails(() => raid.load(FILE), "DATA_LOSS");
  assertEquals((await raid.verify(FILE, true)).repaired, []);
});

test("Two unreachable buckets are an error", async () => {
  const raid = await createRaid();
  await raid.save(FILE, DATA);
  await raid.save("other", DATA);
  breakBucket("A");
  breakBucket("B");
  await assertFails(() => raid.load(FILE), "UNAVAILABLE");
  await assertFails(() => raid.load("missing"), "UNAVAILABLE");
  await assertFails(() => raid.exists("missing"), "UNAVAILABLE");
  await assertFails(() => raid.listFiles(), "UNAVAILABLE");
  assertEquals(await raid.exists(FILE), true);
});

test("The parity is only required when asked for", async () => {
  const raid = await createRaid();
  await raid.save(FILE, DATA);
  await deleteFile(FILE, "P");
  assertEquals(await raid.load(FILE), DATA);
  await assertFails(
    () => raid.load(FILE, { requireParity: true }),
    "PARITY_MISSING",
  );
  assertEquals(await raid.load("missing", { requireParity: true }), null);
});

test("Files that don't exist", async () => {
  const raid = await createRaid();
  assertEquals(await raid.load("missing"), null);
  assertEquals(await raid.exists("missing"), false);
  assertEquals(await raid.listFiles(), []);
  assertEquals((await raid.verify("missing", true)).status, "not-found");
  await raid.delete("missing");
});

test("Delete reports failures and can be repeated", async () => {
  const raid = await createRaid();
  await raid.save(FILE, DATA);
  const repair = breakBucket("B");
  const error = await assertFails(() => raid.delete(FILE), "DELETE_FAILED");
  assertStringIncludes(error.message, "fetch failed (B)");
  repair();
  assertEquals(await raid.exists(FILE), true);
  await raid.delete(FILE);
  assertEquals(await raid.exists(FILE), false);
  assertEquals(await raid.load(FILE), null);
});

test("A failed repair is reported", async () => {
  const raid = await createRaid();
  await raid.save(FILE, DATA);
  await deleteFile(FILE, "A");
  breakBucket("A", ["write"]);
  const { status, parts, repaired, errors } = await raid.verify(FILE, true);
  assertEquals([status, parts.A, repaired], ["degraded", "missing", []]);
  assertStringIncludes(String(errors.A), "fetch failed");
});

test("Verify checks the storage and not the cache", async () => {
  const raid = await createRaid({ cache: { enabled: true } });
  await raid.save(FILE, DATA);
  const { plugin, bucketName } = getBucket("A");
  await plugin.delete(bucketName, FILE);
  assertEquals((await raid.verify(FILE)).parts.A, "missing");
});

test("Changing the array during a save has no effect", async () => {
  const raid = await createRaid();
  const data = new Uint8Array(DATA);
  const saving = raid.save(FILE, data);
  data.fill(9);
  await saving;
  assertEquals(await raid.load(FILE), DATA);
  assertEquals((await raid.verify(FILE)).status, "healthy");
});

test("Mistakes are not mistaken for outages", async () => {
  const raid = await createRaid();
  for (const path of ["", "../file"]) {
    await assertRejects(() => raid.save(path, DATA), StorageError);
    await assertRejects(() => raid.load(path), StorageError);
    await assertRejects(() => raid.verify(path), StorageError);
    await assertRejects(() => raid.delete(path), StorageError);
    await assertRejects(() => raid.exists(path), StorageError);
  }
  resetBucket("B");
  await assertRejects(() => raid.load(FILE), Error, "not found. Call init");
  await assertRejects(() => raid.save(FILE, DATA), Error, "Call init");
});

test("Buckets in the wrong order are detected", async () => {
  const raid = await createRaid();
  await raid.save(FILE, DATA);
  const error = await assertFails(
    () => new BucketRAID(["B", "A", "P"]).load(FILE),
    "DATA_LOSS",
  );
  assertStringIncludes(error.message, "right order");
});

test("The constructor requires three different buckets", () => {
  // deno-lint-ignore no-explicit-any
  const create = (config: any) => () => new BucketRAID(config);
  assertThrows(create(["a", "b"]), Error, "exactly 3 buckets, got 2");
  assertThrows(create(["a", "b", "c", "d"]), Error, "got 4");
  assertThrows(create({ A: "a", B: "b" }), Error, "must specify");
  assertThrows(create(["a", "b", ""]), Error, "must specify");
  assertThrows(create(["a", "a", "b"]), Error, "different names");
});

test("initBuckets requires three different buckets", async () => {
  const fs = (rootDirectory: string, bucketName: string): BucketConfig => ({
    provider: "fs",
    rootDirectory,
    bucketName,
  });
  await assertRejects(
    () => BucketRAID.initBuckets(fs("1", "a"), fs("2", "a"), fs("3", "b")),
    Error,
    "different names",
  );
  await assertRejects(
    () => BucketRAID.initBuckets(fs("1", "a"), fs("2", "b"), fs("1", "c")),
    Error,
    "point to the same one",
  );
  const credentials = { accessKeyId: "id", secretAccessKey: "key" };
  const s3 = (region: string): BucketConfig => ({
    provider: "aws-s3",
    bucketName: "storage",
    region,
    credentials,
  });
  const names: [string, string, string] = ["us", "eu", "ap"];
  assertEquals(
    await BucketRAID.initBuckets(
      s3("us-west-2"),
      s3("eu-west-1"),
      s3("ap-southeast-1"),
      names,
    ),
    names,
  );
  assert(getBucket("us").plugin !== getBucket("eu").plugin);
  resetBucket();
});

test("Works with buckets that are initialized with BucketFS", async () => {
  resetBucket();
  for (const name of ["one", "two", "three"]) {
    await initBucket({ provider: "memory", bucketName: name });
  }
  const raid = new BucketRAID(["one", "two", "three"]);
  await raid.save(FILE, DATA);
  await deleteFile(FILE, "two");
  assertEquals(await raid.load(FILE), DATA);
  resetBucket();
});
