import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { extractApkMetadataFromFile } from './apkMetadata';

function buildZip(files: Array<{ name: string; data: Buffer; deflate?: boolean }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf-8');
    const method = f.deflate ? 8 : 0;
    const payload = f.deflate ? zlib.deflateRawSync(f.data) : f.data;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(0, 14); // crc ignored by reader
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(f.data.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localParts.push(lfh, nameBuf, payload);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(0, 16);
    cd.writeUInt32LE(payload.length, 20);
    cd.writeUInt32LE(f.data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt32LE(offset, 42);

    centralParts.push(cd, nameBuf);
    offset += lfh.length + nameBuf.length + payload.length;
  }

  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function buildStringPoolChunk(strings: string[], utf8 = true): Buffer {
  const encodedStrings: Buffer[] = [];
  const offsets: number[] = [];
  let curOffset = 0;

  for (const str of strings) {
    offsets.push(curOffset);
    if (utf8) {
      const charLenBuf = Buffer.from([str.length & 0x7f]);
      const utf8Buf = Buffer.from(str, 'utf-8');
      const byteLenBuf = Buffer.from([utf8Buf.length & 0x7f]);
      const entry = Buffer.concat([charLenBuf, byteLenBuf, utf8Buf, Buffer.from([0])]);
      encodedStrings.push(entry);
      curOffset += entry.length;
    } else {
      const u16 = Buffer.from(str, 'utf16le');
      const lenBuf = Buffer.alloc(2);
      lenBuf.writeUInt16LE(str.length, 0);
      const entry = Buffer.concat([lenBuf, u16, Buffer.from([0, 0])]);
      encodedStrings.push(entry);
      curOffset += entry.length;
    }
  }

  let stringsData = Buffer.concat(encodedStrings);
  const pad = (4 - (stringsData.length % 4)) % 4;
  if (pad > 0) stringsData = Buffer.concat([stringsData, Buffer.alloc(pad)]);

  const headerSize = 28;
  const offsetsBuf = Buffer.alloc(offsets.length * 4);
  offsets.forEach((off, idx) => offsetsBuf.writeUInt32LE(off, idx * 4));

  const stringsStart = headerSize + offsetsBuf.length;
  const totalSize = stringsStart + stringsData.length;

  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0x0001, 0);
  header.writeUInt16LE(headerSize, 2);
  header.writeUInt32LE(totalSize, 4);
  header.writeUInt32LE(strings.length, 8);
  header.writeUInt32LE(0, 12);
  header.writeUInt32LE(utf8 ? 0x0100 : 0, 16);
  header.writeUInt32LE(stringsStart, 20);
  header.writeUInt32LE(0, 24);

  return Buffer.concat([header, offsetsBuf, stringsData]);
}

interface XmlNodeSpec {
  name: string;
  attrs?: Array<{ name: string; resId?: number; rawString?: string; dataType: number; data: number }>;
  children?: XmlNodeSpec[];
}

function buildAxml(root: XmlNodeSpec): Buffer {
  const stringList: string[] = [];
  const resIdByStringIdx: number[] = [];

  const intern = (s: string, resId = 0): number => {
    const existing = stringList.indexOf(s);
    if (existing >= 0) {
      if (resId && !resIdByStringIdx[existing]) resIdByStringIdx[existing] = resId;
      return existing;
    }
    stringList.push(s);
    resIdByStringIdx.push(resId);
    return stringList.length - 1;
  };

  // Pre-intern attr names with resIds first so resource map aligns cleanly
  const registerNode = (node: XmlNodeSpec) => {
    for (const a of node.attrs || []) {
      intern(a.name, a.resId || 0);
    }
    for (const ch of node.children || []) registerNode(ch);
  };
  registerNode(root);

  const chunks: Buffer[] = [];

  const emitNode = (node: XmlNodeSpec) => {
    const nameIdx = intern(node.name);
    const attrs = node.attrs || [];
    const attrBufs: Buffer[] = [];
    for (const a of attrs) {
      const aNameIdx = intern(a.name, a.resId || 0);
      const rawIdx = a.rawString !== undefined ? intern(a.rawString) : -1;
      const ab = Buffer.alloc(20);
      ab.writeInt32LE(-1, 0);
      ab.writeInt32LE(aNameIdx, 4);
      ab.writeInt32LE(rawIdx, 8);
      ab.writeUInt16LE(8, 12);
      ab.writeUInt8(0, 14);
      ab.writeUInt8(a.dataType, 15);
      ab.writeUInt32LE(a.data >>> 0, 16);
      attrBufs.push(ab);
    }

    const startNode = Buffer.alloc(16 + 20);
    startNode.writeUInt16LE(0x0102, 0);
    startNode.writeUInt16LE(16, 2);
    startNode.writeUInt32LE(36 + attrs.length * 20, 4);
    startNode.writeUInt32LE(1, 8);
    startNode.writeInt32LE(-1, 12);
    startNode.writeInt32LE(-1, 16);
    startNode.writeInt32LE(nameIdx, 20);
    startNode.writeUInt16LE(20, 24);
    startNode.writeUInt16LE(20, 26);
    startNode.writeUInt16LE(attrs.length, 28);
    chunks.push(startNode, ...attrBufs);

    for (const ch of node.children || []) emitNode(ch);

    const endNode = Buffer.alloc(24);
    endNode.writeUInt16LE(0x0103, 0);
    endNode.writeUInt16LE(16, 2);
    endNode.writeUInt32LE(24, 4);
    endNode.writeUInt32LE(1, 8);
    endNode.writeInt32LE(-1, 12);
    endNode.writeInt32LE(-1, 16);
    endNode.writeInt32LE(nameIdx, 20);
    chunks.push(endNode);
  };

  emitNode(root);

  const strChunk = buildStringPoolChunk(stringList, true);
  const mapChunk = Buffer.alloc(8 + resIdByStringIdx.length * 4);
  mapChunk.writeUInt16LE(0x0180, 0);
  mapChunk.writeUInt16LE(8, 2);
  mapChunk.writeUInt32LE(mapChunk.length, 4);
  resIdByStringIdx.forEach((rid, idx) => mapChunk.writeUInt32LE(rid >>> 0, 8 + idx * 4));

  const body = Buffer.concat([strChunk, mapChunk, ...chunks]);
  const rootHeader = Buffer.alloc(8);
  rootHeader.writeUInt16LE(0x0003, 0);
  rootHeader.writeUInt16LE(8, 2);
  rootHeader.writeUInt32LE(8 + body.length, 4);
  return Buffer.concat([rootHeader, body]);
}

interface ArscTypeConfig {
  typeId: number;
  language?: string;
  country?: string;
  density?: number;
  flags?: number;
  entries: Array<{ index: number; dataType: number; data: number; compact?: boolean }>;
}

function buildResourcesArsc(globalStrings: string[], pkgId: number, types: ArscTypeConfig[]): Buffer {
  const globalPool = buildStringPoolChunk(globalStrings, true);
  const typeChunks: Buffer[] = [];

  for (const t of types) {
    const flags = t.flags ?? 0;
    const isOffset16 = (flags & 0x02) !== 0;
    const headerSize = 20 + 32; // ResTable_type header (20) + ResTable_config (32)
    const maxIndex = t.entries.reduce((m, e) => Math.max(m, e.index), -1);
    const entryCount = maxIndex + 1;

    const offsetsSize = isOffset16 ? entryCount * 2 : entryCount * 4;
    const padOffsets = (4 - (offsetsSize % 4)) % 4;
    const offsetsBuf = Buffer.alloc(offsetsSize + padOffsets, 0xff);
    const entryBuffers: Buffer[] = [];
    let currentDataOffset = 0;

    for (const e of t.entries) {
      if (isOffset16) {
        offsetsBuf.writeUInt16LE(currentDataOffset / 4, e.index * 2);
      } else {
        offsetsBuf.writeUInt32LE(currentDataOffset, e.index * 4);
      }

      if (e.compact) {
        const eb = Buffer.alloc(8);
        eb.writeUInt16LE(0, 0);
        eb.writeUInt16LE(0x0008 | ((e.dataType & 0xff) << 8), 2);
        eb.writeUInt32LE(e.data >>> 0, 4);
        entryBuffers.push(eb);
        currentDataOffset += eb.length;
      } else {
        const eb = Buffer.alloc(16);
        eb.writeUInt16LE(8, 0); // entry size
        eb.writeUInt16LE(0, 2); // simple flags
        eb.writeUInt32LE(0, 4); // key string ref
        eb.writeUInt16LE(8, 8); // Res_value size
        eb.writeUInt8(0, 10); // res0
        eb.writeUInt8(e.dataType, 11);
        eb.writeUInt32LE(e.data >>> 0, 12);
        entryBuffers.push(eb);
        currentDataOffset += eb.length;
      }
    }

    const entriesData = Buffer.concat(entryBuffers);
    const entriesStart = headerSize + offsetsBuf.length;
    const totalTypeSize = entriesStart + entriesData.length;

    const typeHdr = Buffer.alloc(headerSize);
    typeHdr.writeUInt16LE(0x0201, 0);
    typeHdr.writeUInt16LE(headerSize, 2);
    typeHdr.writeUInt32LE(totalTypeSize, 4);
    typeHdr.writeUInt8(t.typeId, 8);
    typeHdr.writeUInt8(flags, 9);
    typeHdr.writeUInt32LE(entryCount, 12);
    typeHdr.writeUInt32LE(entriesStart, 16);

    // ResTable_config at +20
    typeHdr.writeUInt32LE(32, 20);
    if (t.language && t.language.length === 2) {
      typeHdr.writeUInt8(t.language.charCodeAt(0), 28);
      typeHdr.writeUInt8(t.language.charCodeAt(1), 29);
    }
    if (t.country && t.country.length === 2) {
      typeHdr.writeUInt8(t.country.charCodeAt(0), 30);
      typeHdr.writeUInt8(t.country.charCodeAt(1), 31);
    }
    if (t.density) {
      typeHdr.writeUInt16LE(t.density, 34);
    }

    typeChunks.push(Buffer.concat([typeHdr, offsetsBuf, entriesData]));
  }

  const pkgHeaderSize = 288;
  const pkgBody = Buffer.concat(typeChunks);
  const pkgHdr = Buffer.alloc(pkgHeaderSize);
  pkgHdr.writeUInt16LE(0x0200, 0);
  pkgHdr.writeUInt16LE(pkgHeaderSize, 2);
  pkgHdr.writeUInt32LE(pkgHeaderSize + pkgBody.length, 4);
  pkgHdr.writeUInt32LE(pkgId, 8);

  const tableBody = Buffer.concat([globalPool, pkgHdr, pkgBody]);
  const tableHdr = Buffer.alloc(12);
  tableHdr.writeUInt16LE(0x0002, 0);
  tableHdr.writeUInt16LE(12, 2);
  tableHdr.writeUInt32LE(12 + tableBody.length, 4);
  tableHdr.writeUInt32LE(1, 8);
  return Buffer.concat([tableHdr, tableBody]);
}

const FAKE_PNG_LOW = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
const FAKE_PNG_HIGH = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x99, 0x88, 0x77]);

