import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

// Pre-computed CRC32 table
const crcTable: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(buf: Buffer): number {
  let crc = ~0;
  for (let i = 0; i < buf.length; i++) {
    crc = (crc >>> 8) ^ crcTable[(crc ^ buf[i]) & 0xff];
  }
  return (~crc) >>> 0;
}

interface ZipEntry {
  name: string;
  data: Buffer;
  isDir?: boolean;
}

/**
 * Creates a valid ZIP archive Buffer from an array of files.
 */
export function buildZip(entries: ZipEntry[]): Buffer {
  const localHeaders: Buffer[] = [];
  const centralHeaders: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf-8');
    const isDir = Boolean(entry.isDir || entry.name.endsWith('/'));

    let compressed: Buffer;
    let method = 8; // Deflate
    let crc = 0;
    let uncompressedSize = 0;
    let compressedSize = 0;

    if (isDir) {
      compressed = Buffer.alloc(0);
      method = 0; // Stored
    } else {
      uncompressedSize = entry.data.length;
      crc = computeCrc32(entry.data);
      compressed = zlib.deflateRawSync(entry.data);
      compressedSize = compressed.length;
    }

    // Local file header (30 bytes + name)
    const localHeader = Buffer.alloc(30 + nameBuf.length);
    localHeader.writeUInt32LE(0x04034b50, 0); // signature
    localHeader.writeUInt16LE(20, 4); // version needed (2.0)
    localHeader.writeUInt16LE(0, 6); // flags
    localHeader.writeUInt16LE(method, 8); // compression method
    localHeader.writeUInt16LE(0, 10); // time
    localHeader.writeUInt16LE(0, 12); // date
    localHeader.writeUInt32LE(crc, 14); // crc32
    localHeader.writeUInt32LE(compressedSize, 18); // compressed size
    localHeader.writeUInt32LE(uncompressedSize, 22); // uncompressed size
    localHeader.writeUInt16LE(nameBuf.length, 26); // file name length
    localHeader.writeUInt16LE(0, 28); // extra field length
    nameBuf.copy(localHeader, 30);

    localHeaders.push(localHeader, compressed);

    // Central directory header (46 bytes + name)
    const centralHeader = Buffer.alloc(46 + nameBuf.length);
    centralHeader.writeUInt32LE(0x02014b50, 0); // signature
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0, 8); // flags
    centralHeader.writeUInt16LE(method, 10); // compression method
    centralHeader.writeUInt16LE(0, 12); // time
    centralHeader.writeUInt16LE(0, 14); // date
    centralHeader.writeUInt32LE(crc, 16); // crc32
    centralHeader.writeUInt32LE(compressedSize, 20); // compressed size
    centralHeader.writeUInt32LE(uncompressedSize, 24); // uncompressed size
    centralHeader.writeUInt16LE(nameBuf.length, 28); // file name length
    centralHeader.writeUInt16LE(0, 30); // extra field length
    centralHeader.writeUInt16LE(0, 32); // comment length
    centralHeader.writeUInt16LE(0, 34); // disk number start
    centralHeader.writeUInt16LE(0, 36); // internal attr
    centralHeader.writeUInt32LE(isDir ? 0x10 : 0, 38); // external attr
    centralHeader.writeUInt32LE(offset, 42); // relative offset of local header
    nameBuf.copy(centralHeader, 46);

    centralHeaders.push(centralHeader);

    offset += localHeader.length + compressed.length;
  }

  const centralDirOffset = offset;
  let centralDirSize = 0;
  for (const h of centralHeaders) {
    centralDirSize += h.length;
  }

  // End of central directory record (22 bytes)
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // signature
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // start disk
  eocd.writeUInt16LE(entries.length, 8); // entries on disk
  eocd.writeUInt16LE(entries.length, 10); // total entries
  eocd.writeUInt32LE(centralDirSize, 12); // size of central directory
  eocd.writeUInt32LE(centralDirOffset, 16); // offset of central directory
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...localHeaders, ...centralHeaders, eocd]);
}

/**
 * Creates a zip archive file on disk from a directory.
 */
export function createZipArchive(sourceDir: string, destZipPath: string): string {
  const entries: ZipEntry[] = [];

  function scan(dir: string, prefix = '') {
    if (!fs.existsSync(dir)) return;
    const items = fs.readdirSync(dir, { withFileTypes: true });
    for (const item of items) {
      const fullPath = path.join(dir, item.name);
      const relPath = prefix ? `${prefix}/${item.name}` : item.name;

      if (item.isDirectory()) {
        scan(fullPath, relPath);
      } else if (item.isFile()) {
        const data = fs.readFileSync(fullPath);
        entries.push({ name: relPath, data });
      }
    }
  }

  scan(sourceDir);
  const zipBuffer = buildZip(entries);

  const parentDir = path.dirname(destZipPath);
  if (!fs.existsSync(parentDir)) {
    fs.mkdirSync(parentDir, { recursive: true });
  }

  fs.writeFileSync(destZipPath, zipBuffer);
  return destZipPath;
}

/**
 * Extracts a ZIP archive buffer into target directory with collision protection.
 */
export function extractZipArchive(
  zipPath: string,
  targetDir: string,
  options: { force?: boolean } = {}
): string[] {
  const buf = fs.readFileSync(zipPath);
  const extractedFiles: string[] = [];

  // Find End of Central Directory
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }

  if (eocdOffset === -1) {
    throw new Error('Invalid zip file: End of Central Directory not found');
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const centralDirOffset = buf.readUInt32LE(eocdOffset + 16);

  let currentOffset = centralDirOffset;

  for (let e = 0; e < totalEntries; e++) {
    if (buf.readUInt32LE(currentOffset) !== 0x02014b50) {
      break;
    }

    const method = buf.readUInt16LE(currentOffset + 10);
    const compressedSize = buf.readUInt32LE(currentOffset + 20);
    const nameLen = buf.readUInt16LE(currentOffset + 28);
    const extraLen = buf.readUInt16LE(currentOffset + 30);
    const commentLen = buf.readUInt16LE(currentOffset + 32);
    const localHeaderOffset = buf.readUInt32LE(currentOffset + 42);

    const rawFilename = buf.toString('utf-8', currentOffset + 46, currentOffset + 46 + nameLen);
    const filename = rawFilename.replace(/\\/g, '/');

    // Security: Block path traversal attacks
    const normalized = path.normalize(filename).replace(/^(\.\.[\/\\])+/, '');
    if (normalized.includes('..') || path.isAbsolute(normalized)) {
      throw new Error(`Malicious zip entry detected: ${filename}`);
    }

    // Read local header to get to data offset
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataOffset = localHeaderOffset + 30 + localNameLen + localExtraLen;

    const compressedData = buf.subarray(dataOffset, dataOffset + compressedSize);
    let fileData: Buffer;

    if (method === 0) {
      fileData = Buffer.from(compressedData);
    } else if (method === 8) {
      fileData = zlib.inflateRawSync(compressedData);
    } else {
      throw new Error(`Unsupported compression method: ${method}`);
    }

    const outPath = path.join(targetDir, normalized);
    if (filename.endsWith('/')) {
      fs.mkdirSync(outPath, { recursive: true });
    } else {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });

      // Collision protection
      if (fs.existsSync(outPath) && !options.force) {
        // Skip existing file without overwrite
        continue;
      }

      fs.writeFileSync(outPath, fileData);
      extractedFiles.push(normalized);
    }

    currentOffset += 46 + nameLen + extraLen + commentLen;
  }

  return extractedFiles;
}
