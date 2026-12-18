import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, execSync } from 'node:child_process';

const root = process.cwd();
const args = process.argv.slice(2);

function getArg(name) {
  const idx = args.indexOf(name);
  if (idx !== -1 && idx + 1 < args.length) return args[idx + 1];
  const eq = args.find((a) => a.startsWith(`${name}=`));
  return eq ? eq.slice(name.length + 1) : undefined;
}

function main() {
  const newVersion = getArg('--version');
  if (!newVersion || !/^\d+\.\d+\.\d+$/.test(newVersion)) {
    throw new Error('Usage: node scripts/prepare-release.mjs --version X.Y.Z [--notes "item 1;;item 2"]');
  }
  const notes = getArg('--notes') || `FinPulse v${newVersion} production release`;

  const pkgPath = path.join(root, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const previousVersion = pkg.version;

  const webManifestPath = path.join(root, 'public/releases/website-releases.json');
  const webManifest = JSON.parse(fs.readFileSync(webManifestPath, 'utf8'));
  const outgoingCurrent = webManifest.releases.find((r) => r.status === 'current');

  // 1. Archive the outgoing stable website version BEFORE bumping to new version
  if (outgoingCurrent && outgoingCurrent.version !== newVersion) {
    console.log(`Archiving previous live website v${outgoingCurrent.version}...`);
    execFileSync(
      process.execPath,
      [
        'scripts/archive-web-version.mjs',
        '--version',
        outgoingCurrent.version,
        '--commit',
        outgoingCurrent.gitCommit || 'HEAD',
        '--changelog',
        (outgoingCurrent.changelog || []).join(';;'),
      ],
      { cwd: root, stdio: 'inherit' }
    );
  }

  // 2. Bump package.json and android/app/build.gradle (preserving signingConfigs intact)
  pkg.version = newVersion;
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');

  const gradlePath = path.join(root, 'android/app/build.gradle');
  let gradleText = fs.readFileSync(gradlePath, 'utf8');
  const codeMatch = gradleText.match(/versionCode\s+(\d+)/);
  const nextCode = (codeMatch ? parseInt(codeMatch[1], 10) : 3) + 1;
  gradleText = gradleText
    .replace(/versionCode\s+\d+/, `versionCode ${nextCode}`)
    .replace(/versionName\s+["'][^"']+["']/, `versionName "${newVersion}"`);
  fs.writeFileSync(gradlePath, gradleText, 'utf8');

  // 3. Build mobile bundle, sync Capacitor Android, build signed release APK
  execSync('npm run build:mobile', { cwd: root, stdio: 'inherit' });
  execSync('npx cap sync android', { cwd: root, stdio: 'inherit' });
  const gradlew = process.platform === 'win32' ? 'android\\gradlew.bat' : './android/gradlew';
  execSync(`${gradlew} -p android assembleRelease`, { cwd: root, stdio: 'inherit' });

  // 4. Sync versioned APK without overwriting older APKs
  execFileSync(
    process.execPath,
    ['scripts/sync-apk-release.mjs', '--version', newVersion, '--notes', notes],
    { cwd: root, stdio: 'inherit' }
  );

  // 5. Promote newVersion as current production in website-releases.json
  const latestWebManifest = JSON.parse(fs.readFileSync(webManifestPath, 'utf8'));
  const commitHash = execSync('git rev-parse HEAD', { cwd: root, encoding: 'utf8' }).trim();
  const updatedReleases = latestWebManifest.releases
    .filter((r) => r.version !== newVersion)
    .map((r) => ({ ...r }));

  updatedReleases.unshift({
    version: newVersion,
    status: 'current',
    releaseDate: new Date().toISOString().slice(0, 10),
    gitCommit: commitHash,
    url: '/',
    archivePath: null,
    readonly: false,
    changelog: notes.split(';;').map((s) => s.trim()).filter(Boolean),
  });

  latestWebManifest.currentVersion = newVersion;
  latestWebManifest.updatedAt = new Date().toISOString();
  latestWebManifest.releases = updatedReleases;
  fs.writeFileSync(webManifestPath, JSON.stringify(latestWebManifest, null, 2) + '\n', 'utf8');

  // 6. Validate manifests, checksums, archives & build production website
  execFileSync(process.execPath, ['scripts/validate-releases.mjs'], {
    cwd: root,
    stdio: 'inherit',
  });
  execSync('npm run build', { cwd: root, stdio: 'inherit' });

  console.log(`Prepared FinPulse release v${newVersion} (previous: v${previousVersion}, build ${nextCode}).`);
}

main();
