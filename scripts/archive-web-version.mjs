import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, execSync } from 'node:child_process';

const root = process.cwd();
const args = process.argv.slice(2);

function getArg(name) {
  const idx = args.indexOf(name);
  if (idx !== -1 && idx + 1 < args.length) return args[idx + 1];
  const eq = args.find((a) => a.startsWith(`${name}=`));
  return eq ? eq.slice(name.length + 1) : undefined;
}
const hasFlag = (flag) => args.includes(flag);

function injectArchiveNotice(html, version, releaseDate, commitSha) {
  const shortSha = commitSha.slice(0, 7);
  const robotsMeta = `<meta name="robots" content="noindex, nofollow" />\n    <meta name="finpulse-archive-version" content="${version}" />`;
  let out = html.replace('<head>', `<head>\n    ${robotsMeta}`);
  out = out.replace(
    /<title>([^<]*)<\/title>/i,
    `<title>[Archived v${version}] $1</title>`
  );

  const banner = `
    <div id="finpulse-archive-banner" role="region" aria-label="Historical Website Snapshot Notice" style="position:sticky;top:0;z-index:99999;background:linear-gradient(90deg,#78350f,#451a03);color:#fef3c7;border-bottom:1px solid #f59e0b;padding:10px 16px;font-family:system-ui,-apple-system,sans-serif;font-size:12px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;box-shadow:0 4px 16px rgba(0,0,0,0.35);">
      <div style="display:flex;align-items:center;gap:8px;line-height:1.4;">
        <span style="display:inline-block;padding:2px 8px;border-radius:999px;background:#f59e0b;color:#1c1917;font-weight:800;font-size:10px;letter-spacing:0.06em;text-transform:uppercase;">Historical Archive</span>
        <span>Viewing read-only archived snapshot <strong>FinPulse Web v${version}</strong> (${releaseDate} · commit <code>${shortSha}</code>). This is not current production.</span>
      </div>
      <a href="/" style="display:inline-flex;align-items:center;gap:6px;padding:6px 12px;border-radius:8px;background:#ffffff;color:#0f172a;font-weight:700;font-size:11px;text-decoration:none;white-space:nowrap;">View Current Production &rarr;</a>
    </div>`;

  out = out.replace(/<body([^>]*)>/i, `<body$1>${banner}`);
  return out;
}

function main() {
  const versionRaw = getArg('--version');
  if (!versionRaw) {
    throw new Error('Missing --version (e.g. --version 2.1.0)');
  }
  const version = versionRaw.replace(/^v/i, '');
  const commit = getArg('--commit') || 'HEAD';
  const commitFull = execSync(`git rev-parse ${commit}`, { cwd: root, encoding: 'utf8' }).trim();
  const commitDate =
    getArg('--date') ||
    execSync(`git show -s --format=%cs ${commitFull}`, { cwd: root, encoding: 'utf8' }).trim();
  const notesRaw = getArg('--changelog');
  const changelog = notesRaw
    ? notesRaw.split(';;').map((s) => s.trim()).filter(Boolean)
    : [
        execSync(`git show -s --format=%s ${commitFull}`, { cwd: root, encoding: 'utf8' }).trim(),
      ];

  const archivePath = `/archive/v${version}/`;
  const targetDir = path.join(root, 'public/archive', `v${version}`);

  if (fs.existsSync(targetDir) && !hasFlag('--force')) {
    console.log(`Archive snapshot ${archivePath} already exists (immutable). Skipping.`);
  } else {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'finpulse-archive-'));
    const worktreeDir = path.join(tmpBase, 'wt');
    const nmLink = path.join(worktreeDir, 'node_modules');
    const nmSource = path.join(root, 'node_modules');

    try {
      execFileSync('git', ['worktree', 'add', '--detach', worktreeDir, commitFull], {
        cwd: root,
        stdio: 'pipe',
      });

      if (!fs.existsSync(nmLink)) {
        const type = process.platform === 'win32' ? 'junction' : 'dir';
        fs.symlinkSync(nmSource, nmLink, type);
      }

      fs.rmSync(targetDir, { recursive: true, force: true });
      fs.mkdirSync(targetDir, { recursive: true });

      const viteBin = path.join(
        root,
        'node_modules/.bin',
        process.platform === 'win32' ? 'vite.cmd' : 'vite'
      );
      if (process.platform === 'win32') {
        execSync(
          `"${viteBin}" build --base=${archivePath} --outDir "${targetDir}"`,
          { cwd: worktreeDir, stdio: 'pipe', shell: 'cmd.exe' }
        );
      } else {
        execFileSync(viteBin, ['build', `--base=${archivePath}`, `--outDir=${targetDir}`], {
          cwd: worktreeDir,
          stdio: 'pipe',
        });
      }

      // Prevent recursive archives or duplicate binary APKs inside snapshot
      fs.rmSync(path.join(targetDir, 'archive'), { recursive: true, force: true });
      fs.rmSync(path.join(targetDir, 'releases/apks'), { recursive: true, force: true });
      fs.rmSync(path.join(targetDir, '.well-known'), { recursive: true, force: true });

      const indexHtmlPath = path.join(targetDir, 'index.html');
      if (!fs.existsSync(indexHtmlPath)) {
        throw new Error(`Archive build succeeded but index.html missing at ${indexHtmlPath}`);
      }
      const origHtml = fs.readFileSync(indexHtmlPath, 'utf8');
      const stampedHtml = injectArchiveNotice(origHtml, version, commitDate, commitFull);
      fs.writeFileSync(indexHtmlPath, stampedHtml, 'utf8');
      console.log(`Archived immutable website snapshot v${version} -> ${targetDir}`);
    } finally {
      try {
        if (fs.existsSync(nmLink)) {
          fs.rmSync(nmLink, { recursive: true, force: true });
        }
        execFileSync('git', ['worktree', 'remove', '--force', worktreeDir], {
          cwd: root,
          stdio: 'pipe',
        });
      } catch {
        // ignore cleanup errors
      }
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  }

  // Update website-releases.json without overwriting current production entry unless requested
  const manifestPath = path.join(root, 'public/releases/website-releases.json');
  let manifest = {
    schemaVersion: 1,
    siteName: 'FinPulse Web',
    productionUrl: 'https://fin-pulse-bay.vercel.app',
    currentVersion: '3.0.0',
    updatedAt: new Date().toISOString(),
    releases: [],
  };

  if (fs.existsSync(manifestPath)) {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  }

  const archivedEntry = {
    version,
    status: 'archived',
    releaseDate: commitDate,
    gitCommit: commitFull,
    url: archivePath,
    archivePath,
    readonly: true,
    changelog,
  };

  const withoutDup = (manifest.releases || []).filter((r) => r.version !== version);
  manifest.releases = [...withoutDup, archivedEntry];
  manifest.updatedAt = new Date().toISOString();

  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
}

main();
