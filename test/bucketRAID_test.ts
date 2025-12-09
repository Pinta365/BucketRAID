/**
 * Test file for BucketRAID
 */
import {
  assertEquals,
  assertExists,
  assertRejects,
  assertThrows,
} from "@std/assert";
import { BucketRAID, initBucket, resetBucket } from "../mod.ts";
import { deleteFile } from "@pinta365/bucketfs";

Deno.test({
  name: "BucketRAID: Basic save and load with array config",
  async fn() {
    try {
      // Initialize 3 memory buckets
      await initBucket({
        provider: "memory",
        bucketName: "raid-bucket-a",
      }, "raid-bucket-a");

      await initBucket({
        provider: "memory",
        bucketName: "raid-bucket-b",
      }, "raid-bucket-b");

      await initBucket({
        provider: "memory",
        bucketName: "raid-bucket-p",
      }, "raid-bucket-p");

      // Create BucketRAID with array config
      const raid = new BucketRAID([
        "raid-bucket-a",
        "raid-bucket-b",
        "raid-bucket-p",
      ]);

      // Test with even-length data
      const data1 = new Uint8Array([1, 2, 3, 4, 5, 6]);
      await raid.save("test1.bin", data1);
      console.log("✓ save (even-length data)");

      const loaded1 = await raid.load("test1.bin");
      assertExists(loaded1, "Should load data");
      assertEquals(loaded1!, data1, "Loaded data should match original");
      console.log("✓ load (even-length data)");

      // Test with odd-length data
      const data2 = new Uint8Array([10, 20, 30, 40, 50]);
      await raid.save("test2.bin", data2);
      console.log("✓ save (odd-length data)");

      const loaded2 = await raid.load("test2.bin");
      assertExists(loaded2, "Should load data");
      assertEquals(loaded2!, data2, "Loaded data should match original");
      console.log("✓ load (odd-length data)");

      // Test with single byte
      const data3 = new Uint8Array([255]);
      await raid.save("test3.bin", data3);
      const loaded3 = await raid.load("test3.bin");
      assertExists(loaded3);
      assertEquals(loaded3!, data3);
      console.log("✓ save/load (single byte)");

      // Test with empty data
      const data4 = new Uint8Array(0);
      await raid.save("test4.bin", data4);
      const loaded4 = await raid.load("test4.bin");
      assertExists(loaded4);
      assertEquals(loaded4!.length, 0);
      console.log("✓ save/load (empty data)");

      resetBucket();
      console.log("✓ All basic tests passed!");
    } catch (error) {
      resetBucket();
      throw error;
    }
  },
});

Deno.test({
  name: "BucketRAID: Save and load with object config",
  async fn() {
    try {
      await initBucket({
        provider: "memory",
        bucketName: "obj-bucket-a",
      }, "obj-bucket-a");

      await initBucket({
        provider: "memory",
        bucketName: "obj-bucket-b",
      }, "obj-bucket-b");

      await initBucket({
        provider: "memory",
        bucketName: "obj-bucket-p",
      }, "obj-bucket-p");

      // Create BucketRAID with object config
      const raid = new BucketRAID({
        A: "obj-bucket-a",
        B: "obj-bucket-b",
        P: "obj-bucket-p",
      });

      const data = new Uint8Array([100, 200, 150, 250]);
      await raid.save("object-test.bin", data);
      const loaded = await raid.load("object-test.bin");
      assertExists(loaded);
      assertEquals(loaded!, data);
      console.log("✓ Object config test passed!");

      resetBucket();
    } catch (error) {
      resetBucket();
      throw error;
    }
  },
});

