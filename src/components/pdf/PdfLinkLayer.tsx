import React from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  resolvePdfDestinationPage,
  sanitizePdfExternalUrl,
  type PdfLinkAnnotationItem,
} from './pdfLinksAndOutline';

export interface PdfLinkLayerProps {
  links: readonly PdfLinkAnnotationItem[];
  scale: number;
  interactive: boolean;
  pdfDocument?: Pick<PDFDocumentProxy, 'getDestination' | 'getPageIndex'> | null;
  onNavigatePage?: (pageNumber: number) => void;
}

export function PdfLinkLayer({
  links,
  scale,
  interactive,
  pdfDocument,
  onNavigatePage,
}: PdfLinkLayerProps) {
  if (!links.length) return null;

  const handleInternalClick = async (event: React.MouseEvent, link: PdfLinkAnnotationItem) => {
    if (!interactive) return;
    event.preventDefault();
    event.stopPropagation();
    if (typeof link.pageNumber === 'number' && link.pageNumber >= 1) {
      onNavigatePage?.(link.pageNumber);
      return;
    }
    if (pdfDocument && link.dest != null) {
      const targetPage = await resolvePdfDestinationPage(pdfDocument, link.dest);
      if (targetPage !== null) onNavigatePage?.(targetPage);
    }
  };

  return (
    <div
      className={`panvas-pdf-link-layer ${interactive ? 'panvas-pdf-link-layer--interactive' : ''}`}
      aria-hidden={!interactive}
    >
      {links.map((link) => {
        const boxStyle: React.CSSProperties = {
          left: link.rect.left * scale,
          top: link.rect.top * scale,
          width: link.rect.width * scale,
          height: link.rect.height * scale,
        };

        if (link.kind === 'external') {
          const safeUrl = sanitizePdfExternalUrl(link.url);
          if (!safeUrl) return null;
          const label = link.title || safeUrl;
          return (
            <a
              key={link.id}
              href={safeUrl}
              target="_blank"
              rel="noopener noreferrer"
              tabIndex={interactive ? 0 : -1}
              aria-label={label}
              title={label}
              style={boxStyle}
              className="panvas-pdf-link-anchor"
              onClick={(event) => {
                if (!interactive) {
                  event.preventDefault();
                  return;
                }
                event.preventDefault();
                event.stopPropagation();
                window.open(safeUrl, '_blank', 'noopener,noreferrer');
              }}
            />
          );
        }

        const label = link.title || 'Jump to linked page';
        return (
          <button
            key={link.id}
            type="button"
            tabIndex={interactive ? 0 : -1}
            aria-label={label}
            title={label}
            style={boxStyle}
            className="panvas-pdf-link-anchor"
            onClick={(event) => void handleInternalClick(event, link)}
          />
        );
      })}
    </div>
  );
}
