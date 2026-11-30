// El texto de los documentos de Office (src/main/office-text.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');
const { officeText } = require('../src/main/office-text');
const { makeZip } = require('./helpers');

const rels = (list) => `<Relationships>${Object.entries(list).map(([id, target]) => `<Relationship Target="${target}" Type="x" Id="${id}"/>`).join('')}</Relationships>`;

function xlsx(extra = {}) {
  return makeZip({
    'xl/workbook.xml': '<workbook><workbookPr/><sheets><sheet name="Gastos &amp; pagos" sheetId="7" r:id="rId9"/><sheet name="Personal" sheetId="1" r:id="rId2"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': rels({ rId2: 'worksheets/sheet1.xml', rId9: '/xl/worksheets/sheet2.xml' }),
    'xl/sharedStrings.xml': '<sst><si><t>Concepto</t></si><si><r><t>Papel </t></r><r><t xml:space="preserve">y tinta</t></r></si><si><t>Ana</t></si></sst>',
    'xl/styles.xml': '<styleSheet><numFmts><numFmt numFmtId="170" formatCode="[$-C0A]d\\ mmm\\ yyyy"/><numFmt numFmtId="171" formatCode="#,##0.00\\ &quot;días&quot;"/></numFmts>'
      + '<cellStyleXfs><xf numFmtId="14"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="170"/><xf numFmtId="171"/><xf numFmtId="22"/><xf numFmtId="20"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>2</v></c><c r="B1" t="b"><v>1</v></c><c r="C1"/></row></sheetData></worksheet>',
    'xl/worksheets/sheet2.xml': '<worksheet><sheetData>'
      + '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>Fecha</t></is></c></row>'
      + '<row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><f>SUM(1,2)</f><v>12.5</v></c><c r="C2" s="1"><v>46356</v></c><c r="D2" s="2"><v>46357</v></c>'
      + '<c r="E2" s="3"><v>46356</v></c><c r="F2" s="4"><v>46356.75</v></c><c r="G2" s="5"><v>0.5</v></c><c r="H2" t="str"><f>A1</f><v>a &lt; b</v></c></row>'
      + '</sheetData></worksheet>',
    ...extra,
  });
}

test('Excel: cada hoja con su nombre y en su orden, y cada dato con su celda', () => {
  const text = officeText(xlsx(), 'gastos.xlsx');
  assert.deepEqual(text.split('\n'), [
    '## Hoja «Gastos & pagos»',
    'A1: Concepto | C1: Fecha',
    'A2: Papel y tinta | B2: 12.5 | C2: 2026-11-30 | D2: 2026-12-01 | E2: 46356 | F2: 2026-11-30 18:00 | G2: 12:00 | H2: a < b',
    '',
    '## Hoja «Personal»',
    'A1: Ana | B1: VERDADERO',
  ]);
});

test('Excel: las fechas de los libros que cuentan desde 1904', () => {
  const book = '<workbook><workbookPr date1904="1"/><sheets><sheet name="H" sheetId="1" r:id="rId2"/></sheets></workbook>';
  const sheet = '<worksheet><sheetData><row r="1"><c r="A1" s="1"><v>44894</v></c></row></sheetData></worksheet>';
  assert.match(officeText(xlsx({ 'xl/workbook.xml': book, 'xl/worksheets/sheet1.xml': sheet }), 'x.xlsx'), /A1: 2026-11-30$/);
});

test('Excel: entiende las etiquetas con prefijo', () => {
  const sheet = '<x:worksheet><x:sheetData><x:row r="1"><x:c r="A1"><x:v>7</x:v></x:c></x:row></x:sheetData></x:worksheet>';
  assert.match(officeText(xlsx({ 'xl/worksheets/sheet1.xml': sheet }), 'x.xlsx'), /«Personal»\nA1: 7$/);
});

test('PowerPoint: las diapositivas, en el orden de la presentación', () => {
  const slide = (...lines) => `<p:sld><a:bodyPr/>${lines.map((l) => `<a:p><a:pPr/><a:r><a:t>${l}</a:t></a:r></a:p>`).join('')}<a:p></a:p></p:sld>`;
  const file = makeZip({
    'ppt/presentation.xml': '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="rId5"/><p:sldId id="257" r:id="rId3"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': rels({ rId3: 'slides/slide1.xml', rId5: 'slides/slide2.xml' }),
    'ppt/slides/slide1.xml': slide('Despedida'),
    'ppt/slides/slide2.xml': slide('Bienvenida', 'Plan &amp; metas'),
  });
  assert.equal(officeText(file, 'charla.pptx'), '## Diapositiva 1\nBienvenida\nPlan & metas\n\n## Diapositiva 2\nDespedida');
});

test('de una presentación enorme se deja de leer al llegar al límite', (t) => {
  const slides = Array.from({ length: 8 }, (_, i) => i + 1);
  const file = makeZip({
    'ppt/presentation.xml': slides.map((n) => `<p:sldId id="${n}" r:id="r${n}"/>`).join(''),
    'ppt/_rels/presentation.xml.rels': rels(Object.fromEntries(slides.map((n) => [`r${n}`, `slides/slide${n}.xml`]))),
    ...Object.fromEntries(slides.map((n) => [`ppt/slides/slide${n}.xml`, `<a:p><a:t>${'x'.repeat(1.5e6)}</a:t></a:p>`])),
  });
  const open = t.mock.method(zlib, 'inflateRawSync');
  assert.match(officeText(file, 'a.pptx'), /Recortado por ClaudHome/);
  assert.equal(open.mock.callCount(), 2 + 3); // la presentación, sus relaciones y las tres primeras
});

test('Word: sigue pasándose a texto', () => {
  const file = makeZip({ 'word/document.xml': '<w:document><w:p><w:r><w:t>Hola &#241; &amp;lt;</w:t></w:r></w:p></w:document>' });
  assert.equal(officeText(file, 'a.docx'), 'Hola ñ &lt;');
});

test('lo que no es un documento de Office se dice, y un zip dañado no se lee', () => {
  assert.throws(() => officeText(makeZip({ 'otro.txt': 'x' }), 'a.docx'), /no parece un documento de Word/);
  assert.throws(() => officeText(makeZip({ 'otro.txt': 'x' }), 'a.xlsx'), /no parece un libro de Excel/);
  assert.throws(() => officeText(makeZip({ 'otro.txt': 'x' }), 'a.pptx'), /no parece una presentación de PowerPoint/);
  assert.throws(() => officeText(Buffer.from('esto no es un zip'), 'a.xlsx'), /no parece un libro de Excel/);
  assert.throws(() => officeText(makeZip({}), 'a.pdf'), /no es un documento de Office/);
});

test('un documento que se hincha sin fin al descomprimirlo no se lee', () => {
  const bomb = makeZip({ 'word/document.xml': Buffer.alloc(70 * 1024 * 1024, 'a') });
  assert.ok(bomb.length < 200 * 1024);
  assert.throws(() => officeText(bomb, 'a.docx'), /demasiado grande/);
});
