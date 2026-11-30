import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { env } from '../../src/config/env.js';
import { assertCheckedSet } from '../helpers/db.js';

/**
 * Environment configuration and secrets, held to the code that reads them.
 *
 *  - Every variable the application REQUIRES is documented in `.env.example` (derived from
 *    `src/config/env.ts`, so a new required variable that nobody documented fails here).
 *  - A required secret has no default: unset or too short refuses to start.
 *  - `.env.example` and the deployment blueprints carry no real secret: only empty values,
 *    the `change_me` placeholder of the local stack, or a platform-generated value.
 *  - No private key or cloud credential is committed anywhere (a pattern scan over the files
 *    git tracks, itself proven against a synthetic secret).
 * Values are never printed: a failure names the file and the pattern, not the match.
 */

const ROOT = path.resolve(import.meta.dirname, '../../..');
const read = (file: string): string => readFileSync(path.join(ROOT, file), 'utf8');
const saved = { ...process.env };
afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
  Object.assign(process.env, saved);
});

describe('every required variable is documented, and a required secret has no default', () => {
  const source = read('backend/src/config/env.ts');
  const required = [...source.matchAll(/required\('([A-Z0-9_]+)'\)/g)].map((m) => m[1]!);
  const example = read('.env.example');
  const documented = new Set([...example.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]!));

  it('finds the required variables in the code (a floor, so an unreadable file cannot pass)', () => {
    assertCheckedSet({
      label: 'required variables', checked: required, minimum: 5,
      mustInclude: ['DATABASE_URL_OWNER', 'DATABASE_URL_APP', 'REDIS_URL', 'JWT_SIGNING_KEY'],
    });
  });

  it('documents each of them in .env.example', () => {
    expect(required.filter((name) => !documented.has(name)), 'required but not in .env.example').toEqual([]);
  });

  it('refuses to start without the signing key, and with one shorter than 32 characters', () => {
    delete process.env['JWT_SIGNING_KEY'];
    expect(() => env.jwtSigningKey()).toThrow(/JWT_SIGNING_KEY is not set/);
    process.env['JWT_SIGNING_KEY'] = 'x'.repeat(31);
    expect(() => env.jwtSigningKey()).toThrow(/at least 32 characters/);
    process.env['JWT_SIGNING_KEY'] = 'x'.repeat(32);
    expect(env.jwtSigningKey()).toHaveLength(32);
  });

  it('refuses every database and cache URL when unset or empty (no fallback host or password)', () => {
    for (const [name, read] of [
      ['DATABASE_URL_OWNER', env.ownerDatabaseUrl], ['DATABASE_URL_APP', env.appDatabaseUrl],
      ['DATABASE_URL_PLATFORM_READONLY', env.platformReadonlyDatabaseUrl], ['REDIS_URL', env.redisUrl],
    ] as const) {
      delete process.env[name];
      expect(() => read(), `${name} unset`).toThrow(`${name} is not set`);
      process.env[name] = '';
      expect(() => read(), `${name} empty`).toThrow(`${name} is not set`);
    }
  });

  it('validates the numbers it does default (port and partition months)', () => {
    process.env['PORT'] = '70000';
    expect(() => env.port()).toThrow(/valid port/);
    process.env['AUDIT_PARTITION_MONTHS_AHEAD'] = '0';
    expect(() => env.auditPartitionMonthsAhead()).toThrow(/positive integer/);
  });
});

