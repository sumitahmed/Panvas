const SCRIPT_SOURCE = "script-src 'self' https://accounts.google.com/gsi/client";

function appendCspDirectiveSources(
  html: string,
  directive: string,
  extraSources: readonly string[],
): string {
  const escaped = directive.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(${escaped}\\s+)([^;"]+)`);
  if (!pattern.test(html)) {
    throw new Error(`Panvas CSP ${directive} directive is missing.`);
  }
  return html.replace(pattern, (_match, prefix: string, existing: string) => {
    const tokens = existing.trim().split(/\s+/).filter(Boolean);
    for (const src of extraSources) {
      if (!tokens.includes(src)) {
        tokens.push(src);
      }
    }
    return `${prefix}${tokens.join(' ')}`;
  });
}

export function applyDevelopmentBrowserCsp(html: string, development: boolean): string {
  if (!development) {
    return html;
  }
  if (!html.includes(SCRIPT_SOURCE)) {
    throw new Error('Panvas CSP script-src directive is missing.');
  }
  return html.replace(SCRIPT_SOURCE, `${SCRIPT_SOURCE} 'unsafe-eval'`);
}

export function applyLinkedProPaymentCsp(html: string, enabled: boolean): string {
  if (!enabled) {
    return html;
  }
  let next = appendCspDirectiveSources(html, 'script-src', [
    'https://checkout.razorpay.com',
  ]);
  next = appendCspDirectiveSources(next, 'connect-src', [
    'wss://*.supabase.co',
    'https://api.razorpay.com',
    'https://checkout.razorpay.com',
    'https://lumberjack.razorpay.com',
  ]);
  next = appendCspDirectiveSources(next, 'frame-src', [
    'https://api.razorpay.com',
    'https://checkout.razorpay.com',
  ]);
  return next;
}
