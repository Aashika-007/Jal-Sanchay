/**
 * Minimal standards-compliant uncompressed GeoTIFF writer (EPSG:4326)
 * producing IEEE-754 Float32 single-band (NDVI/NDWI/NSMI) or 3-band (TRUE_COLOR)
 * rasters directly from masked composite arrays so exported GeoTIFFs are
 * pixel-identical to composite imagery and statistics.
 */

const TAG_IMAGE_WIDTH = 256;
const TAG_IMAGE_LENGTH = 257;
const TAG_BITS_PER_SAMPLE = 258;
const TAG_COMPRESSION = 259;
const TAG_PHOTOMETRIC = 262;
const TAG_STRIP_OFFSETS = 273;
const TAG_SAMPLES_PER_PIXEL = 277;
const TAG_ROWS_PER_STRIP = 278;
const TAG_STRIP_BYTE_COUNTS = 279;
const TAG_PLANAR_CONFIG = 284;
const TAG_SAMPLE_FORMAT = 339;
const TAG_MODEL_PIXEL_SCALE = 33550;
const TAG_MODEL_TIEPOINT = 33922;
const TAG_GEO_KEY_DIRECTORY = 34735;
const TAG_GDAL_NODATA = 42113;

const TYPE_SHORT = 3;
const TYPE_LONG = 4;
const TYPE_ASCII = 2;
const TYPE_DOUBLE = 12;

interface IfdEntry {
  tag: number;
  type: number;
  count: number;
  valueOrData: number | Buffer;
}

