/**
 * Small dependency-free PDF writer for attendance tables.
 * Uses the school's existing PNG logo and standard Helvetica/WinAnsi fonts.
 * Tamil/Sinhala glyphs need a properly licensed Unicode font before production.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
export interface PdfColumn {
  label: string;
  width?: number;
}

export interface PdfReportInput {
  title: string;
  subtitle: string;
  columns: PdfColumn[];
  rows: Array<Array<string | number | null | undefined>>;
  summary?: string;
  generatedAt?: string;
}

function winAnsi(value: unknown): string {
  const raw = String(value ?? "-").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
  // Normalize typographic punctuation that is not representable in the basic
  // Helvetica/WinAnsi font. Tamil/Sinhala glyphs are replaced safely.
  return raw
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/\u20B9/g, "LKR ")
    .replace(/[^\x20-\xFF]/g, "?");
}

function pdfEscape(value: unknown): string {
  return winAnsi(value).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function text(x: number, y: number, value: unknown, font = "F1", size = 8): string {
  return `BT /${font} ${size} Tf 1 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)} Tm (${pdfEscape(value)}) Tj ET\n`;
}

function line(x1: number, y1: number, x2: number, y2: number, width = 0.5): string {
  return `${width} w ${x1} ${y1} m ${x2} ${y2} l S\n`;
}

function rect(x: number, y: number, width: number, height: number, fill = false): string {
  return `${x} ${y} ${width} ${height} re ${fill ? "f" : "S"}\n`;
}

function buildPage(input: PdfReportInput, pageRows: Array<Array<string | number | null | undefined>>, pageIndex: number, pageCount: number): string {
  const left = 34;
  const right = 808;
  const tableWidth = right - left;
  const top = 555;
  const headingLeft = 94;
  let stream = "0.12 0.18 0.28 rg 0.12 0.18 0.28 RG\n";
  stream += text(headingLeft, top, "KN/KILINOCHCHI CENTRAL COLLEGE", "F2", 14);
  stream += text(headingLeft, top - 18, "RFID ATTENDANCE MANAGEMENT SYSTEM", "F1", 8);
  stream += text(headingLeft, top - 40, input.title.toUpperCase(), "F2", 13);
  stream += text(headingLeft, top - 55, input.subtitle, "F1", 8);
  if (input.summary) stream += text(headingLeft, top - 69, input.summary, "F2", 8);
  stream += text(right - 205, top - 18, `Generated: ${input.generatedAt ?? new Date().toISOString()}`, "F1", 7);
  stream += "q 46 0 0 56 36 526 cm /Logo Do Q\n";
  stream += line(left, top - 78, right, top - 78, 0.8);

  const tableTop = top - 92;
  const headerHeight = 19;
  const rowHeight = pageRows.length > 34 ? 12 : 13;
  const weights = input.columns.map((column) => Math.max(1, column.width ?? column.label.length));
  const totalWeight = weights.reduce((sum, value) => sum + value, 0);
  const widths = weights.map((weight) => (weight / totalWeight) * tableWidth);

  stream += "0.91 0.94 0.97 rg\n";
  stream += rect(left, tableTop - headerHeight + 3, tableWidth, headerHeight, true);
  stream += "0.12 0.18 0.28 rg 0.12 0.18 0.28 RG\n";
  let x = left;
  input.columns.forEach((column, index) => {
    stream += text(x + 4, tableTop - 10, column.label, "F2", 7);
    x += widths[index];
  });

  let y = tableTop - headerHeight - 9;
  pageRows.forEach((row, rowIndex) => {
    if (rowIndex % 2 === 1) {
      stream += "0.975 0.98 0.99 rg\n";
      stream += rect(left, y - 4, tableWidth, rowHeight, true);
    }
    stream += "0.12 0.18 0.28 rg 0.82 0.85 0.89 RG\n";
    x = left;
    input.columns.forEach((column, columnIndex) => {
      const raw = row[columnIndex] ?? "—";
      const maxChars = Math.max(5, Math.floor((widths[columnIndex] - 8) / 4.0));
      const value = winAnsi(raw);
      const display = value.length > maxChars ? `${value.slice(0, Math.max(1, maxChars - 1))}...` : value;
      stream += text(x + 4, y, display, "F1", 7);
      x += widths[columnIndex];
    });
    stream += line(left, y - 4, right, y - 4, 0.25);
    y -= rowHeight;
  });

  stream += "0.35 0.39 0.45 rg 0.35 0.39 0.45 RG\n";
  stream += line(left, 31, right, 31, 0.5);
  stream += text(left, 18, "KNCC RFID Attendance Report | Confidential student information", "F1", 7);
  stream += text(right - 70, 18, `Page ${pageIndex + 1} of ${pageCount}`, "F2", 7);
  return stream;
}

function readSchoolLogoPng(): { width: number; height: number; data: Buffer } | null {
  try {
    const png = readFileSync(join(process.cwd(), "public", "school-logo.png"));
    const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    if (!png.subarray(0, 8).equals(signature)) return null;
    let offset = 8;
    let width = 0;
    let height = 0;
    let bitDepth = 0;
    let colorType = 0;
    const imageData: Buffer[] = [];
    while (offset + 12 <= png.length) {
      const length = png.readUInt32BE(offset);
      const type = png.toString("ascii", offset + 4, offset + 8);
      const dataStart = offset + 8;
      const dataEnd = dataStart + length;
      if (dataEnd + 4 > png.length) return null;
      if (type === "IHDR") {
        width = png.readUInt32BE(dataStart);
        height = png.readUInt32BE(dataStart + 4);
        bitDepth = png[dataStart + 8];
        colorType = png[dataStart + 9];
        const compression = png[dataStart + 10];
        const filter = png[dataStart + 11];
        const interlace = png[dataStart + 12];
        if (bitDepth !== 8 || colorType !== 2 || compression !== 0 || filter !== 0 || interlace !== 0) return null;
      } else if (type === "IDAT") {
        imageData.push(png.subarray(dataStart, dataEnd));
      } else if (type === "IEND") {
        break;
      }
      offset = dataEnd + 4;
    }
    if (!width || !height || !imageData.length) return null;
    return { width, height, data: Buffer.concat(imageData) };
  } catch {
    return null;
  }
}

export function createAttendancePdf(input: PdfReportInput): Buffer {
  const safeRows = input.rows.length ? input.rows : [["No records found"]];
  const rowsPerPage = 28;
  const pages: Array<Array<Array<string | number | null | undefined>>> = [];
  for (let start = 0; start < safeRows.length; start += rowsPerPage) {
    pages.push(safeRows.slice(start, start + rowsPerPage));
  }
  const objects: Buffer[] = [];
  const pushObject = (value: string | Buffer) => objects.push(Buffer.isBuffer(value) ? value : Buffer.from(value, "latin1"));
  pushObject("<< /Type /Catalog /Pages 2 0 R >>");
  const kids = pages.map((_, index) => `${6 + index * 2} 0 R`).join(" ");
  pushObject(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  pushObject("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  pushObject("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");

  const logo = readSchoolLogoPng();
  if (logo) {
    pushObject(Buffer.concat([
      Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${logo.width} /Height ${logo.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors 3 /BitsPerComponent 8 /Columns ${logo.width} >> /Length ${logo.data.length} >>\nstream\n`, "latin1"),
      logo.data,
      Buffer.from("\nendstream", "latin1"),
    ]));
  } else {
    // An empty 1x1 RGB image keeps the resource graph valid if the logo file
    // is missing in a local development environment.
    pushObject("<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length 3 >>\nstream\n\xFF\xFF\xFF\nendstream");
  }

  pages.forEach((pageRows, index) => {
    const pageObjectId = 6 + index * 2;
    const contentObjectId = pageObjectId + 1;
    const content = buildPage(input, pageRows, index, pages.length);
    const contentBuffer = Buffer.from(content, "latin1");
    pushObject(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 842 595] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> /XObject << /Logo 5 0 R >> >> /Contents ${contentObjectId} 0 R >>`);
    pushObject(Buffer.concat([
      Buffer.from(`<< /Length ${contentBuffer.length} >>\nstream\n`, "latin1"),
      contentBuffer,
      Buffer.from("endstream", "latin1"),
    ]));
  });

  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n%KNCC\n", "latin1")];
  const offsets: number[] = [0];
  let offset = chunks[0].length;
  objects.forEach((object, index) => {
    offsets.push(offset);
    const wrapped = Buffer.concat([
      Buffer.from(`${index + 1} 0 obj\n`, "latin1"),
      object,
      Buffer.from("\nendobj\n", "latin1"),
    ]);
    chunks.push(wrapped);
    offset += wrapped.length;
  });
  const xrefOffset = offset;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  chunks.push(Buffer.from(xref, "latin1"));
  return Buffer.concat(chunks);
}
