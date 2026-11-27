// ============================================
// Panvas — Lazy OOXML ZIP + Pure-TS XML Engine
// Node + Browser compatible (zero DOMParser / XMLSerializer)
// ============================================

export const MAX_OOXML_ZIP_ENTRIES = 2_000;
export const MAX_OOXML_UNCOMPRESSED_BYTES = 120 * 1024 * 1024; // 120 MiB

export interface XmlNode {
  tag: string;
  localName: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
  parts: Array<string | XmlNode>;
}

const XML_ENTITY_MAP: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function unescapeXml(value: string): string {
  if (!value.includes('&')) return value;
  return value.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g, (full, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    return XML_ENTITY_MAP[entity] ?? full;
  });
}

function getLocalName(tag: string): string {
  const colon = tag.indexOf(':');
  return colon >= 0 ? tag.slice(colon + 1) : tag;
}

export function createXmlNode(
  tag: string,
  attrs: Record<string, string> = {},
  childrenOrText: Array<XmlNode | string> | string = [],
): XmlNode {
  const node: XmlNode = {
    tag,
    localName: getLocalName(tag),
    attrs: { ...attrs },
    children: [],
    text: '',
    parts: [],
  };
  if (typeof childrenOrText === 'string') {
    if (childrenOrText.length > 0) {
      node.text = childrenOrText;
      node.parts.push(childrenOrText);
    }
    return node;
  }
  for (const entry of childrenOrText) {
    if (typeof entry === 'string') {
      if (entry.length > 0) {
        node.text += entry;
        node.parts.push(entry);
      }
    } else {
      node.children.push(entry);
      node.parts.push(entry);
    }
  }
  return node;
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(raw)) !== null) {
    const name = match[1];
    const value = match[2] !== undefined ? match[2] : (match[3] ?? '');
    attrs[name] = unescapeXml(value);
  }
  return attrs;
}

function appendText(node: XmlNode, chunk: string): void {
  if (!chunk) return;
  node.text += chunk;
  const last = node.parts[node.parts.length - 1];
  if (typeof last === 'string') {
    node.parts[node.parts.length - 1] = last + chunk;
  } else {
    node.parts.push(chunk);
  }
}

export function parseXml(rawXml: string): XmlNode {
  const xml = rawXml.charCodeAt(0) === 0xfeff ? rawXml.slice(1) : rawXml;
  const stack: XmlNode[] = [];
  let root: XmlNode | null = null;
  let pos = 0;
  const len = xml.length;

  while (pos < len) {
    const lt = xml.indexOf('<', pos);
    if (lt === -1) {
      const tail = xml.slice(pos);
      if (stack.length > 0) {
        appendText(stack[stack.length - 1], unescapeXml(tail));
      } else if (tail.trim().length > 0) {
        throw new Error('Malformed XML: unexpected trailing text outside root element.');
      }
      break;
    }

    if (lt > pos) {
      const textChunk = xml.slice(pos, lt);
      if (stack.length > 0) {
        appendText(stack[stack.length - 1], unescapeXml(textChunk));
      } else if (textChunk.trim().length > 0) {
        throw new Error('Malformed XML: unexpected text before root element.');
      }
    }

    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      if (end === -1) throw new Error('Malformed XML: unclosed comment.');
      pos = end + 3;
      continue;
    }

    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      if (end === -1) throw new Error('Malformed XML: unclosed CDATA section.');
      if (stack.length > 0) {
        appendText(stack[stack.length - 1], xml.slice(lt + 9, end));
      }
      pos = end + 3;
      continue;
    }

    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      if (end === -1) throw new Error('Malformed XML: unclosed processing instruction.');
      pos = end + 2;
      continue;
    }

    if (xml.startsWith('<!', lt)) {
      let end = lt + 2;
      let bracketDepth = 0;
      let declQuote: '"' | "'" | null = null;
      while (end < len) {
        const ch = xml[end];
        if (declQuote) {
          if (ch === declQuote) declQuote = null;
        } else if (ch === '"' || ch === "'") {
          declQuote = ch;
        } else if (ch === '[') {
          bracketDepth += 1;
        } else if (ch === ']') {
          bracketDepth = Math.max(0, bracketDepth - 1);
        } else if (ch === '>' && bracketDepth === 0) {
          break;
        }
        end += 1;
      }
      if (end >= len) throw new Error('Malformed XML: unclosed declaration.');
      pos = end + 1;
      continue;
    }

    // Find tag close '>' respecting quoted attribute values
    let gt = lt + 1;
    let quote: '"' | "'" | null = null;
    while (gt < len) {
      const ch = xml[gt];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      gt++;
    }
    if (gt >= len) throw new Error('Malformed XML: unclosed tag.');

    const rawTag = xml.slice(lt + 1, gt);
    pos = gt + 1;

    if (rawTag.startsWith('/')) {
      const closeName = rawTag.slice(1).trim();
      const current = stack.pop();
      if (!current || current.tag !== closeName) {
        throw new Error(`Malformed XML: mismatched closing tag </${closeName}>.`);
      }
      if (stack.length === 0) {
        root = current;
      }
      continue;
    }

    const selfClosing = rawTag.endsWith('/');
    const tagBody = (selfClosing ? rawTag.slice(0, -1) : rawTag).trim();
    const spaceIdx = tagBody.search(/\s/);
    const tagName = spaceIdx === -1 ? tagBody : tagBody.slice(0, spaceIdx);
    if (!tagName) throw new Error('Malformed XML: empty tag name.');
    const attrString = spaceIdx === -1 ? '' : tagBody.slice(spaceIdx + 1);
    const node: XmlNode = {
      tag: tagName,
      localName: getLocalName(tagName),
      attrs: attrString ? parseAttributes(attrString) : {},
      children: [],
      text: '',
      parts: [],
    };

    if (stack.length > 0) {
      const parent = stack[stack.length - 1];
      parent.children.push(node);
      parent.parts.push(node);
    } else if (root) {
      throw new Error('Malformed XML: multiple root elements.');
    }

    if (selfClosing) {
      if (stack.length === 0) root = node;
    } else {
      stack.push(node);
    }
  }

  if (stack.length > 0) {
    throw new Error(`Malformed XML: unclosed tag <${stack[stack.length - 1].tag}>.`);
  }
  if (!root) {
    throw new Error('Malformed XML: missing root element.');
  }
  return root;
}

