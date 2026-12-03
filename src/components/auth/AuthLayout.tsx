// ============================================
// Panvas — Auth Layout
// Split-panel wrapper using warm stationery tokens.
// Left: clean branding + framed workspace preview. Right: form.
// ============================================

import React from 'react';
import { motion } from 'framer-motion';
import { Link } from 'wouter';
import { PANVAS_LOGO_SRC } from '@/lib/brand';

interface AuthLayoutProps {
  children: React.ReactNode;
  title: string;
  subtitle?: string;
}

export function AuthLayout({ children, title, subtitle }: AuthLayoutProps) {
  return (
    <div className="min-h-screen bg-panvas-bg-primary text-panvas-text-primary flex">
      {/* ===== Left Panel — Clean Brand + Framed Preview (desktop only) ===== */}
      <div className="hidden lg:flex lg:w-[46%] xl:w-[48%] relative border-r border-panvas-border-subtle bg-panvas-bg-secondary flex-col justify-between p-10 xl:p-14">
        <Link href="/">
          <div className="inline-flex items-center gap-3 cursor-pointer group">
            <img
              src={PANVAS_LOGO_SRC}
              alt="Panvas"
              className="w-8 h-8 rounded-lg border border-panvas-border-default group-hover:border-panvas-border-strong transition-colors"
            />
            <span className="font-sketch text-xl text-panvas-text-primary tracking-wide">Panvas</span>
          </div>
        </Link>

        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4 }}
          className="my-auto py-8 space-y-6 max-w-md"
        >
          <div className="space-y-3">
            <div className="text-[10px] font-mono font-semibold text-panvas-text-tertiary tracking-[0.18em] uppercase">
              Visual Research Workspace
            </div>
            <h1 className="text-3xl font-bold text-panvas-text-primary tracking-tight leading-tight">
              Think. Sketch. Write. Build.
            </h1>
            <p className="text-sm text-panvas-text-secondary leading-relaxed">
              Structured notebooks, handwritten ink, PDFs, and infinite canvas in one local-first workspace.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            {['Infinite Canvas', 'Local First', 'PDF Annotation', 'LaTeX Ready'].map((tag) => (
              <span
                key={tag}
                className="px-2.5 py-1 rounded-md bg-panvas-bg-elevated border border-panvas-border-subtle text-[11px] font-medium text-panvas-text-secondary"
              >
                {tag}
              </span>
            ))}
          </div>

          <div className="overflow-hidden rounded-xl border border-panvas-border-default bg-panvas-bg-elevated shadow-panvas-subtle">
            <img
              src="/Application SS updated/optimized/HeroResearchWorkSpace-1280.webp"
              alt="Panvas workspace preview"
              className="w-full h-44 object-cover object-top"
            />
          </div>
        </motion.div>

        <p className="text-[11px] text-panvas-text-tertiary">
          Local-first stationery workspace
        </p>
      </div>

      {/* ===== Right Panel — Auth Form ===== */}
      <div className="flex-1 flex flex-col min-h-screen bg-panvas-bg-primary">
        <div className="lg:hidden p-6 pb-0">
          <Link href="/">
            <div className="inline-flex items-center gap-2.5 cursor-pointer">
              <img src={PANVAS_LOGO_SRC} alt="Panvas" className="w-7 h-7 rounded-md border border-panvas-border-default" />
              <span className="font-sketch text-lg text-panvas-text-primary tracking-wide">Panvas</span>
            </div>
          </Link>
        </div>

        <div className="flex-1 flex items-center justify-center p-6 md:p-12">
          <div className="w-full max-w-[420px] rounded-2xl border border-panvas-border-default bg-panvas-bg-elevated p-6 sm:p-8 shadow-panvas-subtle">
            <div className="mb-6">
              <h2 className="text-xl font-semibold text-panvas-text-primary tracking-tight">{title}</h2>
              {subtitle && (
                <p className="mt-1.5 text-xs text-panvas-text-secondary">{subtitle}</p>
              )}
            </div>

            {children}
          </div>
        </div>

        <div className="p-6 pt-0 text-center lg:text-left">
          <Link href="/app/library">
            <span className="text-xs text-panvas-text-tertiary hover:text-panvas-text-primary transition-colors cursor-pointer">
              ← Return to Workspace
            </span>
          </Link>
        </div>
      </div>
    </div>
  );
}
