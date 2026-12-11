import fs from 'fs';
import zlib from 'zlib';

export interface ExtractedApkIcon {
  data: Buffer;
  mimeType: 'image/png' | 'image/webp' | 'image/jpeg';
  ext: 'png' | 'webp' | 'jpg';
  entryName: string;
}

export interface ExtractedApkMetadata {
  appName: string | null;
  icon: ExtractedApkIcon | null;
}

interface ZipCentralEntry {
  fileName: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

interface TypedValue {
  dataType: number;
  data: number;
}

interface AxmlAttr {
  name: string;
  resourceId: number;
  rawValue: string | null;
  typedValue: TypedValue;
}

interface AxmlElement {
  name: string;
  attrs: AxmlAttr[];
  depth: number;
  parentIndex: number;
}

interface ResourceValueCandidate {
  value: TypedValue;
  language: string;
  country: string;
  density: number;
}

const CHUNK_STRING_POOL = 0x0001;
const CHUNK_TABLE = 0x0002;
const CHUNK_XML = 0x0003;
const CHUNK_XML_START_ELEMENT = 0x0102;
const CHUNK_XML_END_ELEMENT = 0x0103;
const CHUNK_XML_RESOURCE_MAP = 0x0180;
const CHUNK_TABLE_PACKAGE = 0x0200;
const CHUNK_TABLE_TYPE = 0x0201;
const CHUNK_TABLE_TYPE_SPEC = 0x0202;

const TYPE_REFERENCE = 0x01;
const TYPE_STRING = 0x03;

const ATTR_RES_LABEL = 0x01010001;
const ATTR_RES_ICON = 0x01010002;
const ATTR_RES_NAME = 0x01010003;
const ATTR_RES_DRAWABLE = 0x01010199;
const ATTR_RES_ROUND_ICON = 0x0101052c;

const FLAG_SPARSE = 0x01;
const FLAG_OFFSET16 = 0x02;
const ENTRY_FLAG_COMPLEX = 0x0001;
const ENTRY_FLAG_COMPACT = 0x0008;
const NO_ENTRY_32 = 0xffffffff;
const NO_ENTRY_16 = 0xffff;

function readZipCentralDirectoryFromFd(fd: number, fileSize: number): ZipCentralEntry[] {
  const maxTail = Math.min(fileSize, 65536 + 22);
  if (maxTail < 22) return [];
  const tailOffset = fileSize - maxTail;
  const tailBuf = Buffer.allocUnsafe(maxTail);
  let totalRead = 0;
  while (totalRead < maxTail) {
    const n = fs.readSync(fd, tailBuf, totalRead, maxTail - totalRead, tailOffset + totalRead);
    if (n <= 0) break;
    totalRead += n;
  }
  const searchBuf = tailBuf.subarray(0, totalRead);

  // Locate EOCD signature 0x06054b50 from end
  let eocdPos = -1;
  for (let i = searchBuf.length - 22; i >= 0; i--) {
    if (
      searchBuf[i] === 0x50 &&
      searchBuf[i + 1] === 0x4b &&
      searchBuf[i + 2] === 0x05 &&
      searchBuf[i + 3] === 0x06
    ) {
      const commentLen = searchBuf.readUInt16LE(i + 20);
      if (i + 22 + commentLen <= searchBuf.length) {
        eocdPos = i;
        break;
      }
    }
  }
  if (eocdPos < 0) return [];

  const totalEntries = searchBuf.readUInt16LE(eocdPos + 10);
  const cdSize = searchBuf.readUInt32LE(eocdPos + 12);
  const cdOffset = searchBuf.readUInt32LE(eocdPos + 16);

  if (cdOffset + cdSize > fileSize || cdSize === 0 || cdSize > 64 * 1024 * 1024) {
    return [];
  }

  const cdBuf = Buffer.allocUnsafe(cdSize);
  let cdRead = 0;
  while (cdRead < cdSize) {
    const n = fs.readSync(fd, cdBuf, cdRead, cdSize - cdRead, cdOffset + cdRead);
    if (n <= 0) break;
    cdRead += n;
  }

  const entries: ZipCentralEntry[] = [];
  let cursor = 0;
  while (cursor + 46 <= cdRead && entries.length < totalEntries + 1024) {
    if (cdBuf.readUInt32LE(cursor) !== 0x02014b50) break;
    const compressionMethod = cdBuf.readUInt16LE(cursor + 10);
    const compressedSize = cdBuf.readUInt32LE(cursor + 20);
    const uncompressedSize = cdBuf.readUInt32LE(cursor + 24);
    const nameLen = cdBuf.readUInt16LE(cursor + 28);
    const extraLen = cdBuf.readUInt16LE(cursor + 30);
    const commentLen = cdBuf.readUInt16LE(cursor + 32);
    const localHeaderOffset = cdBuf.readUInt32LE(cursor + 42);
    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd > cdRead) break;

    const fileName = cdBuf.subarray(cursor + 46, nameEnd).toString('utf-8');
    entries.push({
      fileName,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    cursor = nameEnd + extraLen + commentLen;
  }

  return entries;
}

function readZipEntryFromFd(
  fd: number,
  fileSize: number,
  entry: ZipCentralEntry,
  maxBytes = 24 * 1024 * 1024,
): Buffer | null {
  if (
    entry.localHeaderOffset < 0 ||
    entry.localHeaderOffset + 30 > fileSize ||
    entry.compressedSize > maxBytes ||
    entry.uncompressedSize > maxBytes
  ) {
    return null;
  }

  const lfh = Buffer.allocUnsafe(30);
  const lfhRead = fs.readSync(fd, lfh, 0, 30, entry.localHeaderOffset);
  if (lfhRead < 30 || lfh.readUInt32LE(0) !== 0x04034b50) {
    return null;
  }

  const nameLen = lfh.readUInt16LE(26);
  const extraLen = lfh.readUInt16LE(28);
  const dataOffset = entry.localHeaderOffset + 30 + nameLen + extraLen;
  if (dataOffset + entry.compressedSize > fileSize) {
    return null;
  }

  const compBuf = Buffer.allocUnsafe(entry.compressedSize);
  let total = 0;
  while (total < entry.compressedSize) {
    const n = fs.readSync(fd, compBuf, total, entry.compressedSize - total, dataOffset + total);
    if (n <= 0) break;
    total += n;
  }
  if (total < entry.compressedSize) return null;

  if (entry.compressionMethod === 0) {
    return compBuf;
  }
  if (entry.compressionMethod === 8) {
    try {
      return zlib.inflateRawSync(compBuf);
    } catch {
      return null;
    }
  }
  return null;
}

function parseStringPool(buf: Buffer, chunkStart: number, chunkSize: number): string[] {
  if (chunkStart + 28 > buf.length || chunkStart + chunkSize > buf.length) return [];
  const headerSize = buf.readUInt16LE(chunkStart + 2);
  const stringCount = buf.readUInt32LE(chunkStart + 8);
  const flags = buf.readUInt32LE(chunkStart + 16);
  const stringsStartRel = buf.readUInt32LE(chunkStart + 20);
  const isUtf8 = (flags & 0x0100) !== 0;

  const offsetsBase = chunkStart + headerSize;
  const stringsBase = chunkStart + stringsStartRel;
  const result: string[] = new Array(stringCount);

  for (let i = 0; i < stringCount; i++) {
    const offPos = offsetsBase + i * 4;
    if (offPos + 4 > chunkStart + chunkSize) {
      result[i] = '';
      continue;
    }
    const rel = buf.readUInt32LE(offPos);
    let pos = stringsBase + rel;
    if (pos < stringsBase || pos >= chunkStart + chunkSize) {
      result[i] = '';
      continue;
    }

    if (isUtf8) {
      // UTF-16 char len (1 or 2 bytes)
      const c0 = buf[pos++];
      if ((c0 & 0x80) !== 0) pos++;
      if (pos >= chunkStart + chunkSize) {
        result[i] = '';
        continue;
      }
      // UTF-8 byte len (1 or 2 bytes)
      let byteLen = buf[pos++];
      if ((byteLen & 0x80) !== 0) {
        if (pos >= chunkStart + chunkSize) {
          result[i] = '';
          continue;
        }
        byteLen = ((byteLen & 0x7f) << 8) | buf[pos++];
      }
      const end = Math.min(pos + byteLen, chunkStart + chunkSize);
      result[i] = buf.subarray(pos, end).toString('utf-8');
    } else {
      if (pos + 2 > chunkStart + chunkSize) {
        result[i] = '';
        continue;
      }
      let charLen = buf.readUInt16LE(pos);
      pos += 2;
      if ((charLen & 0x8000) !== 0) {
        if (pos + 2 > chunkStart + chunkSize) {
          result[i] = '';
          continue;
        }
        charLen = ((charLen & 0x7fff) << 16) | buf.readUInt16LE(pos);
        pos += 2;
      }
      const end = Math.min(pos + charLen * 2, chunkStart + chunkSize);
      result[i] = buf.subarray(pos, end).toString('utf16le');
    }
  }

  return result;
}

function parseAxmlElements(buf: Buffer): AxmlElement[] {
  if (buf.length < 8) return [];
  if (buf.readUInt16LE(0) !== CHUNK_XML) return [];
  const rootHeaderSize = buf.readUInt16LE(2);
  const rootSize = Math.min(buf.readUInt32LE(4), buf.length);

  let strings: string[] = [];
  let resIds: number[] = [];
  const elements: AxmlElement[] = [];
  const stack: number[] = [];

  let cursor = rootHeaderSize;
  while (cursor + 8 <= rootSize) {
    const chunkType = buf.readUInt16LE(cursor);
    const headerSize = buf.readUInt16LE(cursor + 2);
    const chunkSize = buf.readUInt32LE(cursor + 4);
    if (chunkSize < 8 || cursor + chunkSize > rootSize) break;

    if (chunkType === CHUNK_STRING_POOL) {
      strings = parseStringPool(buf, cursor, chunkSize);
    } else if (chunkType === CHUNK_XML_RESOURCE_MAP) {
      const count = Math.floor((chunkSize - headerSize) / 4);
      resIds = [];
      for (let i = 0; i < count; i++) {
        resIds.push(buf.readUInt32LE(cursor + headerSize + i * 4));
      }
    } else if (chunkType === CHUNK_XML_START_ELEMENT) {
      const extStart = cursor + headerSize;
      if (extStart + 20 <= cursor + chunkSize) {
        const nameIdx = buf.readInt32LE(extStart + 4);
        const attrStart = buf.readUInt16LE(extStart + 8);
        const attrSize = buf.readUInt16LE(extStart + 10) || 20;
        const attrCount = buf.readUInt16LE(extStart + 12);
        const elemName = nameIdx >= 0 && nameIdx < strings.length ? strings[nameIdx] : '';

        const attrs: AxmlAttr[] = [];
        for (let i = 0; i < attrCount; i++) {
          const aOff = extStart + attrStart + i * attrSize;
          if (aOff + 20 > cursor + chunkSize) break;
          const aNameIdx = buf.readInt32LE(aOff + 4);
          const rawValIdx = buf.readInt32LE(aOff + 8);
          const dataType = buf.readUInt8(aOff + 15);
          const data = buf.readUInt32LE(aOff + 16);

          const attrName = aNameIdx >= 0 && aNameIdx < strings.length ? strings[aNameIdx] : '';
          const resourceId = aNameIdx >= 0 && aNameIdx < resIds.length ? resIds[aNameIdx] : 0;
          let rawValue: string | null = null;
          if (rawValIdx >= 0 && rawValIdx < strings.length) {
            rawValue = strings[rawValIdx];
          } else if (dataType === TYPE_STRING && data < strings.length) {
            rawValue = strings[data];
          }

          attrs.push({
            name: attrName,
            resourceId,
            rawValue,
            typedValue: { dataType, data },
          });
        }

        const parentIndex = stack.length > 0 ? stack[stack.length - 1] : -1;
        const elIndex = elements.length;
        elements.push({
          name: elemName,
          attrs,
          depth: stack.length,
          parentIndex,
        });
        stack.push(elIndex);
      }
    } else if (chunkType === CHUNK_XML_END_ELEMENT) {
      if (stack.length > 0) stack.pop();
    }

    cursor += chunkSize;
  }

  return elements;
}

function decodeLocaleCode(b0: number, b1: number): string {
  if (b0 === 0 && b1 === 0) return '';
  if ((b0 & 0x80) !== 0) {
    // Packed 3-letter ISO-639-2 / ISO-3166 code (each letter is 5 bits, base 'a')
    const c1 = ((b1 & 0x1f) + 0x61) & 0xff;
    const c2 = ((((b0 & 0x03) << 3) | ((b1 >> 5) & 0x07)) + 0x61) & 0xff;
    const c3 = (((b0 >> 2) & 0x1f) + 0x61) & 0xff;
    return String.fromCharCode(c1, c2, c3);
  }
  return String.fromCharCode(b0, b1).replace(/\0/g, '').toLowerCase();
}

function parseResourcesArsc(buf: Buffer): {
  globalStrings: string[];
  resources: Map<number, ResourceValueCandidate[]>;
} {
  const resources = new Map<number, ResourceValueCandidate[]>();
  if (buf.length < 12 || buf.readUInt16LE(0) !== CHUNK_TABLE) {
    return { globalStrings: [], resources };
  }

  const rootHeaderSize = buf.readUInt16LE(2);
  const rootSize = Math.min(buf.readUInt32LE(4), buf.length);
  let globalStrings: string[] = [];

  let cursor = rootHeaderSize;
  while (cursor + 8 <= rootSize) {
    const chunkType = buf.readUInt16LE(cursor);
    const headerSize = buf.readUInt16LE(cursor + 2);
    const chunkSize = buf.readUInt32LE(cursor + 4);
    if (chunkSize < 8 || cursor + chunkSize > rootSize) break;

    if (chunkType === CHUNK_STRING_POOL && globalStrings.length === 0) {
      globalStrings = parseStringPool(buf, cursor, chunkSize);
    } else if (chunkType === CHUNK_TABLE_PACKAGE) {
      const pkgId = buf.readUInt32LE(cursor + 8) & 0xff;
      const pkgEnd = cursor + chunkSize;
      let pCursor = cursor + headerSize;

      while (pCursor + 8 <= pkgEnd) {
        const subType = buf.readUInt16LE(pCursor);
        const subHeaderSize = buf.readUInt16LE(pCursor + 2);
        const subSize = buf.readUInt32LE(pCursor + 4);
        if (subSize < 8 || pCursor + subSize > pkgEnd) break;

        if (subType === CHUNK_TABLE_TYPE && subHeaderSize >= 28 && pCursor + subHeaderSize <= pkgEnd) {
          const typeId = buf.readUInt8(pCursor + 8);
          const flags = buf.readUInt8(pCursor + 9);
          const entryCount = buf.readUInt32LE(pCursor + 12);
          const entriesStartRel = buf.readUInt32LE(pCursor + 16);
          const entriesBase = pCursor + entriesStartRel;

          // ResTable_config begins at pCursor + 20
          const lang0 = buf.readUInt8(pCursor + 28);
          const lang1 = buf.readUInt8(pCursor + 29);
          const country0 = buf.readUInt8(pCursor + 30);
          const country1 = buf.readUInt8(pCursor + 31);
          const language = decodeLocaleCode(lang0, lang1);
          const country = country0 === 0 && country1 === 0 ? '' : String.fromCharCode(country0, country1).toLowerCase();
          const density = pCursor + 36 <= pCursor + subHeaderSize ? buf.readUInt16LE(pCursor + 34) : 0;

          const offsetsBase = pCursor + subHeaderSize;
          const isSparse = (flags & FLAG_SPARSE) !== 0;
          const isOffset16 = (flags & FLAG_OFFSET16) !== 0;
          const typeEnd = pCursor + subSize;

          for (let i = 0; i < entryCount; i++) {
            let entryIndex = i;
            let entryOffset = -1;

            if (isSparse) {
              const pairPos = offsetsBase + i * 4;
              if (pairPos + 4 > typeEnd || pairPos + 4 > entriesBase) break;
              entryIndex = buf.readUInt16LE(pairPos);
              const off16 = buf.readUInt16LE(pairPos + 2);
              if (off16 !== NO_ENTRY_16) {
                entryOffset = entriesBase + off16 * 4;
              }
            } else if (isOffset16) {
              const offPos = offsetsBase + i * 2;
              if (offPos + 2 > typeEnd || offPos + 2 > entriesBase) break;
              const off16 = buf.readUInt16LE(offPos);
              if (off16 !== NO_ENTRY_16) {
                entryOffset = entriesBase + off16 * 4;
              }
            } else {
              const offPos = offsetsBase + i * 4;
              if (offPos + 4 > typeEnd || offPos + 4 > entriesBase) break;
              const off32 = buf.readUInt32LE(offPos);
              if (off32 !== NO_ENTRY_32) {
                entryOffset = entriesBase + off32;
              }
            }

            if (entryOffset < entriesBase || entryOffset + 8 > typeEnd) continue;

            const firstWord = buf.readUInt16LE(entryOffset);
            const entryFlags = buf.readUInt16LE(entryOffset + 2);
            let typedValue: TypedValue | null = null;

            if ((entryFlags & ENTRY_FLAG_COMPACT) !== 0) {
              // Compact ResTable_entry (8 bytes): key(u16), flags(u16 with type in high byte), data(u32)
              if ((entryFlags & ENTRY_FLAG_COMPLEX) === 0) {
                typedValue = {
                  dataType: (entryFlags >> 8) & 0xff,
                  data: buf.readUInt32LE(entryOffset + 4),
                };
              }
            } else if ((entryFlags & ENTRY_FLAG_COMPLEX) === 0) {
              const valOffset = entryOffset + firstWord;
              if (valOffset + 8 <= typeEnd) {
                typedValue = {
                  dataType: buf.readUInt8(valOffset + 3),
                  data: buf.readUInt32LE(valOffset + 4),
                };
              }
            }

            if (typedValue && (typedValue.dataType === TYPE_STRING || typedValue.dataType === TYPE_REFERENCE)) {
              const resId = ((pkgId & 0xff) << 24) | ((typeId & 0xff) << 16) | (entryIndex & 0xffff);
              let list = resources.get(resId);
              if (!list) {
                list = [];
                resources.set(resId, list);
              }
              list.push({
                value: typedValue,
                language,
                country,
                density,
              });
            }
          }
        } else if (subType === CHUNK_TABLE_TYPE_SPEC) {
          // Skip cleanly
        }

        pCursor += subSize;
      }
    }

    cursor += chunkSize;
  }

  return { globalStrings, resources };
}

function scoreLabelCandidate(c: ResourceValueCandidate): number {
  let score = 0;
  if (c.language === 'pt' && c.country === 'br') score += 100;
  else if (c.language === 'pt') score += 90;
  else if (c.language === '') score += 80;
  else if (c.language === 'en') score += 60;
  else score += 20;
  return score;
}

function resolveLabelCandidates(
  resId: number,
  table: { globalStrings: string[]; resources: Map<number, ResourceValueCandidate[]> },
  visited = new Set<number>(),
): string | null {
  if (!resId || visited.has(resId) || visited.size > 6) return null;
  visited.add(resId);

  const candidates = table.resources.get(resId);
  if (!candidates || candidates.length === 0) return null;

  const sorted = [...candidates].sort((a, b) => scoreLabelCandidate(b) - scoreLabelCandidate(a));
  for (const cand of sorted) {
    if (cand.value.dataType === TYPE_STRING) {
      const str = table.globalStrings[cand.value.data]?.trim();
      if (str) return str;
    } else if (cand.value.dataType === TYPE_REFERENCE && cand.value.data !== 0) {
      const nested = resolveLabelCandidates(cand.value.data, table, new Set(visited));
      if (nested) return nested;
    }
  }
  return null;
}

function detectImageTypeFromPath(entryPath: string): { mimeType: ExtractedApkIcon['mimeType']; ext: ExtractedApkIcon['ext'] } | null {
  const lower = entryPath.toLowerCase();
  if (lower.endsWith('.png')) return { mimeType: 'image/png', ext: 'png' };
  if (lower.endsWith('.webp')) return { mimeType: 'image/webp', ext: 'webp' };
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return { mimeType: 'image/jpeg', ext: 'jpg' };
  return null;
}

export function detectImageTypeFromMagic(buf: Buffer): { mimeType: ExtractedApkIcon['mimeType']; ext: ExtractedApkIcon['ext'] } | null {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { mimeType: 'image/png', ext: 'png' };
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mimeType: 'image/webp', ext: 'webp' };
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: 'jpg' };
  }
  return null;
}