Deno.test({
  name: "BucketRAID: Recovery - Part A missing",
  async fn() {
    try {
      await initBucket({
        provider: "memory",
        bucketName: "recover-a-bucket-a",
      }, "recover-a-bucket-a");

      await initBucket({
        provider: "memory",
        bucketName: "recover-a-bucket-b",
      }, "recover-a-bucket-b");

      await initBucket({
        provider: "memory",
        bucketName: "recover-a-bucket-p",
      }, "recover-a-bucket-p");

      const raid = new BucketRAID([
        "recover-a-bucket-a",
        "recover-a-bucket-b",
        "recover-a-bucket-p",
      ]);

      const originalData = new Uint8Array([1, 2, 3, 4, 5, 6, 7]);
      await raid.save("recover-test.bin", originalData);

      // Simulate Part A failure by deleting it from bucket A
      await deleteFile("recover-test.bin", "recover-a-bucket-a");

      // Should still be able to load and recover
      const recovered = await raid.load("recover-test.bin");
      assertExists(recovered, "Should recover data when A is missing");
      assertEquals(
        recovered!,
        originalData,
        "Recovered data should match original",
      );
      console.log("✓ Recovery test (A missing) passed!");

      resetBucket();
    } catch (error) {
      resetBucket();
      throw error;
    }
  },
});

Deno.test({
  name: "BucketRAID: Recovery - Part B missing",
  async fn() {
    try {
      await initBucket({
        provider: "memory",
        bucketName: "recover-b-bucket-a",
      }, "recover-b-bucket-a");

      await initBucket({
        provider: "memory",
        bucketName: "recover-b-bucket-b",
      }, "recover-b-bucket-b");

      await initBucket({
        provider: "memory",
        bucketName: "recover-b-bucket-p",
      }, "recover-b-bucket-p");

      const raid = new BucketRAID([
        "recover-b-bucket-a",
        "recover-b-bucket-b",
        "recover-b-bucket-p",
      ]);

      const originalData = new Uint8Array([10, 20, 30, 40, 50]);
      await raid.save("recover-b-test.bin", originalData);

      // Simulate Part B failure
      await deleteFile("recover-b-test.bin", "recover-b-bucket-b");

      // Should still be able to load and recover
      const recovered = await raid.load("recover-b-test.bin");
      assertExists(recovered, "Should recover data when B is missing");
      assertEquals(
        recovered!,
        originalData,
        "Recovered data should match original",
      );
      console.log("✓ Recovery test (B missing) passed!");

      resetBucket();
    } catch (error) {
      resetBucket();
      throw error;
    }
  },
});

Deno.test({
  name: "BucketRAID: Recovery - Parity missing",
  async fn() {
    try {
      await initBucket({
        provider: "memory",
        bucketName: "recover-p-bucket-a",
      }, "recover-p-bucket-a");

      await initBucket({
        provider: "memory",
        bucketName: "recover-p-bucket-b",
      }, "recover-p-bucket-b");

      await initBucket({
        provider: "memory",
        bucketName: "recover-p-bucket-p",
      }, "recover-p-bucket-p");

      const raid = new BucketRAID([
        "recover-p-bucket-a",
        "recover-p-bucket-b",
        "recover-p-bucket-p",
      ]);

      const originalData = new Uint8Array([5, 15, 25, 35, 45, 55]);
      await raid.save("recover-p-test.bin", originalData);

      // Simulate Parity failure
      await deleteFile("recover-p-test.bin", "recover-p-bucket-p");

      // Should still be able to load (doesn't need parity if A and B exist)
      // Pass verifyParity: false since we're testing the scenario where parity is intentionally missing
      const loaded = await raid.load("recover-p-test.bin", false);
      assertExists(loaded, "Should load data when Parity is missing");
      assertEquals(loaded!, originalData, "Loaded data should match original");
      console.log("✓ Recovery test (Parity missing) passed!");

      resetBucket();
    } catch (error) {
      resetBucket();
      throw error;
    }
  },
});

Deno.test({
  name: "BucketRAID: Data loss error - 2 buckets fail",
  async fn() {
    try {
      await initBucket({
        provider: "memory",
        bucketName: "error-bucket-a",
      }, "error-bucket-a");

      await initBucket({
        provider: "memory",
        bucketName: "error-bucket-b",
      }, "error-bucket-b");

      await initBucket({
        provider: "memory",
        bucketName: "error-bucket-p",
      }, "error-bucket-p");

      const raid = new BucketRAID([
        "error-bucket-a",
        "error-bucket-b",
        "error-bucket-p",
      ]);

      const originalData = new Uint8Array([1, 2, 3]);
      await raid.save("error-test.bin", originalData);

      // Simulate 2 bucket failures
      await deleteFile("error-test.bin", "error-bucket-a");
      await deleteFile("error-test.bin", "error-bucket-b");

      // Should throw error
      await assertRejects(
        async () => await raid.load("error-test.bin"),
        Error,
        "Data loss",
      );
      console.log("✓ Data loss error test passed!");

      resetBucket();
    } catch (error) {
      resetBucket();
      throw error;
    }
  },
});

