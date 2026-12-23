import assert from 'node:assert/strict';
import { test } from 'node:test';
import { trimKtx2 } from './ktxTrim.ts';

/** KTX2 factice : niveaux remplis de leur numéro, données globales façon BasisLZ. */
function fake(width: number, levels: number, scheme: number) {
  const sgdSize = scheme === 1 ? 20 + levels * 20 + 8 : 0;
  const base = 80 + levels * 24;
  const sgdAt = Math.ceil((base + 44) / 8) * 8;
  const sizes = Array.from({ length: levels }, (_, i) => 64 >> i || 1);
  const b = new Uint8Array(sgdAt + sgdSize + sizes.reduce((a, n) => a + n, 0));
  const v = new DataView(b.buffer);
  b.set([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]);
  [width, width, 0, 0, 1, levels, scheme, base, 44].forEach((n, i) => v.setUint32(20 + i * 4, n, true));
  v.setBigUint64(64, BigInt(scheme === 1 ? sgdAt : 0), true);
  v.setBigUint64(72, BigInt(sgdSize), true);
  b.fill(0xdf, base, base + 44);
  if (scheme === 1) {
    b.fill(0xaa, sgdAt, sgdAt + 20);
    for (let i = 0; i < levels; i++) b.fill(i + 1, sgdAt + 20 + i * 20, sgdAt + 40 + i * 20);
    b.fill(0xbb, sgdAt + 20 + levels * 20, sgdAt + sgdSize);
  }
  let at = sgdAt + sgdSize;
  sizes.forEach((n, i) => {
    v.setBigUint64(80 + i * 24, BigInt(at), true);
    v.setBigUint64(88 + i * 24, BigInt(n), true);
    b.fill(i + 1, at, at + n);
    at += n;
  });
  return b.buffer;
}

for (const scheme of [0, 1, 2])
  test(`schéma ${scheme} : les niveaux trop grands sont retirés, le reste est intact`, () => {
    const out = trimKtx2(fake(8192, 5, scheme), 4096);
    const v = new DataView(out);
    const b = new Uint8Array(out);
    assert.deepEqual([20, 24, 40, 44].map((o) => v.getUint32(o, true)), [4096, 4096, 4, scheme]);
    for (let i = 0; i < 4; i++) {
      const at = Number(v.getBigUint64(80 + i * 24, true));
      const n = Number(v.getBigUint64(88 + i * 24, true));
      assert.equal(n, 64 >> (i + 1));
      assert.ok(b.subarray(at, at + n).every((x) => x === i + 2));
    }
    assert.ok(b.subarray(v.getUint32(48, true), v.getUint32(48, true) + 44).every((x) => x === 0xdf));
    if (scheme === 1) {
      const at = Number(v.getBigUint64(64, true));
      assert.equal(Number(v.getBigUint64(72, true)), 20 + 4 * 20 + 8);
      assert.equal(b[at], 0xaa);
      assert.equal(b[at + 20], 2);
      assert.equal(b[at + 20 + 80], 0xbb);
    }
  });

test('fichier déjà assez petit ou inconnu : inchangé', () => {
  const small = fake(4096, 5, 1);
  assert.equal(trimKtx2(small, 4096), small);
  const other = new ArrayBuffer(200);
  assert.equal(trimKtx2(other, 64), other);
});
