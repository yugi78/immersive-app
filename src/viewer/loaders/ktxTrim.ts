/**
 * TEXTURES KTX2 SUR MOBILE : les niveaux plus grands que `side` pixels sont retirés du fichier
 * AVANT le décodage. Sinon une texture 8192 × 8192 est décodée en entier (≈ 90 Mo, en plusieurs
 * exemplaires) pour n'en garder que le quart : Safari dépasse sa limite dès le chargement.
 * Le fichier rendu est un KTX2 complet, plus petit. Format inconnu : fichier inchangé.
 */
const HEADER = 80;
const LEVEL = 24;
/** Schéma BasisLZ (ETC1S) : une description de 20 octets par image, après 20 octets d'en-tête. */
const BASIS_LZ = 1;
const SGD_HEAD = 20;
const IMAGE_DESC = 20;
const MAGIC = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];

export function trimKtx2(buffer: ArrayBuffer, side: number): ArrayBuffer {
  if (buffer.byteLength < HEADER) return buffer;
  const src = new Uint8Array(buffer);
  if (MAGIC.some((b, i) => src[i] !== b)) return buffer;
  const v = new DataView(buffer);
  const u32 = (o: number) => v.getUint32(o, true);
  const u64 = (o: number) => Number(v.getBigUint64(o, true));
  const [width, height, depth, layers, faces, levels, scheme] = [20, 24, 28, 32, 36, 40, 44].map(u32);
  let skip = 0;
  while (skip < levels - 1 && Math.max(width, height) >> skip > side) skip++;
  if (!skip || depth) return buffer;

  const dfd = { at: u32(48), size: u32(52) };
  const kvd = { at: u32(56), size: u32(60) };
  const sgd = { at: u64(64), size: u64(72) };
  const descs = scheme === BASIS_LZ ? skip * Math.max(1, layers) * faces * IMAGE_DESC : 0;
  if (scheme === BASIS_LZ && sgd.size < SGD_HEAD + descs) return buffer;
  const kept = Array.from({ length: levels - skip }, (_, i) => {
    const o = HEADER + (i + skip) * LEVEL;
    return { at: u64(o), size: u64(o + 8), raw: u64(o + 16) };
  });

  const align = (n: number, a: number) => Math.ceil(n / a) * a;
  const dfdAt = HEADER + kept.length * LEVEL;
  const kvdAt = align(dfdAt + dfd.size, 4);
  const sgdAt = align(kvdAt + kvd.size, 8);
  const sgdSize = sgd.size ? sgd.size - descs : 0;
  // Du plus petit niveau au plus grand, comme dans le fichier d'origine.
  let end = sgdAt + sgdSize;
  const places = kept.map(() => 0);
  for (let i = kept.length - 1; i >= 0; i--) {
    places[i] = align(end, 16);
    end = places[i] + kept[i].size;
  }

  const out = new Uint8Array(end);
  const w = new DataView(out.buffer);
  const copy = (from: number, size: number, to: number) => out.set(src.subarray(from, from + size), to);
  copy(0, HEADER, 0);
  w.setUint32(20, Math.max(1, width >> skip), true);
  if (height) w.setUint32(24, Math.max(1, height >> skip), true);
  w.setUint32(40, kept.length, true);
  w.setUint32(48, dfdAt, true);
  w.setUint32(56, kvd.size ? kvdAt : 0, true);
  w.setBigUint64(64, BigInt(sgd.size ? sgdAt : 0), true);
  w.setBigUint64(72, BigInt(sgdSize), true);
  copy(dfd.at, dfd.size, dfdAt);
  copy(kvd.at, kvd.size, kvdAt);
  if (sgd.size) {
    const head = descs ? SGD_HEAD : 0;
    copy(sgd.at, head, sgdAt);
    copy(sgd.at + head + descs, sgd.size - head - descs, sgdAt + head);
  }
  kept.forEach((l, i) => {
    const o = HEADER + i * LEVEL;
    w.setBigUint64(o, BigInt(places[i]), true);
    w.setBigUint64(o + 8, BigInt(l.size), true);
    w.setBigUint64(o + 16, BigInt(l.raw), true);
    copy(l.at, l.size, places[i]);
  });
  return out.buffer;
}