Deno.test({
  name: "BucketRAID: Non-existent file returns null",
  async fn() {
    try {
      await initBucket({
        provider: "memory",
        bucketName: "null-bucket-a",
      }, "null-bucket-a");

      await initBucket({
        provider: "memory",
        bucketName: "null-bucket-b",
      }, "null-bucket-b");

      await initBucket({
        provider: "memory",
        bucketName: "null-bucket-p",
      }, "null-bucket-p");

      const raid = new BucketRAID([
        "null-bucket-a",
        "null-bucket-b",
        "null-bucket-p",
      ]);

      const result = await raid.load("nonexistent.bin");
      assertEquals(result, null, "Should return null for non-existent file");
      console.log("✓ Non-existent file test passed!");

      resetBucket();
    } catch (error) {
      resetBucket();
      throw error;
    }
  },
});

Deno.test({
  name: "BucketRAID: Large data test",
  async fn() {
    try {
      await initBucket({
        provider: "memory",
        bucketName: "large-bucket-a",
      }, "large-bucket-a");

      await initBucket({
        provider: "memory",
        bucketName: "large-bucket-b",
      }, "large-bucket-b");

      await initBucket({
        provider: "memory",
        bucketName: "large-bucket-p",
      }, "large-bucket-p");

      const raid = new BucketRAID([
        "large-bucket-a",
        "large-bucket-b",
        "large-bucket-p",
      ]);

      // Create 100KB of data
      const largeData = new Uint8Array(100 * 1024);
      for (let i = 0; i < largeData.length; i++) {
        largeData[i] = i % 256;
      }

      await raid.save("large.bin", largeData);
      console.log("✓ save (large data)");

      const loaded = await raid.load("large.bin");
      assertExists(loaded, "Should load large data");
      assertEquals(
        loaded!.length,
        largeData.length,
        "Should have correct length",
      );
      assertEquals(loaded!, largeData, "Should match original data");
      console.log("✓ load (large data)");

      // Verify a few random positions
      assertEquals(loaded![0], 0, "First byte should be 0");
      assertEquals(loaded![1000], 1000 % 256, "Byte at 1000 should be correct");
      assertEquals(
        loaded![50000],
        50000 % 256,
        "Byte at 50000 should be correct",
      );
      assertEquals(
        loaded![largeData.length - 1],
        255,
        "Last byte should be 255",
      );
      console.log("✓ Large data integrity verified");

      resetBucket();
    } catch (error) {
      resetBucket();
      throw error;
    }
  },
});

Deno.test({
  name: "BucketRAID: Constructor validation",
  fn() {
    // Test invalid array length
    assertThrows(
      () => {
        new BucketRAID(
          ["bucket1", "bucket2"] as unknown as [string, string, string],
        );
      },
      Error,
      "exactly 3 buckets",
    );

    assertThrows(
      () => {
        new BucketRAID(
          ["bucket1", "bucket2", "bucket3", "bucket4"] as unknown as [
            string,
            string,
            string,
          ],
        );
      },
      Error,
      "exactly 3 buckets",
    );

    // Test invalid object config
    assertThrows(
      () => {
        new BucketRAID(
          { A: "bucket1", B: "bucket2" } as unknown as {
            A: string;
            B: string;
            P: string;
          },
        );
      },
      Error,
      "must specify A, B, and P",
    );

    console.log("✓ Constructor validation tests passed!");
  },
});

