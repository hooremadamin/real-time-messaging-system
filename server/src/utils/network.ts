import os from "node:os";

/**
 * Returns the laptop's non-loopback IPv4 addresses 
 * Phones on the same Wi-Fi / hotspot reach the server with these addresses.
 */
export function getLanAddresses(): string[] {
  const addresses: string[] = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal) addresses.push(entry.address);
    }
  }
  return addresses;
}
