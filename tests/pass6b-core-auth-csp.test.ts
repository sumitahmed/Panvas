import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  applyDevelopmentBrowserCsp,
  applyLinkedProPaymentCsp,
} from '../src/config/browserCsp.ts';
import {
  consumePendingAuthCallback,
  dispatchAuthCallbackFromArgv,
  extractPanvasAuthCallbackFromArgv,
  isAllowedExternalAuthOrSupportUrl,
  isValidPanvasAuthCallbackUrl,
} from '../electron/ipc/auth-protocol.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function readRepoFile(relPath: string): string {
  return readFileSync(path.join(rootDir, relPath), 'utf8');
}

test('Pass 6B Core: applyLinkedProPaymentCsp leaves checked-in index.html byte-identical when disabled and adds strict Razorpay/Supabase origins when enabled', () => {
  const indexHtml = readRepoFile('index.html');
  assert.equal(applyLinkedProPaymentCsp(indexHtml, false), indexHtml);

  const prodLinked = applyLinkedProPaymentCsp(indexHtml, true);
  const cspMatch = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(prodLinked);
  assert.ok(cspMatch, 'CSP meta tag missing');
  const cspContent = cspMatch[1];
  assert.ok(cspContent.includes('https://checkout.razorpay.com'));
  assert.ok(cspContent.includes('wss://*.supabase.co'));
  assert.ok(cspContent.includes('https://api.razorpay.com'));
  assert.ok(cspContent.includes('https://lumberjack.razorpay.com'));
  assert.ok(cspContent.includes("script-src 'self' https://accounts.google.com/gsi/client 'wasm-unsafe-eval' https://checkout.razorpay.com"));
  assert.ok(cspContent.includes("frame-src https://accounts.google.com/gsi/ https://www.youtube-nocookie.com https://www.youtube.com https://api.razorpay.com https://checkout.razorpay.com"));
  assert.equal(cspContent.includes("'unsafe-eval'"), false);
  assert.equal(/\s\*(?=[\s;]|$)/.test(cspContent), false);

  const devLinked = applyLinkedProPaymentCsp(applyDevelopmentBrowserCsp(indexHtml, true), true);
  assert.ok(devLinked.includes("'unsafe-eval'"));
  assert.ok(devLinked.includes('https://checkout.razorpay.com'));
});

test('Pass 6B Core: Electron panvas://auth/callback & external URL validators strictly reject unsafe inputs', () => {
  assert.equal(isValidPanvasAuthCallbackUrl('panvas://auth/callback?code=pkce_123'), true);
  assert.equal(isValidPanvasAuthCallbackUrl('panvas://auth/callback#access_token=abc'), true);
  assert.equal(isValidPanvasAuthCallbackUrl('panvas://other/callback?code=1'), false);
  assert.equal(isValidPanvasAuthCallbackUrl('panvas://auth/evil?code=1'), false);
  assert.equal(isValidPanvasAuthCallbackUrl('https://panvas.app/auth/callback?code=1'), false);
  assert.equal(isValidPanvasAuthCallbackUrl('javascript:alert(1)'), false);

  assert.equal(
    extractPanvasAuthCallbackFromArgv([
      'Panvas.exe',
      '--allow-file-access-from-files',
      '"panvas://auth/callback?code=xyz"',
    ]),
    'panvas://auth/callback?code=xyz',
  );
  assert.equal(extractPanvasAuthCallbackFromArgv(['Panvas.exe', 'https://evil.test']), null);

  assert.equal(
    dispatchAuthCallbackFromArgv(['Panvas.exe', 'panvas://auth/callback?code=cold_start'], null),
    true,
  );
  assert.equal(consumePendingAuthCallback(), 'panvas://auth/callback?code=cold_start');
  assert.equal(consumePendingAuthCallback(), null);

  assert.equal(isAllowedExternalAuthOrSupportUrl('https://buymeacoffee.com/sumitahmed'), true);
  assert.equal(isAllowedExternalAuthOrSupportUrl('mailto:example@example.com?subject=Receipt'), true);
  assert.equal(isAllowedExternalAuthOrSupportUrl('http://insecure.example.com'), false);
  assert.equal(isAllowedExternalAuthOrSupportUrl('file:///C:/Windows/System32/calc.exe'), false);
  assert.equal(isAllowedExternalAuthOrSupportUrl('javascript:alert(1)'), false);
  assert.equal(isAllowedExternalAuthOrSupportUrl('data:text/html,hi'), false);
});

test('Pass 6B Core: LandingPage supporter link points to Buy Me a Coffee with zero GitHub Sponsors links', () => {
  const releaseMetadata = readRepoFile('src/components/marketing/releaseMetadata.ts');
  const landingPage = readRepoFile('src/components/marketing/LandingPage.tsx');
  assert.ok(releaseMetadata.includes("supportUrl: 'https://buymeacoffee.com/sumitahmed'"));
  assert.ok(landingPage.includes('PANVAS_RELEASE.project.supportUrl'));
  assert.ok(landingPage.includes('Buy Me a Coffee'));
  assert.equal(/github\.com\/sponsors/i.test(landingPage + releaseMetadata), false);
});

test('Pass 6B Core: electron/main.ts registers panvas protocol and lazy-loads auth-protocol', () => {
  const mainTs = readRepoFile('electron/main.ts');
  const preloadTs = readRepoFile('electron/preload.ts');
  const authHandlerTs = readRepoFile('src/components/auth/AuthCallbackHandler.tsx');
  assert.ok(mainTs.includes("app.setAsDefaultProtocolClient('panvas'"));
  assert.ok(mainTs.includes("import('./ipc/auth-protocol.js')"));
  assert.ok(mainTs.includes("'auth:consumePendingCallback'"));
  assert.ok(mainTs.includes("'auth:openExternalUrl'"));
  assert.ok(preloadTs.includes('consumePendingCallback'));
  assert.ok(preloadTs.includes('openExternalUrl'));
  assert.ok(authHandlerTs.includes('handleAuthCallback'));
});
