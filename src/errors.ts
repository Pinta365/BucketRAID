/**
 * Why an operation failed.
 * - `DATA_LOSS`: Too few usable parts are left to restore the file
 * - `UNAVAILABLE`: Too many buckets can't be reached right now, trying again later may work
 * - `PARITY_MISSING`: The file is intact, but the parity that was asked for is missing or damaged
 * - `SAVE_FAILED`: Fewer than two parts were stored, so the save doesn't count
 * - `DELETE_FAILED`: The file may still exist on some buckets
 */
export type BucketRAIDErrorCode =
  | "DATA_LOSS"
  | "UNAVAILABLE"
  | "PARITY_MISSING"
  | "SAVE_FAILED"
  | "DELETE_FAILED";

/**
 * Error thrown when a BucketRAID operation fails
 */
export class BucketRAIDError extends Error {
  /** Why the operation failed */
  readonly code: BucketRAIDErrorCode;
  /** The errors of the individual buckets, if any */
  readonly errors: unknown[];

  /**
   * @param code Why the operation failed
   * @param message Description of the failure
   * @param errors The errors of the individual buckets
   */
  constructor(
    code: BucketRAIDErrorCode,
    message: string,
    errors: unknown[] = [],
  ) {
    super(message, { cause: errors[0] });
    this.name = "BucketRAIDError";
    this.code = code;
    this.errors = errors;
  }
}
