const utf8 = new TextEncoder();
const magic = utf8.encode("GitStream\x01");
const saltStart = magic.length;
const ivStart = saltStart + 16;
const headerSize = ivStart + 12;
export const maxArchiveSize = 16 * 1024 * 1024;

async function cipher(header: Uint8Array<ArrayBuffer>, password: string, usage: KeyUsage) {
  if (!password) throw new Error("Missing password");
  const secret = await crypto.subtle.importKey("raw", utf8.encode(password), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey({
    name: "PBKDF2", hash: "SHA-256", iterations: 600_000, salt: header.subarray(saltStart, ivStart),
  }, secret, { name: "AES-GCM", length: 256 }, false, [usage]);
  return { key, algorithm: { name: "AES-GCM", iv: header.subarray(ivStart), additionalData: header } };
}

export async function encryptSettings(data: unknown, password: string) {
  const bytes = utf8.encode(JSON.stringify(data));
  if (bytes.length + headerSize + 16 > maxArchiveSize) throw new Error("Archive too large");
  const header = crypto.getRandomValues(new Uint8Array(headerSize));
  header.set(magic);
  const { key, algorithm } = await cipher(header, password, "encrypt");
  const encrypted = await crypto.subtle.encrypt(algorithm, key, bytes);
  const file = new Uint8Array(headerSize + encrypted.byteLength);
  file.set(header);
  file.set(new Uint8Array(encrypted), headerSize);
  return file;
}

export async function decryptSettings(file: Uint8Array<ArrayBuffer>, password: string): Promise<unknown> {
  if (file.length <= headerSize + 16 || file.length > maxArchiveSize || !magic.every((b, i) => file[i] === b)) {
    throw new Error("Invalid archive");
  }
  const { key, algorithm } = await cipher(file.subarray(0, headerSize), password, "decrypt");
  const bytes = await crypto.subtle.decrypt(algorithm, key, file.subarray(headerSize));
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}