function inferDensityScore(density: number, entryPath: string): number {
  const lower = entryPath.toLowerCase();
  // Prefer crisp raster densities (xxhdpi 480 / xxxhdpi 640 / xhdpi 320)
  let score = 0;
  if (density === 640 || lower.includes('xxxhdpi')) score = 640;
  else if (density === 480 || lower.includes('xxhdpi')) score = 620;
  else if (density === 320 || lower.includes('xhdpi')) score = 500;
  else if (density === 240 || lower.includes('hdpi')) score = 400;
  else if (density === 160 || lower.includes('mdpi')) score = 300;
  else if (density === 120 || lower.includes('ldpi')) score = 150;
  else if (density === 65534 || density === 65535 || lower.includes('anydpi') || lower.includes('nodpi')) score = 250;
  else score = density > 0 ? Math.min(density, 600) : 200;

  if (lower.endsWith('.png') || lower.endsWith('.webp') || lower.endsWith('.jpg') || lower.endsWith('.jpeg')) {
    score += 1000;
  }
  if (lower.includes('/mipmap')) {
    score += 50;
  }
  return score;
}

function collectIconPaths(
  resId: number,
  table: { globalStrings: string[]; resources: Map<number, ResourceValueCandidate[]> },
  visited = new Set<number>(),
): Array<{ path: string; density: number }> {
  if (!resId || visited.has(resId) || visited.size > 6) return [];
  visited.add(resId);

  const candidates = table.resources.get(resId);
  if (!candidates) return [];

  const paths: Array<{ path: string; density: number }> = [];
  for (const cand of candidates) {
    if (cand.value.dataType === TYPE_STRING) {
      const p = table.globalStrings[cand.value.data]?.trim();
      if (p) paths.push({ path: p, density: cand.density });
    } else if (cand.value.dataType === TYPE_REFERENCE && cand.value.data !== 0) {
      paths.push(...collectIconPaths(cand.value.data, table, new Set(visited)));
    }
  }
  return paths;
}

