// gzip, gunzip and SHA-256 using web-standard APIs available in both Node (>= 18) and browsers:
// CompressionStream / DecompressionStream and crypto.subtle. All data files except
// manifest.json are served gzipped (TECH_DESIGN §4) and unpacked with these.
//
// The build may use node:zlib instead (e.g. gzipSync at level 9 for smaller files); the output
// is standard gzip either way and gunzip() reads both.

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
  }
  if (chunks.length === 1 && chunks[0]) return chunks[0];
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function streamOf(data: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(data);
      controller.close();
    },
  });
}

function transform(
  data: Uint8Array,
  t: CompressionStream | DecompressionStream,
): Promise<Uint8Array> {
  return readAll(
    streamOf(data).pipeThrough(t as unknown as TransformStream<Uint8Array, Uint8Array>),
  );
}

/** gzip-compress bytes. */
export function gzip(data: Uint8Array): Promise<Uint8Array> {
  return transform(data, new CompressionStream('gzip'));
}

/** Decompress gzip bytes. Rejects on corrupt input. */
export function gunzip(data: Uint8Array): Promise<Uint8Array> {
  return transform(data, new DecompressionStream('gzip'));
}

/** Decompress a gzip byte stream, e.g. `(await fetch(url)).body`. */
export function gunzipStream(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  return readAll(
    stream.pipeThrough(
      new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>,
    ),
  );
}

/** SHA-256 of the bytes as lowercase hex. */
export async function sha256Hex(data: Uint8Array): Promise<string> {
  const copy = new Uint8Array(data); // digest() wants an ArrayBuffer-backed view
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', copy));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

export function utf8Encode(text: string): Uint8Array {
  return encoder.encode(text);
}

export function utf8Decode(bytes: Uint8Array): string {
  return decoder.decode(bytes);
}
