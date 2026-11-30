// src/modules/browser/extension-key.ts
// 浏览器扩展本机签名密钥：生成/读取 RSA-2048 密钥，推导固定扩展 ID，
// 并把公钥写入播种后的 manifest.key，保证解压加载与 CRX 策略安装使用同一个 ID。
//
// 私钥只保存在 ~/.moss/browser/signing/extension-key.json（0600），不随包分发。

import { createHash, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserDirs } from './paths';

export interface ExtensionKeyMaterial {
  privateKeyPem: string;
  publicKeyDer: Buffer;
  publicKeyDerBase64: string;
  extensionId: string;
}

interface StoredKey {
  version: 1;
  privateKeyPem: string;
  publicKeyDerBase64: string;
}

/** 由公钥 DER（SPKI）推导 Chrome 扩展 ID：SHA-256 前 16 字节，每个 nibble 映射 a-p */
export function extensionIdFromPublicKey(der: Buffer): string {
  const digest = createHash('sha256').update(der).digest();
  let id = '';
  for (let index = 0; index < 16; index += 1) {
    const byte = digest[index] ?? 0;
    id += String.fromCharCode('a'.charCodeAt(0) + (byte >> 4));
    id += String.fromCharCode('a'.charCodeAt(0) + (byte & 0x0f));
  }
  return id;
}

function signingFile(dirs: BrowserDirs): string {
  return join(dirs.root, 'signing', 'extension-key.json');
}

/** 读取或生成扩展签名密钥（进程内不缓存，文件存在即复用） */
export function ensureExtensionKey(dirs: BrowserDirs): ExtensionKeyMaterial {
  const file = signingFile(dirs);
  if (existsSync(file)) {
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<StoredKey>;
      if (typeof raw.privateKeyPem === 'string' && raw.privateKeyPem.includes('PRIVATE KEY')) {
        const publicKeyDer = Buffer.from(String(raw.publicKeyDerBase64 ?? ''), 'base64');
        if (publicKeyDer.length > 0) {
          return {
            privateKeyPem: raw.privateKeyPem,
            publicKeyDer,
            publicKeyDerBase64: publicKeyDer.toString('base64'),
            extensionId: extensionIdFromPublicKey(publicKeyDer),
          };
        }
      }
    } catch {
      // 文件损坏：重新生成
    }
  }

  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const publicKeyDer = Buffer.isBuffer(publicKey) ? publicKey : Buffer.from(publicKey);
  const material: ExtensionKeyMaterial = {
    privateKeyPem: String(privateKey),
    publicKeyDer,
    publicKeyDerBase64: publicKeyDer.toString('base64'),
    extensionId: extensionIdFromPublicKey(publicKeyDer),
  };
  mkdirSync(join(dirs.root, 'signing'), { recursive: true });
  const stored: StoredKey = {
    version: 1,
    privateKeyPem: material.privateKeyPem,
    publicKeyDerBase64: material.publicKeyDerBase64,
  };
  writeFileSync(file, JSON.stringify(stored, null, 2), { encoding: 'utf8', mode: 0o600 });
  return material;
}

/**
 * 把公钥写入 manifest.key（幂等）。
 * 返回是否发生写入；manifest 缺失/损坏返回 false。
 */
export function injectExtensionKey(manifestPath: string, publicKeyBase64: string): boolean {
  if (!existsSync(manifestPath)) return false;
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    if (manifest.key === publicKeyBase64) return false;
    manifest.key = publicKeyBase64;
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}
