// ============================================
// Panvas — Release & Distribution Metadata
// Canonical typed release parameters for public download surfaces
// ============================================

export interface WindowsReleaseMetadata {
  version: string;
  releaseTag: string;
  releaseDate: string;
  installerFileName: string;
  architecture: string;
  osRequirement: string;
  installerType: string;
  signingStatus: string;
  downloadUrl: string;
  releaseNotesUrl: string;
  checksumUrl: string;
  checksumSha256: string;
  installerSize: string;
  checksumVerificationNote: string;
}

export interface WebDistributionMetadata {
  appRoute: string;
  libraryRoute: string;
  storageEngine: string;
  primaryBrowsers: string[];
  caveatBrowsers: string;
}

export interface ProjectMetadata {
  name: string;
  tagline: string;
  description: string;
  version: string;
  year: number;
  legalName: string;
  operatingLocation: string;
  // Optional Razorpay KYC fields — populate only with verified real details if required:
  // operatingAddress?: string;
  // supportPhone?: string;
  githubRepoUrl: string;
  githubReleasesUrl: string;
  githubIssuesUrl: string;
  creatorGithubUrl: string;
  creatorWebsiteUrl: string;
  creatorEmail: string;
  creatorEmailUrl: string;
  supportUrl: string;
  license: string;
}

export const PANVAS_RELEASE = {
  project: {
    name: 'Panvas',
    tagline: 'Local-First Visual Research Workspace',
    description: 'A local-first visual workspace where structured notebooks, vector handwriting, PDF annotation, infinite canvas, and technical thinking live together.',
    version: '0.1.17',
    year: 2026,
    legalName: 'Sumit Ahmed',
    operatingLocation: 'West Bengal, India',
    githubRepoUrl: 'https://github.com/sumitahmed/Panvas',
    githubReleasesUrl: 'https://github.com/sumitahmed/Panvas/releases',
    githubIssuesUrl: 'https://github.com/sumitahmed/Panvas/issues',
    creatorGithubUrl: 'https://github.com/sumitahmed',
    creatorWebsiteUrl: 'https://sumitahmed.me/',
    creatorEmail: 'sksumitahmed007@gmail.com',
    creatorEmailUrl: 'mailto:sksumitahmed007@gmail.com',
    supportUrl: 'https://buymeacoffee.com/sumitahmed',
    license: 'MIT',
  },
  windows: {
    version: '0.1.17',
    releaseTag: 'v0.1.17',
    releaseDate: 'December 2026',
    installerFileName: 'Panvas-0.1.17-Setup.exe',
    architecture: 'x64 (64-bit)',
    osRequirement: 'Windows 10 (1809+) / Windows 11 (64-bit)',
    installerType: 'NSIS Setup Wizard',
    signingStatus: 'Unsigned (v0.1.17); verify SHA-256 checksum',
    downloadUrl: 'https://github.com/sumitahmed/Panvas/releases/download/v0.1.17/Panvas-0.1.17-Setup.exe',
    releaseNotesUrl: 'https://github.com/sumitahmed/Panvas/releases/tag/v0.1.17',
    checksumUrl: 'https://github.com/sumitahmed/Panvas/releases/download/v0.1.17/SHA256SUMS.txt',
    // Final artifact values are web metadata; the tagged installer stays unchanged.
    checksumSha256: '4f8d92f65e9add9fb019cc7646e676bb7250c9a953ef6b6ec289be214b2f3d6e',
    installerSize: '295,500,599 bytes',
    checksumVerificationNote: 'Verify the installer against the official SHA-256 checksum published on the GitHub Releases page.',
  },
  web: {
    appRoute: '/app',
    libraryRoute: '/app/library',
    storageEngine: 'Origin-scoped Dexie IndexedDB (Local System of Record)',
    primaryBrowsers: ['Google Chrome', 'Microsoft Edge', 'Brave (Chromium 120+)'],
    caveatBrowsers: 'Firefox (Gecko 125+) and Safari (WebKit 17+) supported on best-effort basis',
  },
} as const;
