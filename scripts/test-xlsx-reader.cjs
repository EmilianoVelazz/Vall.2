'use strict';
const assert = require('node:assert/strict');
const JSZip = require('jszip');
const { xlsxToCsv } = require('../backend/lib/xlsx-reader');

function sheetXml(value) {
    return `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${value}</t></is></c></row></sheetData></worksheet>`;
}

async function buildWorkbook({ sheets, rowCount = 1 }) {
    const zip = new JSZip();
    zip.file('xl/workbook.xml', `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map(sheet => `<sheet name="${sheet.name}" sheetId="${sheet.id}" r:id="${sheet.rid}"/>`).join('')}</sheets></workbook>`);
    zip.file('xl/_rels/workbook.xml.rels', `<Relationships>${sheets.map(sheet => `<Relationship Id="${sheet.rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${sheet.target}"/>`).join('')}</Relationships>`);
    for (const sheet of sheets) {
        let xml = sheetXml(sheet.value);
        if (rowCount > 1 && sheet.id === '1') {
            xml = `<worksheet><sheetData>${Array.from({ length: rowCount }, (_, index) =>
                `<row r="${index + 1}"><c r="A${index + 1}" t="inlineStr"><is><t>${index + 1}</t></is></c></row>`,
            ).join('')}</sheetData></worksheet>`;
        }
        zip.file(sheet.target.startsWith('/') ? sheet.target.slice(1) : `xl/${sheet.target}`, xml);
    }
    return zip.generateAsync({ type: 'nodebuffer' });
}

async function main() {
    const workbook = await buildWorkbook({
        sheets: [
            { id: '1', name: 'HojaSecundaria', rid: 'rId2', target: 'worksheets/sheet1.xml', value: 'secundaria' },
            { id: '2', name: 'HojaPrincipal', rid: 'rId1', target: 'worksheets/sheet2.xml', value: 'principal' },
        ],
    });
    const parsed = await xlsxToCsv(workbook);
    assert.match(parsed.csv, /# Hoja: HojaSecundaria/);
    assert.match(parsed.csv, /# Hoja: HojaPrincipal/);
    assert.ok(parsed.csv.indexOf('HojaSecundaria') < parsed.csv.indexOf('HojaPrincipal'), 'conserva el orden y los nombres del libro');
    assert.match(parsed.csv, /# Hoja: HojaSecundaria\r?\nsecundaria/);
    assert.match(parsed.csv, /# Hoja: HojaPrincipal\r?\nprincipal/);
    assert.deepEqual(parsed.sheets, ['HojaSecundaria', 'HojaPrincipal']);

    const tooManyRows = await buildWorkbook({
        sheets: [{ id: '1', name: 'Grande', rid: 'rId1', target: 'worksheets/sheet1.xml', value: '' }],
        rowCount: 4001,
    });
    await assert.rejects(() => xlsxToCsv(tooManyRows), error => error.status === 413 && /4000 filas/.test(error.message));

    const tooManySheets = await buildWorkbook({
        sheets: Array.from({ length: 4 }, (_, index) => ({
            id: String(index + 1), name: `Hoja${index + 1}`, rid: `rId${index + 1}`,
            target: `worksheets/sheet${index + 1}.xml`, value: `dato${index + 1}`,
        })),
    });
    await assert.rejects(() => xlsxToCsv(tooManySheets), error => error.status === 413 && /más de 3 hojas/.test(error.message));
    console.log('XLSX reader: OK (relaciones reales y rechazo explícito de límites).');
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