test('extractApkMetadataFromFile extrai nome localizado (pt-BR) e ícone PNG de maior densidade de APK real em formato binário', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-cc-apk-meta-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const manifest = buildAxml({
    name: 'manifest',
    children: [
      {
        name: 'application',
        attrs: [
          { name: 'label', resId: 0x01010001, dataType: 0x01, data: 0x7f010000 },
          { name: 'icon', resId: 0x01010002, dataType: 0x01, data: 0x7f020000 },
        ],
      },
    ],
  });

  const arsc = buildResourcesArsc(
    ['Default Name', 'WhatsApp Messenger PT', 'res/mipmap-mdpi/ic_launcher.png', 'res/mipmap-xxhdpi/ic_launcher.png'],
    0x7f,
    [
      {
        typeId: 1,
        language: 'en',
        entries: [{ index: 0, dataType: 0x03, data: 0 }],
      },
      {
        typeId: 1,
        language: 'pt',
        country: 'br',
        entries: [{ index: 0, dataType: 0x03, data: 1 }],
      },
      {
        typeId: 2,
        density: 160,
        entries: [{ index: 0, dataType: 0x03, data: 2 }],
      },
      {
        typeId: 2,
        density: 480,
        entries: [{ index: 0, dataType: 0x03, data: 3 }],
      },
    ],
  );

  const apkPath = path.join(tmp, 'sample.apk');
  fs.writeFileSync(
    apkPath,
    buildZip([
      { name: 'AndroidManifest.xml', data: manifest, deflate: true },
      { name: 'resources.arsc', data: arsc, deflate: false },
      { name: 'res/mipmap-mdpi/ic_launcher.png', data: FAKE_PNG_LOW },
      { name: 'res/mipmap-xxhdpi/ic_launcher.png', data: FAKE_PNG_HIGH, deflate: true },
    ]),
  );

  const meta = extractApkMetadataFromFile(apkPath);
  assert.equal(meta.appName, 'WhatsApp Messenger PT');
  assert.ok(meta.icon);
  assert.equal(meta.icon.mimeType, 'image/png');
  assert.equal(meta.icon.entryName, 'res/mipmap-xxhdpi/ic_launcher.png');
  assert.deepEqual(meta.icon.data, FAKE_PNG_HIGH);
});