Deno.test({
  name: "BucketRAID: Verify with auto-recovery",
  async fn() {
    try {
      await initBucket({
        provider: "memory",
        bucketName: "verify-bucket-a",
      }, "verify-bucket-a");

      await initBucket({
        provider: "memory",
        bucketName: "verify-bucket-b",
      }, "verify-bucket-b");

      await initBucket({
        provider: "memory",
        bucketName: "verify-bucket-p",
      }, "verify-bucket-p");

      const raid = new BucketRAID([
        "verify-bucket-a",
        "verify-bucket-b",
        "verify-bucket-p",
      ]);

      const originalData = new Uint8Array([1, 2, 3, 4, 5, 6, 7]);
      await raid.save("verify-test.bin", originalData);

      // Test 1: Verify all parts exist (no recovery needed)
      let health = await raid.verify("verify-test.bin", false);
      assertEquals(health.partA, true, "Part A should exist");
      assertEquals(health.partB, true, "Part B should exist");
      assertEquals(health.parity, true, "Parity should exist");
      assertEquals(health.healthy, true, "Should be healthy");
      assertEquals(health.recovered, undefined, "Nothing should be recovered");
      console.log("✓ verify (all parts exist)");

      // Test 2: Delete A and auto-recover it
      await deleteFile("verify-test.bin", "verify-bucket-a");

      health = await raid.verify("verify-test.bin", true);
      assertEquals(health.partA, true, "Part A should be recovered");
      assertEquals(health.partB, true, "Part B should exist");
      assertEquals(health.parity, true, "Parity should exist");
      assertEquals(health.healthy, true, "Should be healthy after recovery");
      assertExists(health.recovered, "Should have recovery info");
      assertEquals(
        health.recovered!.partA,
        true,
        "Should indicate A was recovered",
      );
      console.log("✓ verify with auto-recovery (A missing)");

      // Verify the recovered data is correct
      const loaded = await raid.load("verify-test.bin");
      assertExists(loaded, "Should load data");
      assertEquals(
        loaded!,
        originalData,
        "Recovered data should match original",
      );
      console.log("✓ Recovered data integrity verified");

      // Test 3: Delete B and auto-recover it
      await deleteFile("verify-test.bin", "verify-bucket-b");

      health = await raid.verify("verify-test.bin", true);
      assertEquals(health.partA, true, "Part A should exist");
      assertEquals(health.partB, true, "Part B should be recovered");
      assertEquals(health.parity, true, "Parity should exist");
      assertEquals(health.healthy, true, "Should be healthy after recovery");
      assertExists(health.recovered, "Should have recovery info");
      assertEquals(
        health.recovered!.partB,
        true,
        "Should indicate B was recovered",
      );
      console.log("✓ verify with auto-recovery (B missing)");

      // Verify the recovered data is correct
      const loaded2 = await raid.load("verify-test.bin");
      assertExists(loaded2, "Should load data");
      assertEquals(
        loaded2!,
        originalData,
        "Recovered data should match original",
      );

      // Test 4: Delete Parity and auto-recover it
      await deleteFile("verify-test.bin", "verify-bucket-p");

      health = await raid.verify("verify-test.bin", true);
      assertEquals(health.partA, true, "Part A should exist");
      assertEquals(health.partB, true, "Part B should exist");
      assertEquals(health.parity, true, "Parity should be recovered");
      assertEquals(health.healthy, true, "Should be healthy after recovery");
      assertExists(health.recovered, "Should have recovery info");
      assertEquals(
        health.recovered!.parity,
        true,
        "Should indicate Parity was recovered",
      );
      console.log("✓ verify with auto-recovery (Parity missing)");

      // Test 5: Cannot recover if 2 parts are missing
      await deleteFile("verify-test.bin", "verify-bucket-a");
      await deleteFile("verify-test.bin", "verify-bucket-b");

      health = await raid.verify("verify-test.bin", true);
      assertEquals(health.partA, false, "Part A should be missing");
      assertEquals(health.partB, false, "Part B should be missing");
      assertEquals(health.parity, true, "Parity should exist");
      assertEquals(
        health.healthy,
        false,
        "Should not be healthy (2 parts missing)",
      );
      assertEquals(
        health.recovered,
        undefined,
        "Should not recover (cannot recover from 2 failures)",
      );
      console.log("✓ verify (cannot recover from 2 failures)");

      resetBucket();
      console.log("✓ All verify tests passed!");
    } catch (error) {
      resetBucket();
      throw error;
    }
  },
});