function findAttr(el: AxmlElement, resId: number, fallbackName: string): AxmlAttr | undefined {
  return el.attrs.find((a) => a.resourceId === resId) || el.attrs.find((a) => a.name === fallbackName);
}

function findLauncherActivityElement(elements: AxmlElement[]): AxmlElement | undefined {
  const appElIdx = elements.findIndex((el) => el.name === 'application');
  const activityIndices: number[] = [];

  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if ((el.name === 'activity' || el.name === 'activity-alias') && (appElIdx < 0 || el.parentIndex === appElIdx)) {
      activityIndices.push(i);
    }
  }

  for (const actIdx of activityIndices) {
    let hasMain = false;
    let hasLauncher = false;
    for (let j = actIdx + 1; j < elements.length; j++) {
      const child = elements[j];
      if (child.depth <= elements[actIdx].depth) break;
      if (child.name === 'action') {
        const nameAttr = findAttr(child, ATTR_RES_NAME, 'name');
        if (nameAttr?.rawValue === 'android.intent.action.MAIN') hasMain = true;
      } else if (child.name === 'category') {
        const nameAttr = findAttr(child, ATTR_RES_NAME, 'name');
        if (nameAttr?.rawValue === 'android.intent.category.LAUNCHER') hasLauncher = true;
      }
    }
    if (hasMain && hasLauncher) {
      return elements[actIdx];
    }
  }

  return undefined;
}

