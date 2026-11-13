import { spawn } from 'node:child_process';

/**
 * Connector secrets (the device private key) live only in the operating system's credential store.
 * There is deliberately no plaintext-file fallback. This store is separate from any provider login:
 * Codex/Claude CLIs keep their own credentials, and the connector never reads or writes them.
 */
export interface CredentialStore {
  readonly kind: string;
  get(account: string): Promise<string | undefined>;
  set(account: string, secret: string): Promise<void>;
  delete(account: string): Promise<void>;
}

export const CREDENTIAL_SERVICE = 'discord-control-plane-connector';
const safe = /^[A-Za-z0-9_.:-]{1,200}$/;

function run(cmd: string, args: string[], stdin?: string): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'ignore'] });
    let stdout = '';
    child.stdout.on('data', d => { stdout += d; });
    child.on('error', reject);
    child.on('close', code => resolve({ code: code ?? 1, stdout }));
    child.stdin.end(stdin ?? '');
  });
}

/** macOS login keychain via `security`. Secrets are written through stdin (`security -i`) so they never appear in argv. */
class MacKeychainStore implements CredentialStore {
  readonly kind = 'macos-keychain';
  async get(account: string) {
    const r = await run('security', ['find-generic-password', '-s', CREDENTIAL_SERVICE, '-a', account, '-w']);
    if (r.code === 44) return undefined;
    if (r.code !== 0) throw Error('credential_store_read_failed');
    return r.stdout.trim();
  }
  async set(account: string, secret: string) {
    if (!safe.test(account) || !/^[A-Za-z0-9_-]+$/.test(secret)) throw Error('credential_store_invalid_value');
    await run('security', ['-i'], `add-generic-password -U -s ${CREDENTIAL_SERVICE} -a ${account} -w ${secret}\n`);
    if ((await this.get(account)) !== secret) throw Error('credential_store_write_failed');
  }
  async delete(account: string) {
    const r = await run('security', ['delete-generic-password', '-s', CREDENTIAL_SERVICE, '-a', account]);
    if (r.code !== 0 && r.code !== 44) throw Error('credential_store_delete_failed');
  }
}

/** Linux Secret Service (GNOME Keyring, KWallet) via libsecret's `secret-tool`; the secret is passed on stdin. */
class SecretServiceStore implements CredentialStore {
  readonly kind = 'secret-service';
  async get(account: string) {
    const r = await run('secret-tool', ['lookup', 'service', CREDENTIAL_SERVICE, 'account', account]);
    return r.code === 0 && r.stdout ? r.stdout.trim() : undefined;
  }
  async set(account: string, secret: string) {
    if (!safe.test(account)) throw Error('credential_store_invalid_value');
    const r = await run('secret-tool', ['store', '--label', `${CREDENTIAL_SERVICE} ${account}`, 'service', CREDENTIAL_SERVICE, 'account', account], secret);
    if (r.code !== 0 || (await this.get(account)) !== secret) throw Error('credential_store_write_failed');
  }
  async delete(account: string) {
    await run('secret-tool', ['clear', 'service', CREDENTIAL_SERVICE, 'account', account]);
    if (await this.get(account)) throw Error('credential_store_delete_failed');
  }
}

/** In-process store for tests only. */
export class MemoryCredentialStore implements CredentialStore {
  readonly kind = 'memory';
  readonly entries = new Map<string, string>();
  async get(account: string) { return this.entries.get(account); }
  async set(account: string, secret: string) { this.entries.set(account, secret); }
  async delete(account: string) { this.entries.delete(account); }
}

export function osCredentialStore(platform = process.platform): CredentialStore {
  if (platform === 'darwin') return new MacKeychainStore();
  if (platform === 'linux') return new SecretServiceStore();
  throw Error(`credential_store_unsupported: no supported OS credential store on ${platform}`);
}
