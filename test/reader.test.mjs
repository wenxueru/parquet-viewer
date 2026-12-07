import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { parquetMetadata, readOffsetIndex } from 'hyparquet';
import { ByteWriter, ParquetWriter, parquetWriteBuffer } from 'hyparquet-writer';

const workerFile = new URL('../dist/parquet-worker.cjs', import.meta.url);
const sample = fileURLToPath(new URL('../examples/sample.parquet', import.meta.url));
const options = { timeout: 5000 };

async function open(t, path) {
  const worker = new Worker(workerFile, { workerData: { path } });
  t.after(() => worker.terminate());
  const [initial] = await once(worker, 'message');
  return {
    initial,
    async request(message) {
      const reply = once(worker, 'message');
      worker.postMessage(message);
      return (await reply)[0];
    },
  };
}

async function fixtureDir(t) {
  const directory = await mkdtemp(join(tmpdir(), 'parquet-viewer-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('opens a Parquet footer and reads a reordered projection across row groups', options, async t => {
  const { initial, request } = await open(t, sample);
  assert.equal(initial.type, 'metadata', initial.message);
  assert.equal(initial.file.name, 'sample.parquet');
  assert.equal(initial.file.rows, 125);
  assert.equal(initial.file.rowGroups, 4);
  assert.ok(initial.file.bytes > 0);
  assert.deepEqual(new Set(initial.file.codecs), new Set(['SNAPPY', 'GZIP', 'UNCOMPRESSED']));
  assert.deepEqual(initial.file.columns.map(column => column.name), [
    'record_id', 'dataset', 'status', 'collected_at', 'valid', 'metadata', 'payload',
  ]);
  assert.equal(initial.file.columns[0].nullable, false);
  assert.equal(initial.file.columns[2].nullable, true);
  assert.deepEqual(initial.file.columns[5].children.map(child => child.name), ['region', 'tags']);
  const page = await request({ type: 'page', requestId: 1, start: 39, limit: 2, columns: [3, 1, 0, 2] });
  assert.equal(page.type, 'page', page.message);
  assert.equal(page.requestId, 1);
  assert.equal(page.start, 39);
  assert.deepEqual(page.columns, [3, 1, 0, 2]);
  assert.deepEqual(page.rows.map(row => row.slice(0, 3).map(cell => cell.text)), [
    ['2026-01-08T12:09:45.000', '用户画像', '9007199254741032'],
    ['2026-01-08T12:10:00.000', 'checkout', '9007199254741033'],
  ]);
  assert.equal(page.rows[0][3].kind, 'null');
  assert.equal(page.rows[1][3].text, 'complete');
});

test('loads full row details with nested values and binary bytes', options, async t => {
  const { initial, request } = await open(t, sample);
  assert.equal(initial.type, 'metadata', initial.message);
  const row = await request({ type: 'row', requestId: 2, index: 40 });
  assert.equal(row.type, 'row', row.message);
  assert.equal(row.requestId, 2);
  assert.equal(row.index, 40);
  assert.equal(row.fields.length, initial.file.columns.length);
  const values = row.fields.map(field => field.value);
  assert.equal(values[0].text, '9007199254741033');
  assert.equal(values[4].kind, 'boolean');
  assert.equal(values[5].kind, 'nested');
  assert.deepEqual(JSON.parse(values[5].text), { region: 'us-east-1', tags: ['scheduled', '🧪'] });
  assert.equal(values[6].kind, 'binary');
  assert.match(values[6].text, /0028ff/i);
});

test('preserves distinct fields when their dotted paths match', options, async t => {
  const file = join(await fixtureDir(t), 'dotted-fields.parquet');
  const string = { type: 'BYTE_ARRAY', converted_type: 'UTF8', repetition_type: 'REQUIRED' };
  const records = ['first', 'second', 'third'].map((value, index) => ({
    'address.city': 'literal ' + value + 'x'.repeat(64),
    'address%2Ecity': 'percent ' + value,
    address: { city: new Date(Date.UTC(2026, 0, 1 + index)) },
  }));
  const expected = index => ({
    ...records[index], address: { city: records[index].address.city.toISOString().slice(0, -1) },
  });
  const bytes = parquetWriteBuffer({
    columnData: [
      { name: 'source', data: ['first row', 'second row', 'third row'] },
      { name: 'profile', data: records, encoding: 'PLAIN', offsetIndex: 'always' },
    ],
    schema: [
      { name: 'root', num_children: 2 },
      { name: 'source', ...string },
      { name: 'profile', repetition_type: 'REQUIRED', num_children: 3 },
      { name: 'address.city', ...string },
      { name: 'address%2Ecity', ...string },
      { name: 'address', repetition_type: 'REQUIRED', num_children: 1 },
      { name: 'city', type: 'INT64', converted_type: 'TIMESTAMP_MILLIS', repetition_type: 'REQUIRED' },
    ],
    pageSize: 64,
  });
  const [ , literal, , nested ] = parquetMetadata(bytes).row_groups[0].columns;
  const pageCount = chunk => readOffsetIndex({
    view: new DataView(bytes, Number(chunk.offset_index_offset), chunk.offset_index_length), offset: 0,
  }).page_locations.length;
  assert.ok(pageCount(literal) > pageCount(nested));
  await writeFile(file, Buffer.from(bytes));
  const { initial, request } = await open(t, file);
  assert.equal(initial.type, 'metadata', initial.message);
  assert.deepEqual(initial.file.columns[1].children.map(field => field.name), [
    'address.city', 'address%2Ecity', 'address',
  ]);
  const detail = await request({ type: 'row', requestId: 1, index: 0 });
  assert.equal(detail.type, 'row', detail.message);
  assert.deepEqual(JSON.parse(detail.fields[1].value.text), expected(0));

  const hovered = await request({ type: 'cell', requestId: 2, index: 1, column: 1 });
  assert.equal(hovered.type, 'cell', hovered.message);
  assert.deepEqual(JSON.parse(hovered.value.text), expected(1));

  const page = await request({ type: 'page', requestId: 3, start: 1, limit: 1, columns: [1, 0] });
  assert.equal(page.type, 'page', page.message);
  assert.deepEqual(page.rows[0], [{ kind: 'nested', text: '{…}' }, { kind: 'text', text: 'second row' }]);
});

test('shows empty-file schema and rejects an unreadable footer', options, async t => {
  const directory = await fixtureDir(t);
  const empty = join(directory, 'empty.parquet');
  const invalid = join(directory, 'invalid.parquet');
  await Promise.all([
    writeFile(empty, Buffer.from(parquetWriteBuffer({
      columnData: [{ name: 'count', type: 'INT32', data: [] }],
    }))),
    writeFile(invalid, 'This is not a Parquet file.'),
  ]);
  const [good, bad] = await Promise.all([open(t, empty), open(t, invalid)]);
  assert.equal(good.initial.type, 'metadata', good.initial.message);
  assert.equal(good.initial.file.rows, 0);
  assert.deepEqual(good.initial.file.columns.map(column => column.name), ['count']);
  assert.equal(bad.initial.type, 'error');
  assert.equal(bad.initial.requestId, undefined);
  assert.ok(bad.initial.message);
});

test('preserves annotated values across old and new Parquet schemas', options, async t => {
  const file = join(await fixtureDir(t), 'logical-types.parquet');
  const json = ' { "id": 9007199254740993 }\n';
  const bson = Buffer.from([5, 0, 0, 0, 0]);
  const interval = Buffer.from([2, 0, 0, 0, 3, 0, 0, 0, 4, 0, 0, 0]);
  const required = { repetition_type: 'REQUIRED' };
  const legacyJson = { name: 'legacy_json', type: 'BYTE_ARRAY', ...required };
  const schema = [
    { name: 'root', num_children: 7 },
    legacyJson,
    { name: 'modern_json', type: 'BYTE_ARRAY', logical_type: { type: 'JSON' }, ...required },
    { name: 'choice', type: 'BYTE_ARRAY', converted_type: 'ENUM', ...required },
    { name: 'day', type: 'INT32', logical_type: { type: 'DATE' }, ...required },
    { name: 'amount', type: 'INT32', logical_type: { type: 'DECIMAL', precision: 4, scale: 2 }, ...required },
    { name: 'document', type: 'BYTE_ARRAY', converted_type: 'BSON', ...required },
    { name: 'duration', type: 'FIXED_LEN_BYTE_ARRAY', type_length: 12, converted_type: 'INTERVAL', ...required },
  ];
  const writer = new ByteWriter();
  const parquet = new ParquetWriter({ writer, schema });
  parquet.write({ columnData: [
    { name: 'legacy_json', data: [Buffer.from(json)] },
    { name: 'modern_json', data: [Buffer.from(json)] },
    { name: 'choice', data: [Buffer.from('待处理')] },
    { name: 'day', data: [1] },
    { name: 'amount', data: [125] },
    { name: 'document', data: [bson] },
    { name: 'duration', data: [interval] },
  ] });
  // Attach the legacy annotation after writing the column so the test controls the exact stored JSON.
  legacyJson.converted_type = 'JSON';
  parquet.finish();
  await writeFile(file, Buffer.from(writer.getBuffer()));

  const { initial, request } = await open(t, file);
  assert.equal(initial.type, 'metadata', initial.message);
  assert.deepEqual(initial.file.columns.map(column => column.type), [
    'JSON', 'JSON', 'ENUM', 'DATE', 'DECIMAL(4, 2)', 'BSON', 'INTERVAL',
  ]);
  const table = await request({ type: 'page', requestId: 1, start: 0, limit: 1, columns: [0, 1, 2, 3, 4] });
  assert.equal(table.type, 'page', table.message);
  assert.deepEqual(table.rows[0].map(cell => [cell.kind, cell.text]), [
    ['text', json], ['text', json], ['text', '待处理'], ['date', '1970-01-02'], ['number', '1.25'],
  ]);
  const row = await request({ type: 'row', requestId: 2, index: 0 });
  assert.equal(row.type, 'row', row.message);
  assert.deepEqual(row.fields.map(field => field.value), [
    ...table.rows[0],
    { kind: 'binary', text: '0x' + bson.toString('hex') },
    { kind: 'binary', text: '0x' + interval.toString('hex') },
  ]);
});

test('pages long text and groups embedded images by field without relying on column names', options, async t => {
  const directory = await fixtureDir(t);
  const file = join(directory, 'dataset.parquet');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mMImnoEAALoAayiSE4KAAAAAElFTkSuQmCC', 'base64');
  const jpeg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAP/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABQb/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCwB9PP/9k=', 'base64');
  const external = join(directory, 'linked.png');
  const firstSegment = 'Diagnostic line\n\n'.repeat(1800).padEnd(32_767, 'x');
  const diagnostic = firstSegment + '😀\nA final line with 中文.';
  const notes = 'Independent notes.\n多语言记录。\n'.repeat(1500) + 'Last note.';
  const columnData = [
    { name: 'device', data: ['sensor-001', 'sensor-002'] },
    { name: 'asset_captures', data: [[
      { data: png, link: 'first.png' },
      { data: jpeg, link: 'second.jpg' },
      { data: null, link: external },
      { data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), link: 'vector.svg' },
    ], null] },
    { name: 'diagnostic_text', data: [diagnostic, 'A second diagnostic.'] },
    { name: 'binary_result', data: [jpeg, Buffer.from([1, 2, 3])] },
    { name: 'run_total', data: [9007199254740993n, 10n] },
    { name: 'provenance', data: [{ batch: 'validation' }, null] },
    { name: 'notes', data: [notes, external] },
    { name: 'nested_note', data: [{ v: 'x'.repeat(32_757) + '😀', status: 'complete' }, null] },
  ];
  const utf8 = { type: 'BYTE_ARRAY', converted_type: 'UTF8', repetition_type: 'REQUIRED' };
  const binary = { type: 'BYTE_ARRAY', repetition_type: 'REQUIRED' };
  const schema = [
    { name: 'root', num_children: columnData.length },
    { name: 'device', ...utf8 },
    { name: 'asset_captures', converted_type: 'LIST', num_children: 1, repetition_type: 'OPTIONAL' },
    { name: 'list', num_children: 1, repetition_type: 'REPEATED' },
    { name: 'element', num_children: 2, repetition_type: 'REQUIRED' },
    { name: 'data', ...binary, repetition_type: 'OPTIONAL' },
    { name: 'link', ...utf8, repetition_type: 'OPTIONAL' },
    { name: 'diagnostic_text', ...utf8 },
    { name: 'binary_result', ...binary },
    { name: 'run_total', type: 'INT64', repetition_type: 'REQUIRED' },
    { name: 'provenance', num_children: 1, repetition_type: 'OPTIONAL' },
    { name: 'batch', ...utf8 },
    { name: 'notes', ...utf8 },
    { name: 'nested_note', num_children: 2, repetition_type: 'OPTIONAL' },
    { name: 'v', ...utf8 },
    { name: 'status', ...utf8 },
  ];
  const fixture = parquetWriteBuffer({ columnData, schema, rowGroupSize: 1 });
  await Promise.all([writeFile(file, Buffer.from(fixture)), writeFile(external, png)]);
  const { initial, request } = await open(t, file);
  assert.equal(initial.type, 'metadata', initial.message);
  assert.deepEqual(initial.file.columns.map(column => column.name), columnData.map(column => column.name));
  assert.ok(initial.file.columns[2].averageBytes > initial.file.columns[4].averageBytes);

  const row = await request({ type: 'row', requestId: 3, index: 0 });
  assert.equal(row.type, 'row', row.message);
  assert.equal(row.requestId, 3);
  assert.equal(row.index, 0);
  assert.equal(row.fields[0].value.text, 'sensor-001');
  assert.equal(row.fields[1].imageCount, 2);
  assert.equal(row.fields[3].imageCount, 1);
  assert.equal(row.fields[2].textLength, diagnostic.length);
  assert.equal(row.fields[2].value.truncated, true);
  assert.equal(row.fields[2].value.text, firstSegment);
  assert.equal(row.fields[4].value.text, '9007199254740993');
  assert.deepEqual(JSON.parse(row.fields[5].value.text), { batch: 'validation' });
  assert.equal(row.fields[6].textLength, notes.length);
  assert.equal(row.fields[6].value.truncated, true);
  assert.equal(row.fields[7].value.truncated, true);
  assert.ok(row.fields[7].value.text.endsWith('x'));

  const nextDiagnostic = await request({ type: 'text', requestId: 4, index: 0, column: 2, page: 1 });
  assert.equal(nextDiagnostic.type, 'text', nextDiagnostic.message);
  assert.equal(nextDiagnostic.column, 2);
  assert.equal(nextDiagnostic.page, 1);
  assert.ok(nextDiagnostic.text.startsWith('😀'));
  assert.equal(row.fields[2].value.text + nextDiagnostic.text, diagnostic);
  const nextNotes = await request({ type: 'text', requestId: 5, index: 0, column: 6, page: 1 });
  assert.equal(nextNotes.type, 'text', nextNotes.message);
  assert.equal(nextNotes.column, 6);
  assert.equal(row.fields[6].value.text + nextNotes.text, notes);

  const images = await request({ type: 'images', requestId: 6, index: 0 });
  assert.equal(images.type, 'images', images.message);
  assert.equal(images.requestId, 6);
  assert.equal(images.index, 0);
  assert.deepEqual(images.fields.map(field => field.column), [1, 3]);
  assert.deepEqual(images.fields.map(field => field.omitted), [0, 0]);
  assert.deepEqual(images.fields[0].previews, [
    { mime: 'image/png', base64: png.toString('base64') },
    { mime: 'image/jpeg', base64: jpeg.toString('base64') },
  ]);
  assert.deepEqual(images.fields[1].previews, [
    { mime: 'image/jpeg', base64: jpeg.toString('base64') },
  ]);
  const noImages = await request({ type: 'images', requestId: 7, index: 1 });
  assert.equal(noImages.type, 'images', noImages.message);
  assert.deepEqual(noImages.fields.flatMap(field => field.previews), []);

  const preview = await request({ type: 'cell', requestId: 8, index: 0, column: 2 });
  assert.equal(preview.type, 'cell', preview.message);
  assert.equal(preview.value.kind, 'text');
  assert.equal(preview.value.truncated, true);
  assert.ok(preview.value.text.length > 160 && preview.value.text.length <= 8192);
  assert.ok(diagnostic.startsWith(preview.value.text));

  const nested = await request({ type: 'cell', requestId: 9, index: 0, column: 5 });
  assert.equal(nested.type, 'cell', nested.message);
  assert.equal(nested.value.kind, 'nested');
  assert.deepEqual(JSON.parse(nested.value.text), { batch: 'validation' });

  const assets = await request({ type: 'cell', requestId: 10, index: 0, column: 1 });
  assert.equal(assets.type, 'cell', assets.message);
  assert.equal(assets.value.truncated, true);
  assert.deepEqual(JSON.parse(assets.value.text).slice(0, 2).map(entry => entry.link), ['first.png', 'second.jpg']);

  const note = await request({ type: 'cell', requestId: 11, index: 0, column: 7 });
  assert.equal(note.type, 'cell', note.message);
  assert.equal(note.value.truncated, true);
  const notePreview = JSON.parse(note.value.text);
  assert.equal(notePreview.status, 'complete');
  assert.ok(notePreview.v.length > 160 && notePreview.v.length < 8192);
});
