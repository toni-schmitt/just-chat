import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { acceptsPreview, csvPreview } from '../src/desktop/preview-file.ts';
import { providerFileOpeningPayloadSchema } from '../src/shared/ipc.ts';

void test('the requested preview format constrains the file extension and MIME type', () => {
  assert.ok(acceptsPreview('csv', 'guide.CSV', 'text/csv; charset=utf-8'));
  assert.ok(acceptsPreview('csv', 'guide.csv', 'application/octet-stream'));
  assert.ok(acceptsPreview('document', 'guide.html', 'text/html'));
  assert.ok(acceptsPreview('document', 'guide.svg', 'image/svg+xml'));
  assert.ok(!acceptsPreview('document', 'guide.csv', 'text/csv'));
  assert.ok(!acceptsPreview('csv', 'guide.html', 'text/html'));
  assert.ok(!acceptsPreview('csv', 'guide.csv', 'text/html'));
  assert.ok(!acceptsPreview('document', 'guide.html', 'text/csv'));
  assert.ok(!acceptsPreview('csv', 'guide.csv.exe', 'text/csv'));
  assert.ok(!providerFileOpeningPayloadSchema.safeParse({ key: 'reply', kind: 'pdf' }).success);
  assert.ok(!providerFileOpeningPayloadSchema.safeParse({ key: '', kind: 'csv' }).success);
});

void test('CSV previews keep quoted cells, empty fields and markup as text', () => {
  const input =
    '\uFEFFName,Notes,Value\r\n"Left, right","First\n""second""",\r\n<svg onload=alert(1)>,&lt;,=1+1\nÅ,,';
  const { document } = parseHTML(csvPreview(Buffer.from(input)).toString('utf8'));
  assert.equal(document.querySelector('svg,script'), null);
  assert.deepEqual(
    [...document.querySelectorAll('tr')].map(row =>
      [...row.children].map(cell => cell.textContent),
    ),
    [
      ['Name', 'Notes', 'Value'],
      ['Left, right', 'First\n"second"', ''],
      ['<svg onload=alert(1)>', '&lt;', '=1+1'],
      ['Å', '', ''],
    ],
  );
  assert.equal(document.querySelectorAll('th').length, 3);
});

void test('CSV previews reject malformed or excessively dense data', () => {
  for (const csv of ['', '"unfinished', 'a\0b', ','.repeat(50000)]) {
    assert.throws(() => csvPreview(Buffer.from(csv)));
  }
  assert.throws(() => csvPreview(Buffer.from([0xff])));
});
