// src/modules/browser/crx.ts
// 最小 CRX3 打包器：把扩展目录打成 zip，并按 Chrome CRX3 协议签名。
// 仅用于本机自托管更新源（本地桥接服务），不依赖 Chrome 的 pack_extension。

import { createHash, sign } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import JSZip from 'jszip';

import type { ExtensionKeyMaterial } from './extension-key';

/** protobuf varint 编码 */
function varint(value: number): Buffer {
  const bytes: number[] = [];
  let n = value >>> 0;
  while (n > 0x7f) {
    bytes.push((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  bytes.push(n & 0x7f);
  return Buffer.from(bytes);
}

function u32le(value: number): Buffer {
  const out = Buffer.alloc(4);
  out.writeUInt32LE(value >>> 0, 0);
  return out;
}

/** 长度分隔字段 */
function pbBytes(field: number, value: Buffer): Buffer {
  return Buffer.concat([varint((field << 3) | 2), varint(value.length), value]);
}

/** 递归收集扩展文件（跳过播种标记与隐藏文件） */
function collectFiles(root: string, prefix = ''): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
    if (!prefix && entry.name === '.moss-seed.json') continue;
    if (entry.name.startsWith('.')) continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...collectFiles(root, rel));
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out.sort();
}

interface CrxBuildResult {
  crx: Uint8Array;
  extensionId: string;
  version: string;
}

/** 打包并签名扩展目录为 CRX3 */
export async function packCrx(
  extensionDir: string,
  key: ExtensionKeyMaterial,
): Promise<CrxBuildResult> {
  const manifestPath = join(extensionDir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { version?: string };
  const version = typeof manifest.version === 'string' ? manifest.version : '0.0.0';

  const zip = new JSZip();
  for (const rel of collectFiles(extensionDir)) {
    const full = join(extensionDir, rel);
    if (!statSync(full).isFile()) continue;
    zip.file(rel, readFileSync(full));
  }
  const zipBuffer = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 9 },
  });

  // SignedData { bytes crx_id = 1; }
  const crxId = createHash('sha256').update(key.publicKeyDer).digest().subarray(0, 16);
  const signedHeaderData = pbBytes(1, crxId);

  // 签名载荷：magic + signed_header_size(uint32 LE) + signed_header_data + zip
  const magic = Buffer.from('CRX3 SignedData\x00', 'binary');
  const payload = Buffer.concat([
    magic,
    u32le(signedHeaderData.length),
    signedHeaderData,
    zipBuffer,
  ]);
  const signature = sign('sha256', payload, key.privateKeyPem);

  // AsymmetricKeyProof { bytes public_key = 1; bytes signature = 2; }
  const proof = Buffer.concat([pbBytes(1, key.publicKeyDer), pbBytes(2, signature)]);
  // CrxFileHeader { repeated sha256_with_rsa = 2; bytes signed_header_data = 3; }
  const header = Buffer.concat([pbBytes(2, proof), pbBytes(3, signedHeaderData)]);

  const crx = Buffer.concat([
    Buffer.from('Cr24', 'ascii'),
    u32le(3),
    u32le(header.length),
    header,
    zipBuffer,
  ]);

  return {
    crx: new Uint8Array(crx),
    extensionId: key.extensionId,
    version,
  };
}

/** 生成 Chrome 更新清单 XML */
export function buildUpdateManifest(input: {
  extensionId: string;
  version: string;
  crxUrl: string;
}): string {
  return [
    "<?xml version='1.0' encoding='UTF-8'?>",
    "<gupdate xmlns='http://www.google.com/update2/response' protocol='2.0'>",
    `  <app appid='${input.extensionId}'>`,
    `    <updatecheck codebase='${input.crxUrl}' version='${input.version}' />`,
    '  </app>',
    '</gupdate>',
    '',
  ].join('\n');
}
