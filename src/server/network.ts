import { networkInterfaces } from 'node:os';

/** Addresses other devices in the house can use to reach this computer, the most likely one first. */
export function lanAddresses(): string[] {
  const found: { address: string; score: number }[] = [];
  for (const [name, addresses] of Object.entries(networkInterfaces())) {
    for (const { family, address, internal } of addresses ?? []) {
      if (family !== 'IPv4' || internal || address.startsWith('169.254.')) continue;
      let score = 0;
      if (address.startsWith('192.168.')) score += 3;
      else if (address.startsWith('10.')) score += 2;
      if (/^(?:en|eth|wl|wi-?fi|ethernet)/i.test(name)) score += 2;
      if (/docker|br-|veth|vmnet|vbox|virtual|vethernet|wsl|utun|tun|tap|tailscale|zt|bridge/i.test(name)) score -= 6;
      found.push({ address, score });
    }
  }
  return found.sort((a, b) => b.score - a.score).map((entry) => entry.address);
}

export function isLoopback(address: string): boolean {
  return address === '::1' || address.startsWith('127.') || address.startsWith('::ffff:127.');
}

/** "example.com:4242" or "[::1]:4242" without the port. */
export function hostName(host: string): string {
  return host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
}

export function isLocalhostName(name: string): boolean {
  return name === 'localhost' || name === '127.0.0.1' || name === '::1' || name.endsWith('.localhost');
}