function resolveAdaptiveIconForegroundIds(xmlBuf: Buffer): number[] {
  const elements = parseAxmlElements(xmlBuf);
  const resIds: number[] = [];
  for (const el of elements) {
    if (el.name === 'foreground' || el.name === 'monochrome' || el.name === 'bitmap') {
      const drawableAttr =
        findAttr(el, ATTR_RES_DRAWABLE, 'drawable') || findAttr(el, 0x01010119, 'src');
      if (drawableAttr?.typedValue.dataType === TYPE_REFERENCE && drawableAttr.typedValue.data !== 0) {
        resIds.push(drawableAttr.typedValue.data);
      }
    }
  }
  return resIds;
}

export function extractApkMetadataFromFile(apkPath: string): ExtractedApkMetadata {
  let fd: number | null = null;
  try {
    const stat = fs.statSync(apkPath);
    if (!stat.isFile() || stat.size < 22) {
      return { appName: null, icon: null };
    }

    fd = fs.openSync(apkPath, 'r');
    const entries = readZipCentralDirectoryFromFd(fd, stat.size);
    if (entries.length === 0) {
      return { appName: null, icon: null };
    }

    const entryMap = new Map<string, ZipCentralEntry>();
    for (const e of entries) {
      entryMap.set(e.fileName, e);
    }

    const manifestEntry = entryMap.get('AndroidManifest.xml');
    if (!manifestEntry) {
      return { appName: null, icon: null };
    }

    const manifestBuf = readZipEntryFromFd(fd, stat.size, manifestEntry, 8 * 1024 * 1024);
    if (!manifestBuf) {
      return { appName: null, icon: null };
    }

    const elements = parseAxmlElements(manifestBuf);
    const appEl = elements.find((el) => el.name === 'application');
    const launcherEl = findLauncherActivityElement(elements);

    const arscEntry = entryMap.get('resources.arsc');
    const arscBuf = arscEntry ? readZipEntryFromFd(fd, stat.size, arscEntry, 32 * 1024 * 1024) : null;
    const table = arscBuf
      ? parseResourcesArsc(arscBuf)
      : { globalStrings: [], resources: new Map<number, ResourceValueCandidate[]>() };

    const resolveLabelFromElement = (el: AxmlElement | undefined): string | null => {
      if (!el) return null;
      const labelAttr = findAttr(el, ATTR_RES_LABEL, 'label');
      if (!labelAttr) return null;
      if (labelAttr.typedValue.dataType === TYPE_REFERENCE && labelAttr.typedValue.data !== 0) {
        const resolved = resolveLabelCandidates(labelAttr.typedValue.data, table);
        if (resolved) return resolved;
      }
      if (labelAttr.rawValue && !labelAttr.rawValue.startsWith('@')) {
        const trimmed = labelAttr.rawValue.trim();
        if (trimmed) return trimmed;
      }
      return null;
    };

    const appName = resolveLabelFromElement(appEl) ?? resolveLabelFromElement(launcherEl);

    const candidateIconIds: number[] = [];
    for (const el of [launcherEl, appEl]) {
      if (!el) continue;
      const roundAttr = findAttr(el, ATTR_RES_ROUND_ICON, 'roundIcon');
      const iconAttr = findAttr(el, ATTR_RES_ICON, 'icon');
      for (const attr of [iconAttr, roundAttr]) {
        if (attr?.typedValue.dataType === TYPE_REFERENCE && attr.typedValue.data !== 0) {
          candidateIconIds.push(attr.typedValue.data);
        }
      }
    }

    const iconCandidates: Array<{ path: string; density: number }> = [];
    for (const resId of candidateIconIds) {
      iconCandidates.push(...collectIconPaths(resId, table));
    }

    // Check raster candidates first
    const pickRasterIcon = (candidates: Array<{ path: string; density: number }>): ExtractedApkIcon | null => {
      const sorted = [...candidates]
        .filter((c) => detectImageTypeFromPath(c.path) !== null)
        .sort((a, b) => inferDensityScore(b.density, b.path) - inferDensityScore(a.density, a.path));

      for (const cand of sorted) {
        const zipEntry = entryMap.get(cand.path);
        if (!zipEntry || fd === null) continue;
        const raw = readZipEntryFromFd(fd, stat.size, zipEntry, 8 * 1024 * 1024);
        if (!raw || raw.length === 0) continue;
        const detected = detectImageTypeFromMagic(raw);
        if (!detected) continue;
        return {
          data: raw,
          mimeType: detected.mimeType,
          ext: detected.ext,
          entryName: cand.path,
        };
      }
      return null;
    };

    let icon = pickRasterIcon(iconCandidates);

    // Adaptive icon XML fallback (res/mipmap-anydpi-v26/ic_launcher.xml -> <foreground android:drawable="@..."/>)
    if (!icon) {
      const xmlCandidates = iconCandidates.filter((c) => c.path.toLowerCase().endsWith('.xml'));
      for (const xmlCand of xmlCandidates) {
        const xmlEntry = entryMap.get(xmlCand.path);
        if (!xmlEntry) continue;
        const xmlBuf = readZipEntryFromFd(fd, stat.size, xmlEntry, 2 * 1024 * 1024);
        if (!xmlBuf) continue;
        const fgIds = resolveAdaptiveIconForegroundIds(xmlBuf);
        const fgPaths: Array<{ path: string; density: number }> = [];
        for (const fgId of fgIds) {
          fgPaths.push(...collectIconPaths(fgId, table));
        }
        icon = pickRasterIcon(fgPaths);
        if (icon) break;
      }
    }

    return { appName, icon };
  } catch {
    return { appName: null, icon: null };
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}