describe('no secret value lives in a committed file', () => {
  const placeholder = /^(|change_me[a-z0-9_]*|<[^>]*>)$/;

  it('.env is ignored by git and .env.example is not', () => {
    const ignore = read('.gitignore').split(/\r?\n/);
    expect(ignore).toContain('.env');
    expect(ignore).toContain('!.env.example');
  });

  it('.env.example holds only empty values or placeholders for secrets', () => {
    const secrets = [...read('.env.example').matchAll(/^([A-Z0-9_]*(?:KEY|SECRET|PASSWORD|TOKEN)[A-Z0-9_]*)=(.*)$/gm)];
    assertCheckedSet({ label: 'secret-named variables', checked: secrets.map((m) => m[1]!), minimum: 1, mustInclude: ['JWT_SIGNING_KEY'] });
    const real = secrets.filter((m) => !placeholder.test(m[2]!.trim())).map((m) => m[1]!);
    expect(real, 'secret variables with a real-looking value').toEqual([]);
    // The database URLs carry a password: only the local-stack placeholder.
    const urls = [...read('.env.example').matchAll(/^(DATABASE_URL_[A-Z_]+)=postgres:\/\/[^:]+:([^@]*)@/gm)];
    expect(urls.length).toBeGreaterThanOrEqual(3);
    expect(urls.filter((m) => !placeholder.test(m[2]!)).map((m) => m[1]!)).toEqual([]);
  });

  it('the production blueprints have the platform generate or inject every secret, never state one', () => {
    for (const file of ['render.yaml', 'render.free.yaml']) {
      const lines = read(file).split(/\r?\n/);
      const checked: string[] = [];
      lines.forEach((line, index) => {
        const key = /^\s*-\s*key:\s*([A-Z0-9_]*(?:KEY|SECRET|PASSWORD|TOKEN)[A-Z0-9_]*)\s*$/.exec(line)?.[1];
        if (key === undefined) return;
        checked.push(key);
        const next = lines.slice(index + 1, index + 3).join(' ');
        expect(next, `${file}: ${key} must be generateValue, fromDatabase, fromService or sync:false, never a literal value`)
          .toMatch(/generateValue|fromDatabase|fromService|sync:\s*false/);
      });
      expect(checked, `${file} names its signing key`).toContain('JWT_SIGNING_KEY');
    }
  });

  /** Files git tracks, minus the lockfile and binaries. */
  function trackedText(): { file: string; text: string }[] {
    const files = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n').filter(Boolean);
    return files
      .filter((f) => !/(^|\/)pnpm-lock\.yaml$|\.(png|jpe?g|webp|ico|woff2?|dump|gz|zip)$/i.test(f))
      .flatMap((file) => {
        try { return [{ file, text: readFileSync(path.join(ROOT, file), 'utf8') }]; } catch { return []; }
      });
  }

  const PATTERNS: ReadonlyArray<{ name: string; regex: RegExp }> = [
    { name: 'a private key block', regex: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/ },
    { name: 'an AWS access key id', regex: /\bAKIA[0-9A-Z]{16}\b/ },
    { name: 'a GitHub token', regex: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/ },
    { name: 'a Slack token', regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
    // A literal that spells `change_me` is the local stack's declared placeholder (docker-compose.yml, .env.example).
    { name: 'a signing key assigned a long literal', regex: /JWT_SIGNING_KEY\s*[=:]\s*["']?(?![A-Za-z0-9+/_-]*change_me)[A-Za-z0-9+/_-]{40,}["']?\s*$/m },
  ];

  it('finds no private key, cloud credential or literal signing key in any tracked file', () => {
    const files = trackedText();
    assertCheckedSet({ label: 'tracked text files scanned', checked: files.map((f) => f.file), minimum: 300, mustInclude: ['CLAUDE.md', 'docker-compose.yml', 'backend/src/config/env.ts'] });
    const hits = files.flatMap(({ file, text }) => PATTERNS.filter((p) => p.regex.test(text)).map((p) => `${file}: ${p.name}`));
    expect(hits).toEqual([]);
  });

  it('is not vacuous: every pattern catches a synthetic secret built for the purpose', () => {
    const synthetic: Record<string, string> = {
      // Assembled, so this file does not itself contain what the scan looks for (it is a tracked file).
      'a private key block': `-----BEGIN RSA ${'PRIVATE'} KEY-----`,
      'an AWS access key id': `AKIA${'A'.repeat(16)}`,
      'a GitHub token': `ghp_${'a'.repeat(36)}`,
      'a Slack token': `xoxb-${'1'.repeat(12)}`,
      'a signing key assigned a long literal': `JWT_SIGNING_KEY=${'a'.repeat(48)}`,
    };
    for (const pattern of PATTERNS) expect(pattern.regex.test(synthetic[pattern.name]!), pattern.name).toBe(true);
  });
});