export function encodeFloat32GeoTiff(options: {
  width: number;
  height: number;
  bands: number; // 1 (index) or 3 (RGB B04/B03/B02)
  data: Float32Array; // band-interleaved pixel order: [px0_b0, px0_b1?, px0_b2?, px1_b0...]
  bbox: [number, number, number, number]; // [minLng, minLat, maxLng, maxLat]
  nodataValue?: number;
}): Buffer {
  const { width, height, bands, data, bbox } = options;
  const [minLng, minLat, maxLng, maxLat] = bbox;
  const scaleX = (maxLng - minLng) / Math.max(1, width);
  const scaleY = (maxLat - minLat) / Math.max(1, height);
  const nodataStr = `${options.nodataValue ?? -9999}\0`;

  const pixelBytes = Buffer.allocUnsafe(data.length * 4);
  for (let i = 0; i < data.length; i++) {
    pixelBytes.writeFloatLE(data[i], i * 4);
  }

  // Build external data buffers for multi-value IFD tags
  const bitsPerSampleBuf = Buffer.allocUnsafe(bands * 2);
  const sampleFormatBuf = Buffer.allocUnsafe(bands * 2);
  for (let b = 0; b < bands; b++) {
    bitsPerSampleBuf.writeUInt16LE(32, b * 2);
    sampleFormatBuf.writeUInt16LE(3, b * 2); // 3 = IEEE floating point
  }

  const pixelScaleBuf = Buffer.allocUnsafe(24);
  pixelScaleBuf.writeDoubleLE(scaleX, 0);
  pixelScaleBuf.writeDoubleLE(scaleY, 8);
  pixelScaleBuf.writeDoubleLE(0, 16);

  const tiepointBuf = Buffer.allocUnsafe(48);
  tiepointBuf.writeDoubleLE(0, 0); // i
  tiepointBuf.writeDoubleLE(0, 8); // j
  tiepointBuf.writeDoubleLE(0, 16); // k
  tiepointBuf.writeDoubleLE(minLng, 24); // X (top-left lng)
  tiepointBuf.writeDoubleLE(maxLat, 32); // Y (top-left lat)
  tiepointBuf.writeDoubleLE(0, 40); // Z

  // GeoKeyDirectory: WGS84 / EPSG:4326 Geographic
  const geoKeys = [
    1, 1, 0, 3, // header: version 1, revision 1.0, 3 keys
    1024, 0, 1, 2, // GTModelTypeGeoKey = ModelTypeGeographic (2)
    1025, 0, 1, 1, // GTRasterTypeGeoKey = RasterPixelIsArea (1)
    2048, 0, 1, 4326, // GeographicTypeGeoKey = GCS_WGS_84 (4326)
  ];
  const geoKeyBuf = Buffer.allocUnsafe(geoKeys.length * 2);
  for (let i = 0; i < geoKeys.length; i++) {
    geoKeyBuf.writeUInt16LE(geoKeys[i], i * 2);
  }

  const nodataBuf = Buffer.from(nodataStr, 'ascii');

  const entries: IfdEntry[] = [
    { tag: TAG_IMAGE_WIDTH, type: TYPE_LONG, count: 1, valueOrData: width },
    { tag: TAG_IMAGE_LENGTH, type: TYPE_LONG, count: 1, valueOrData: height },
    {
      tag: TAG_BITS_PER_SAMPLE,
      type: TYPE_SHORT,
      count: bands,
      valueOrData: bands === 1 ? 32 : bitsPerSampleBuf,
    },
    { tag: TAG_COMPRESSION, type: TYPE_SHORT, count: 1, valueOrData: 1 }, // uncompressed
    { tag: TAG_PHOTOMETRIC, type: TYPE_SHORT, count: 1, valueOrData: bands === 3 ? 2 : 1 },
    { tag: TAG_STRIP_OFFSETS, type: TYPE_LONG, count: 1, valueOrData: 0 }, // patched below
    { tag: TAG_SAMPLES_PER_PIXEL, type: TYPE_SHORT, count: 1, valueOrData: bands },
    { tag: TAG_ROWS_PER_STRIP, type: TYPE_LONG, count: 1, valueOrData: height },
    { tag: TAG_STRIP_BYTE_COUNTS, type: TYPE_LONG, count: 1, valueOrData: pixelBytes.length },
    { tag: TAG_PLANAR_CONFIG, type: TYPE_SHORT, count: 1, valueOrData: 1 }, // chunky pixel interleaved
    {
      tag: TAG_SAMPLE_FORMAT,
      type: TYPE_SHORT,
      count: bands,
      valueOrData: bands === 1 ? 3 : sampleFormatBuf,
    },
    { tag: TAG_MODEL_PIXEL_SCALE, type: TYPE_DOUBLE, count: 3, valueOrData: pixelScaleBuf },
    { tag: TAG_MODEL_TIEPOINT, type: TYPE_DOUBLE, count: 6, valueOrData: tiepointBuf },
    {
      tag: TAG_GEO_KEY_DIRECTORY,
      type: TYPE_SHORT,
      count: geoKeys.length,
      valueOrData: geoKeyBuf,
    },
    {
      tag: TAG_GDAL_NODATA,
      type: TYPE_ASCII,
      count: nodataBuf.length,
      valueOrData: nodataBuf.length <= 4 ? nodataBuf.readUInt32LE(0) : nodataBuf,
    },
  ];

  // TIFF requires IFD entries sorted in ascending tag order
  entries.sort((a, b) => a.tag - b.tag);

  const ifdOffset = 8;
  const ifdSize = 2 + entries.length * 12 + 4;
  let extOffset = ifdOffset + ifdSize;

  const extraChunks: Buffer[] = [];
  const resolvedEntries = entries.map((e) => {
    if (typeof e.valueOrData === 'number') {
      return { ...e, offsetOrVal: e.valueOrData };
    }
    const buf = e.valueOrData;
    if (buf.length <= 4) {
      const padded = Buffer.alloc(4);
      buf.copy(padded);
      return { ...e, offsetOrVal: padded.readUInt32LE(0) };
    }
    const offset = extOffset;
    extraChunks.push(buf);
    extOffset += buf.length;
    return { ...e, offsetOrVal: offset };
  });

  // Align pixel strip on 4-byte boundary
  const padLen = (4 - (extOffset % 4)) % 4;
  if (padLen > 0) {
    extraChunks.push(Buffer.alloc(padLen));
    extOffset += padLen;
  }

  const stripOffset = extOffset;
  const totalSize = stripOffset + pixelBytes.length;
  const out = Buffer.allocUnsafe(totalSize);

  // Header: Little-endian TIFF
  out.write('II', 0, 2, 'ascii');
  out.writeUInt16LE(42, 2);
  out.writeUInt32LE(ifdOffset, 4);

  // IFD count
  out.writeUInt16LE(resolvedEntries.length, ifdOffset);
  let cursor = ifdOffset + 2;
  for (const e of resolvedEntries) {
    out.writeUInt16LE(e.tag, cursor);
    out.writeUInt16LE(e.type, cursor + 2);
    out.writeUInt32LE(e.count, cursor + 4);
    const val = e.tag === TAG_STRIP_OFFSETS ? stripOffset : e.offsetOrVal;
    if (e.type === TYPE_SHORT && e.count === 1) {
      out.writeUInt16LE(val, cursor + 8);
      out.writeUInt16LE(0, cursor + 10);
    } else {
      out.writeUInt32LE(val >>> 0, cursor + 8);
    }
    cursor += 12;
  }
  out.writeUInt32LE(0, cursor); // next IFD = 0

  let extCursor = ifdOffset + ifdSize;
  for (const chunk of extraChunks) {
    chunk.copy(out, extCursor);
    extCursor += chunk.length;
  }

  pixelBytes.copy(out, stripOffset);
  return out;
}
