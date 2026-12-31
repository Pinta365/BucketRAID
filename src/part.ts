/**
 * The format of the parts that are stored on the buckets:
 *
 * | Offset | Size | Content                                                  |
 * | ------ | ---- | -------------------------------------------------------- |
 * | 0      | 4    | "BRAD"                                                   |
 * | 4      | 1    | Format version, 1                                        |
 * | 5      | 1    | Which part this is: "A", "B" or "P"                      |
 * | 6      | 2    | Reserved, 0                                              |
 * | 8      | 16   | Random ID of the save, the same in all parts of the save |
 * | 24     | 8    | Length of the whole file, big-endian                     |
 * | 32     | n    | The data of this part                                    |
 * | 32 + n | 32   | SHA-256 hash of everything above                         |
 */
const MAGIC = [0x42, 0x52, 0x41, 0x44];
const FORMAT_VERSION = 1;
const HEADER_SIZE = 32;
const HASH_SIZE = 32;

/** The parts of a file: the first half, the second half and the parity */
export type PartName = "A" | "B" | "P";

/** A part that has been read and checked */
export interface Part {
  /** ID of the save that the part belongs to, hex encoded */
  saveId: string;
  /** Length of the whole file */
  fileLength: number;
  /** The data of this part */
  data: Uint8Array;
}

/**
 * Get the length of a part's data. For odd lengths, part A has the extra byte
 */
function partLength(name: PartName, fileLength: number): number {
  return name === "B" ? Math.floor(fileLength / 2) : Math.ceil(fileLength / 2);
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function fromHex(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g) ?? [], (byte) => parseInt(byte, 16));
}

async function hash(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(
    await crypto.subtle.digest("SHA-256", data as BufferSource),
  );
}

/**
 * Create the ID of a new save
 */
export function createSaveId(): string {
  return toHex(crypto.getRandomValues(new Uint8Array(16)));
}

/**
 * Create the bytes to store for a part
 */
export async function encodePart(
  name: PartName,
  { saveId, fileLength, data }: Part,
): Promise<Uint8Array> {
  const bytes = new Uint8Array(HEADER_SIZE + data.length + HASH_SIZE);
  bytes.set(MAGIC);
  bytes[4] = FORMAT_VERSION;
  bytes[5] = name.charCodeAt(0);
  bytes.set(fromHex(saveId), 8);
  new DataView(bytes.buffer).setBigUint64(24, BigInt(fileLength));
  bytes.set(data, HEADER_SIZE);

  const hashOffset = HEADER_SIZE + data.length;
  bytes.set(await hash(bytes.subarray(0, hashOffset)), hashOffset);
  return bytes;
}

/**
 * Read and check the stored bytes of a part
 * @throws Error if the bytes are damaged or not the expected part
 */
export async function decodePart(
  name: PartName,
  bytes: Uint8Array,
): Promise<Part> {
  const hashOffset = bytes.length - HASH_SIZE;
  if (
    hashOffset < HEADER_SIZE || MAGIC.some((byte, i) => bytes[i] !== byte)
  ) {
    throw new Error("Not a BucketRAID part");
  }
  if (bytes[4] !== FORMAT_VERSION) {
    throw new Error(`Unsupported format version ${bytes[4]}`);
  }

  const expectedHash = await hash(bytes.subarray(0, hashOffset));
  if (expectedHash.some((byte, i) => bytes[hashOffset + i] !== byte)) {
    throw new Error("The checksum doesn't match");
  }

  const storedName = String.fromCharCode(bytes[5]);
  if (storedName !== name) {
    throw new Error(
      `Found part ${storedName} where part ${name} should be, are the buckets in the right order?`,
    );
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fileLength = Number(view.getBigUint64(24));
  const data = bytes.subarray(HEADER_SIZE, hashOffset);
  if (data.length !== partLength(name, fileLength)) {
    throw new Error("The length doesn't match");
  }
  return { saveId: toHex(bytes.subarray(8, 24)), fileLength, data };
}

/**
 * Split a file into its three parts
 */
export function splitFile(file: Uint8Array): Record<PartName, Part> {
  const middle = partLength("A", file.length);
  const A = file.slice(0, middle);
  const B = file.slice(middle);
  const common = { saveId: createSaveId(), fileLength: file.length };
  return {
    A: { ...common, data: A },
    B: { ...common, data: B },
    P: { ...common, data: xor(A, B, middle) },
  };
}

/**
 * Restore the third part from the two others of the same save
 */
export function restorePart(name: PartName, one: Part, other: Part): Part {
  const { saveId, fileLength } = one;
  const data = xor(one.data, other.data, partLength(name, fileLength));
  return { saveId, fileLength, data };
}

/**
 * Put a file together from its two halves
 */
export function joinFile(a: Part, b: Part): Uint8Array {
  const file = new Uint8Array(a.fileLength);
  file.set(a.data);
  file.set(b.data, a.data.length);
  return file;
}

/**
 * XOR two byte arrays, where missing bytes count as zero
 */
function xor(a: Uint8Array, b: Uint8Array, length: number): Uint8Array {
  const result = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    // Bytes outside of the arrays are undefined, which XOR treats as 0
    result[i] = a[i] ^ b[i];
  }
  return result;
}
