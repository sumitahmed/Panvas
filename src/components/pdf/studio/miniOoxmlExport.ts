import { strToU8, zipSync } from 'fflate';

export interface PdfExportPageText {
  pageNumber: number;
  title?: string;
  lines: Array<{ text: string; isHeading?: boolean }>;
}

function sanitizeXmlString(raw: string): string {
  return raw
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildZipArchive(entries: Record<string, string | Uint8Array>): Uint8Array {
  const mapped: Record<string, Uint8Array> = {};
  for (const [entryPath, content] of Object.entries(entries)) {
    mapped[entryPath] = typeof content === 'string' ? strToU8(content) : content;
  }
  return zipSync(mapped, { level: 6 });
}

/**
 * Generate a lightweight, spec-compliant Word (.docx) OOXML package directly
 * from extracted PDF text pages with zero Pro dependencies.
 */
export function exportPdfPagesToDocxBytes(
  pages: readonly PdfExportPageText[],
  options?: { title?: string },
): Uint8Array {
  const safeDocTitle = sanitizeXmlString((options?.title ?? 'Panvas PDF Export').trim() || 'Panvas PDF Export');
  const paragraphs: string[] = [];

  paragraphs.push(
    `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t xml:space="preserve">${safeDocTitle}</w:t></w:r></w:p>`,
  );

  pages.forEach((page, pageIdx) => {
    if (pageIdx > 0) {
      paragraphs.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
    }
    const pageHeading = sanitizeXmlString(page.title?.trim() || `Page ${page.pageNumber}`);
    paragraphs.push(
      `<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t xml:space="preserve">${pageHeading}</w:t></w:r></w:p>`,
    );

    if (page.lines.length === 0) {
      paragraphs.push(
        `<w:p><w:r><w:t xml:space="preserve">(No selectable text extracted from Page ${page.pageNumber})</w:t></w:r></w:p>`,
      );
      return;
    }

    for (const line of page.lines) {
      const cleaned = line.text.trim();
      if (!cleaned) continue;
      const escaped = sanitizeXmlString(cleaned);
      if (line.isHeading) {
        paragraphs.push(
          `<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t xml:space="preserve">${escaped}</w:t></w:r></w:p>`,
        );
      } else {
        paragraphs.push(
          `<w:p><w:r><w:t xml:space="preserve">${escaped}</w:t></w:r></w:p>`,
        );
      }
    }
  });

  const documentXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
    '  <w:body>',
    ...paragraphs.map((p) => `    ${p}`),
    '    <w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>',
    '  </w:body>',
    '</w:document>',
  ].join('\n');

  const stylesXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">',
    '  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">',
    '    <w:name w:val="Normal"/><w:qFormat/>',
    '    <w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr>',
    '    <w:rPr><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr>',
    '  </w:style>',
    '  <w:style w:type="paragraph" w:styleId="Heading1">',
    '    <w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:qFormat/>',
    '    <w:pPr><w:spacing w:before="240" w:after="120"/></w:pPr>',
    '    <w:rPr><w:b/><w:sz w:val="36"/><w:szCs w:val="36"/></w:rPr>',
    '  </w:style>',
    '  <w:style w:type="paragraph" w:styleId="Heading2">',
    '    <w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:qFormat/>',
    '    <w:pPr><w:spacing w:before="180" w:after="80"/></w:pPr>',
    '    <w:rPr><w:b/><w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr>',
    '  </w:style>',
    '</w:styles>',
  ].join('\n');

  const contentTypesXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '  <Default Extension="xml" ContentType="application/xml"/>',
    '  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>',
    '  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>',
    '</Types>',
  ].join('\n');

  const rootRelsXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>',
    '</Relationships>',
  ].join('\n');

  const wordRelsXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
    '</Relationships>',
  ].join('\n');

  return buildZipArchive({
    '[Content_Types].xml': contentTypesXml,
    '_rels/.rels': rootRelsXml,
    'word/_rels/document.xml.rels': wordRelsXml,
    'word/styles.xml': stylesXml,
    'word/document.xml': documentXml,
  });
}

function buildSlideXml(slideTitle: string, bodyLines: readonly string[]): string {
  const escapedTitle = sanitizeXmlString(slideTitle);
  const bodyParagraphs = (bodyLines.length > 0 ? bodyLines : ['(No selectable text on this page)'])
    .slice(0, 18)
    .map(
      (line) =>
        `<a:p><a:r><a:rPr lang="en-US" sz="1600"/><a:t>${sanitizeXmlString(line)}</a:t></a:r></a:p>`,
    )
    .join('');

  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">',
    '  <p:cSld>',
    '    <p:spTree>',
    '      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>',
    '      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>',
    '      <p:sp>',
    '        <p:nvSpPr><p:cNvPr id="2" name="Slide Title"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr/></p:nvSpPr>',
    '        <p:spPr><a:xfrm><a:off x="685800" y="457200"/><a:ext cx="10820400" cy="762000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>',
    `        <p:txBody><a:bodyPr wrap="square"/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="2800" b="1"/><a:t>${escapedTitle}</a:t></a:r></a:p></p:txBody>`,
    '      </p:sp>',
    '      <p:sp>',
    '        <p:nvSpPr><p:cNvPr id="3" name="Slide Body"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr/></p:nvSpPr>',
    '        <p:spPr><a:xfrm><a:off x="685800" y="1371600"/><a:ext cx="10820400" cy="5029200"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>',
    `        <p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>${bodyParagraphs}</p:txBody>`,
    '      </p:sp>',
    '    </p:spTree>',
    '  </p:cSld>',
    '  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>',
    '</p:sld>',
  ].join('\n');
}

