import { ChildProcess, execFileSync, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * Ephemeral embedded PostgreSQL for integration tests.
 *
 * Postgres refuses to run as root. When tests run as root (this VM),
 * the embedded-postgres packages are staged into a world-readable temp
 * dir and the helper is run as `nobody` via su. On a normal dev machine
 * the helper runs directly. Data lives in a temp dir and is removed on
 * stop(); nothing touches any shared or production database.
 */
export interface EmbeddedPg {
  databaseUrl: string;
  stop: () => Promise<void>;
}

function stagePackages(stageNodeModules: string): void {
  const apiNodeModules = path.join(__dirname, '..', 'node_modules');
  const embeddedReal = fs.realpathSync(path.join(apiNodeModules, 'embedded-postgres'));
  const storeDir = path.dirname(embeddedReal); // .../node_modules (siblings: pg, async-exit-hook, @embedded-postgres)
  fs.mkdirSync(path.join(stageNodeModules, '@embedded-postgres'), { recursive: true });

  for (const entry of fs.readdirSync(storeDir)) {
    if (entry === '@embedded-postgres') continue;
    fs.cpSync(path.join(storeDir, entry), path.join(stageNodeModules, entry), {
      recursive: true,
      dereference: true,
    });
  }
  // pg's transitive deps (pg-types -> postgres-array, etc.) live in their
  // own pnpm store dirs; copy them flat so Node resolution finds them.
  const pnpmStore = path.resolve(apiNodeModules, '..', '..', '..', 'node_modules', '.pnpm');
  if (fs.existsSync(pnpmStore)) {
    for (const dir of fs.readdirSync(pnpmStore)) {
      if (!/^(pg|postgres)-/.test(dir)) continue;
      const inner = path.join(pnpmStore, dir, 'node_modules');
      if (!fs.existsSync(inner)) continue;
      for (const entry of fs.readdirSync(inner)) {
        if (entry.startsWith('@')) continue;
        const dest = path.join(stageNodeModules, entry);
        if (!fs.existsSync(dest)) {
          fs.cpSync(path.join(inner, entry), dest, { recursive: true, dereference: true });
        }
      }
    }
  }
  // Platform binaries: copy the real dir, preserving relative symlinks
  // inside native/lib (dereferencing rewrites them to absolute paths).
  const platformDir = path.join(storeDir, '@embedded-postgres');
  for (const entry of fs.readdirSync(platformDir)) {
    fs.cpSync(
      fs.realpathSync(path.join(platformDir, entry)),
      path.join(stageNodeModules, '@embedded-postgres', entry),
      { recursive: true, verbatimSymlinks: true },
    );
  }
}

export async function startEmbeddedPostgres(): Promise<EmbeddedPg> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'loveverse-test-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const helper = path.join(__dirname, 'pg-helper.js');
  const dataDir = path.join(tmp, 'pgdata');
  let proc: ChildProcess;

  if (typeof process.getuid === 'function' && process.getuid() === 0) {
    const stage = path.join(tmp, 'stage');
    stagePackages(path.join(stage, 'node_modules'));
    fs.copyFileSync(helper, path.join(stage, 'pg-helper.js'));
    execFileSync('chmod', ['-R', 'a+rX', stage]);
    execFileSync('chown', ['-R', 'nobody:nogroup', tmp]);
    fs.chmodSync(tmp, 0o777);
    proc = spawn(
      'su',
      [
        '-s',
        '/bin/sh',
        'nobody',
        '-c',
        `HOME=${tmp} exec node ${path.join(stage, 'pg-helper.js')} ${port} ${dataDir}`,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
  } else {
    proc = spawn('node', [helper, String(port), dataDir], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }
  proc.stderr?.on('data', (d: Buffer) => process.stderr.write('[pg] ' + d.toString()));

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('embedded postgres start timeout')), 90000);
    proc.stdout?.on('data', (d: Buffer) => {
      if (d.toString().includes('READY')) {
        clearTimeout(timer);
        resolve();
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`embedded postgres exited early: ${code}`));
    });
  });

  return {
    databaseUrl: `postgresql://postgres:test-password@127.0.0.1:${port}/loveverse_test`,
    stop: async () => {
      proc.kill('SIGTERM');
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        new Promise<void>((resolve) => proc.on('exit', () => resolve())),
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            proc.kill('SIGKILL');
            resolve();
          }, 15000);
        }),
      ]);
      if (timer) clearTimeout(timer);
      fs.rmSync(tmp, { recursive: true, force: true });
    },
  };
}