test('extractApkMetadataFromFile resolve Adaptive Icon XML (<foreground android:drawable="@..."/>), compact entries e launcher fallback', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-cc-apk-adaptive-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  // Label lives on LAUNCHER activity, icon is adaptive-icon XML in compact offset16 resources.arsc
  const manifest = buildAxml({
    name: 'manifest',
    children: [
      {
        name: 'application',
        attrs: [{ name: 'icon', resId: 0x01010002, dataType: 0x01, data: 0x7f020000 }],
        children: [
          {
            name: 'activity',
            attrs: [{ name: 'label', resId: 0x01010001, rawString: 'Nubank Launcher', dataType: 0x03, data: 0 }],
            children: [
              {
                name: 'intent-filter',
                children: [
                  { name: 'action', attrs: [{ name: 'name', resId: 0x01010003, rawString: 'android.intent.action.MAIN', dataType: 0x03, data: 0 }] },
                  { name: 'category', attrs: [{ name: 'name', resId: 0x01010003, rawString: 'android.intent.category.LAUNCHER', dataType: 0x03, data: 0 }] },
                ],
              },
            ],
          },
        ],
      },
    ],
  });

  const adaptiveXml = buildAxml({
    name: 'adaptive-icon',
    children: [
      {
        name: 'foreground',
        attrs: [{ name: 'drawable', resId: 0x01010199, dataType: 0x01, data: 0x7f020001 }],
      },
    ],
  });

  const fakeWebp = Buffer.from('RIFF\x10\x00\x00\x00WEBPfake', 'ascii');
  const arsc = buildResourcesArsc(
    ['res/mipmap-anydpi-v26/ic_launcher.xml', 'res/drawable-xxxhdpi/ic_launcher_fg.webp'],
    0x7f,
    [
      {
        typeId: 2,
        flags: 0x02, // FLAG_OFFSET16
        density: 65534,
        entries: [
          { index: 0, dataType: 0x03, data: 0, compact: true },
          { index: 1, dataType: 0x03, data: 1, compact: true },
        ],
      },
    ],
  );

  const apkPath = path.join(tmp, 'adaptive.apk');
  fs.writeFileSync(
    apkPath,
    buildZip([
      { name: 'AndroidManifest.xml', data: manifest },
      { name: 'resources.arsc', data: arsc },
      { name: 'res/mipmap-anydpi-v26/ic_launcher.xml', data: adaptiveXml },
      { name: 'res/drawable-xxxhdpi/ic_launcher_fg.webp', data: fakeWebp },
    ]),
  );

  const meta = extractApkMetadataFromFile(apkPath);
  assert.equal(meta.appName, 'Nubank Launcher');
  assert.ok(meta.icon);
  assert.equal(meta.icon.mimeType, 'image/webp');
  assert.equal(meta.icon.ext, 'webp');
  assert.deepEqual(meta.icon.data, fakeWebp);
});

test('extractApkMetadataFromFile retorna fallback seguro quando APK está corrompido ou inexistente', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-cc-apk-bad-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const badPath = path.join(tmp, 'corrupt.apk');
  fs.writeFileSync(badPath, 'not-a-zip-archive');

  assert.deepEqual(extractApkMetadataFromFile(badPath), { appName: null, icon: null });
  assert.deepEqual(extractApkMetadataFromFile(path.join(tmp, 'missing.apk')), { appName: null, icon: null });
});