export function serializeXml(node: XmlNode, includeDeclaration = true): string {
  const attrPairs = Object.entries(node.attrs)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => ` ${key}="${escapeXml(String(value))}"`)
    .join('');

  let inner = '';
  if (node.parts.length > 0) {
    inner = node.parts
      .map(part => (typeof part === 'string' ? escapeXml(part) : serializeXml(part, false)))
      .join('');
  } else if (node.children.length > 0) {
    inner = node.children.map(child => serializeXml(child, false)).join('');
  } else if (node.text.length > 0) {
    inner = escapeXml(node.text);
  }

  const body = inner.length > 0
    ? `<${node.tag}${attrPairs}>${inner}</${node.tag}>`
    : `<${node.tag}${attrPairs}/>`;

  return includeDeclaration ? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${body}` : body;
}

export function findChild(node: XmlNode | undefined | null, localName: string): XmlNode | undefined {
  if (!node) return undefined;
  return node.children.find(child => child.localName === localName);
}

export function findChildren(node: XmlNode | undefined | null, localName: string): XmlNode[] {
  if (!node) return [];
  return node.children.filter(child => child.localName === localName);
}

export function attr(node: XmlNode | undefined | null, name: string): string | undefined {
  if (!node) return undefined;
  if (Object.prototype.hasOwnProperty.call(node.attrs, name)) {
    return node.attrs[name];
  }
  if (!name.includes(':')) {
    const suffix = `:${name}`;
    for (const [key, value] of Object.entries(node.attrs)) {
      if (key.endsWith(suffix)) return value;
    }
  }
  return undefined;
}

export function collectDescendantText(node: XmlNode | undefined | null, textTagLocalName = 't'): string {
  if (!node) return '';
  let out = '';
  for (const child of node.children) {
    if (child.localName === textTagLocalName) {
      out += child.text;
    } else {
      out += collectDescendantText(child, textTagLocalName);
    }
  }
  return out;
}

export async function readZipEntries(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 4) {
    throw new Error('Invalid Office archive: file is empty or corrupted.');
  }
  // Standard ZIP local file header or empty archive signature ('PK')
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new Error('Invalid Office archive: missing ZIP header.');
  }

  const copy = bytes.slice();
  const { unzip } = await import('fflate');

  let seenEntries = 0;
  let declaredBytes = 0;
  let guardError: Error | null = null;

  const rawEntries = await new Promise<Record<string, Uint8Array>>((resolve, reject) => {
    unzip(
      copy,
      {
        filter: (file) => {
          if (guardError) return false;
          seenEntries += 1;
          if (seenEntries > MAX_OOXML_ZIP_ENTRIES) {
            guardError = new Error(`Archive exceeds maximum entry limit (${MAX_OOXML_ZIP_ENTRIES}).`);
            return false;
          }
          const size = Number.isFinite(file.originalSize) ? Math.max(0, file.originalSize) : 0;
          declaredBytes += size;
          if (declaredBytes > MAX_OOXML_UNCOMPRESSED_BYTES) {
            guardError = new Error('Archive exceeds maximum uncompressed size limit (120 MiB).');
            return false;
          }
          return true;
        },
      },
      (err, data) => {
        if (guardError) {
          reject(guardError);
          return;
        }
        if (err) {
          reject(new Error(`Invalid or corrupted ZIP archive: ${err.message}`));
          return;
        }
        resolve(data);
      },
    );
  });

  const entries = new Map<string, Uint8Array>();
  let actualTotalBytes = 0;
  let entryCount = 0;

  for (const [rawPath, entryBytes] of Object.entries(rawEntries)) {
    entryCount += 1;
    if (entryCount > MAX_OOXML_ZIP_ENTRIES) {
      throw new Error(`Archive exceeds maximum entry limit (${MAX_OOXML_ZIP_ENTRIES}).`);
    }
    actualTotalBytes += entryBytes.byteLength;
    if (actualTotalBytes > MAX_OOXML_UNCOMPRESSED_BYTES) {
      throw new Error('Archive exceeds maximum uncompressed size limit (120 MiB).');
    }
    const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalized || normalized.endsWith('/')) continue;
    entries.set(normalized, entryBytes);
  }

  return entries;
}

export async function writeZipEntries(entries: Record<string, Uint8Array | string>): Promise<Uint8Array> {
  const { zip } = await import('fflate');
  const encoder = new TextEncoder();
  const payload: Record<string, Uint8Array> = {};

  for (const [rawPath, value] of Object.entries(entries)) {
    const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
    payload[normalized] = typeof value === 'string' ? encoder.encode(value) : value.slice();
  }

  return new Promise<Uint8Array>((resolve, reject) => {
    zip(payload, { level: 6 }, (err, output) => {
      if (err) {
        reject(new Error(`Failed to build Office ZIP archive: ${err.message}`));
        return;
      }
      resolve(output);
    });
  });
}

export function decodeUtf8(bytes: Uint8Array | undefined): string {
  if (!bytes) return '';
  return new TextDecoder('utf-8').decode(bytes);
}

export function guessMimeTypeFromPath(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  return 'application/octet-stream';
}

export function extensionForMimeType(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes('png')) return 'png';
  if (lower.includes('jpeg') || lower.includes('jpg')) return 'jpeg';
  if (lower.includes('gif')) return 'gif';
  if (lower.includes('webp')) return 'webp';
  if (lower.includes('bmp')) return 'bmp';
  return 'png';
}

export function resolveArchiveRelTarget(baseDir: string, target: string): string {
  const cleanTarget = target.replace(/\\/g, '/');
  if (cleanTarget.startsWith('/')) return cleanTarget.replace(/^\/+/, '');
  const parts = baseDir ? baseDir.split('/').filter(Boolean) : [];
  for (const seg of cleanTarget.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return parts.join('/');
}

/** Case-insensitive lookup for normalized OOXML archive paths. */
export function getZipEntryPath(entries: ReadonlyMap<string, Uint8Array>, targetPath: string): string | undefined {
  const normalized = targetPath.replace(/\\/g, '/').replace(/^\/+/, '').replace(/^\.\//, '');
  if (entries.has(normalized)) return normalized;
  const lower = normalized.toLowerCase();
  for (const key of entries.keys()) {
    if (key.toLowerCase() === lower) return key;
  }
  return undefined;
}

export function getZipEntry(entries: ReadonlyMap<string, Uint8Array>, targetPath: string): Uint8Array | undefined {
  const key = getZipEntryPath(entries, targetPath);
  return key ? entries.get(key) : undefined;
}
