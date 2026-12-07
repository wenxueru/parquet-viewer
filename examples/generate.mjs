import { writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { parquetWriteBuffer } from 'hyparquet-writer';

const indexes = Array.from({ length: 125 }, (_, index) => index);
const datasets = ['checkout', 'catalog', 'fulfillment', '用户画像'];
const regions = ['eu-west-1', 'us-east-1', 'ap-southeast-1'];
const columnData = [
  { name: 'record_id', data: indexes.map(index => 9007199254740993n + BigInt(index)) },
  { name: 'dataset', data: indexes.map(index => datasets[index % datasets.length]) },
  { name: 'status', codec: 'UNCOMPRESSED', data: indexes.map(index => index % 13 === 0 ? null : 'complete') },
  { name: 'collected_at', codec: 'GZIP', data: indexes.map(index => new Date(Date.UTC(2026, 0, 8, 12, 0, index * 15))) },
  { name: 'valid', data: indexes.map(index => index % 13 !== 0) },
  { name: 'metadata', data: indexes.map(index => ({
    region: regions[index % regions.length],
    tags: index % 2 === 0 ? ['scheduled', '🧪'] : [],
  })) },
  { name: 'payload', data: indexes.map(index => Uint8Array.of(0, index, 255)) },
];
const schema = [
  { name: 'root', num_children: columnData.length },
  { name: 'record_id', type: 'INT64', repetition_type: 'REQUIRED' },
  { name: 'dataset', type: 'BYTE_ARRAY', converted_type: 'UTF8', repetition_type: 'REQUIRED' },
  { name: 'status', type: 'BYTE_ARRAY', converted_type: 'UTF8', repetition_type: 'OPTIONAL' },
  { name: 'collected_at', type: 'INT64', converted_type: 'TIMESTAMP_MILLIS', repetition_type: 'REQUIRED' },
  { name: 'valid', type: 'BOOLEAN', repetition_type: 'REQUIRED' },
  { name: 'metadata', num_children: 2, repetition_type: 'REQUIRED' },
  { name: 'region', type: 'BYTE_ARRAY', converted_type: 'UTF8', repetition_type: 'REQUIRED' },
  { name: 'tags', converted_type: 'LIST', num_children: 1, repetition_type: 'REQUIRED' },
  { name: 'list', num_children: 1, repetition_type: 'REPEATED' },
  { name: 'element', type: 'BYTE_ARRAY', converted_type: 'UTF8', repetition_type: 'REQUIRED' },
  { name: 'payload', type: 'BYTE_ARRAY', repetition_type: 'REQUIRED' },
];

const file = parquetWriteBuffer({
  columnData,
  schema,
  rowGroupSize: 40,
  compressors: { GZIP: bytes => gzipSync(bytes) },
});
writeFileSync(new URL('./sample.parquet', import.meta.url), Buffer.from(file));
