# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). Before 1.0.0, a new
minor version can contain breaking changes.

## [Unreleased]

## [0.1.0] - 2026-12-31

### Breaking changes

- **New storage format.** Every part now has a save ID, the length of the file
  and a checksum. Files saved with 0.0.1 can't be loaded: load them with 0.0.1
  and save them again with 0.1.0
- `load` no longer fails when only the parity is missing. The second parameter
  is now an options object, use `{ requireParity: true }` for the old default
- `verify` reads and checks the content of all parts, and returns
  `{ status, parts, repaired, errors }`. `status: "healthy"` means that all
  three parts are intact, two parts are now `"degraded"`
- `save` succeeds when one bucket fails, and returns whether all parts were
  stored
- `delete` throws an error if any bucket fails, as was already documented
- `verifyParity` is removed, use `verify`
- The three buckets must be different and have different names
- Requires BucketFS 0.3

### Added

- `BucketRAIDError` with a `code` and the errors of the individual buckets
- Damaged and outdated parts are detected, and restored from the other two
- CI for Deno, Node.js and Bun

### Fixed

- Files could not be loaded while a bucket was unreachable, only when a part was
  cleanly missing
- Restoring part B removed the last byte of files with an even length that end
  with a zero, and `verify` with `autoRecover` stored the damaged part
- A save that only reached some of the buckets made `load` return a mix of the
  old and the new content
- Buckets with the same `bucketName`, for example in different regions, could
  overwrite each other's parts