/**
 * Generate a clean 16:9 PowerPoint (.pptx) OOXML deck directly from extracted
 * PDF pages (one slide per PDF page) with zero Pro dependencies.
 */
export function exportPdfPagesToPptxBytes(
  pages: readonly PdfExportPageText[],
  options?: { title?: string },
): Uint8Array {
  const safePages = pages.length > 0
    ? pages
    : [{ pageNumber: 1, title: options?.title ?? 'Empty PDF', lines: [] }];

  const slideCount = safePages.length;
  const files: Record<string, string | Uint8Array> = {};

  const slideOverrides = safePages.map(
    (_, idx) =>
      `  <Override PartName="/ppt/slides/slide${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
  );

  files['[Content_Types].xml'] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '  <Default Extension="xml" ContentType="application/xml"/>',
    '  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>',
    '  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>',
    '  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>',
    '  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>',
    ...slideOverrides,
    '</Types>',
  ].join('\n');

  files['_rels/.rels'] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>',
    '</Relationships>',
  ].join('\n');

  const sldIdEntries = safePages.map(
    (_, idx) => `    <p:sldId id="${256 + idx}" r:id="rId${idx + 2}"/>`,
  );
  const presRelEntries = safePages.map(
    (_, idx) =>
      `  <Relationship Id="rId${idx + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${idx + 1}.xml"/>`,
  );

  files['ppt/presentation.xml'] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" saveSubsetFonts="1">',
    '  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>',
    '  <p:sldIdLst>',
    ...sldIdEntries,
    '  </p:sldIdLst>',
    '  <p:sldSz cx="12192000" cy="6858000"/>',
    '  <p:notesSz cx="6858000" cy="9144000"/>',
    '</p:presentation>',
  ].join('\n');

  files['ppt/_rels/presentation.xml.rels'] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>',
    ...presRelEntries,
    `  <Relationship Id="rId${slideCount + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>`,
    '</Relationships>',
  ].join('\n');

  files['ppt/slideMasters/slideMaster1.xml'] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">',
    '  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>',
    '  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>',
    '  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>',
    '</p:sldMaster>',
  ].join('\n');

  files['ppt/slideMasters/_rels/slideMaster1.xml.rels'] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>',
    '  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>',
    '</Relationships>',
  ].join('\n');

  files['ppt/slideLayouts/slideLayout1.xml'] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank" preserve="1">',
    '  <p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>',
    '  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>',
    '</p:sldLayout>',
  ].join('\n');

  files['ppt/slideLayouts/_rels/slideLayout1.xml.rels'] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>',
    '</Relationships>',
  ].join('\n');

  files['ppt/theme/theme1.xml'] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Panvas Stationery">',
    '  <a:themeElements>',
    '    <a:clrScheme name="Panvas"><a:dk1><a:srgbClr val="18181B"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="27272A"/></a:dk2><a:lt2><a:srgbClr val="F4F4F5"/></a:lt2><a:accent1><a:srgbClr val="2563EB"/></a:accent1><a:accent2><a:srgbClr val="0F766E"/></a:accent2><a:accent3><a:srgbClr val="D97706"/></a:accent3><a:accent4><a:srgbClr val="6D28D9"/></a:accent4><a:accent5><a:srgbClr val="DC2626"/></a:accent5><a:accent6><a:srgbClr val="4B5563"/></a:accent6><a:hlink><a:srgbClr val="2563EB"/></a:hlink><a:folHlink><a:srgbClr val="6D28D9"/></a:folHlink></a:clrScheme>',
    '    <a:fontScheme name="Panvas"><a:majorFont><a:latin typeface="Calibri"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/></a:minorFont></a:fontScheme>',
    '    <a:fmtScheme name="Panvas"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme>',
    '  </a:themeElements>',
    '</a:theme>',
  ].join('\n');

  const slideRelXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>',
    '</Relationships>',
  ].join('\n');

  safePages.forEach((page, idx) => {
    const slideNum = idx + 1;
    const firstHeading = page.lines.find((l) => l.isHeading)?.text;
    const bodyLines = page.lines
      .filter((l) => l.text !== firstHeading)
      .map((l) => l.text.trim())
      .filter(Boolean);
    const title = firstHeading?.trim()
      || (page.title?.trim())
      || `${options?.title ? `${options.title} — ` : ''}Page ${page.pageNumber}`;

    files[`ppt/slides/slide${slideNum}.xml`] = buildSlideXml(title, bodyLines);
    files[`ppt/slides/_rels/slide${slideNum}.xml.rels`] = slideRelXml;
  });

  return buildZipArchive(files);
}
